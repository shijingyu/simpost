import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Aedes } from 'aedes';
import { previewIngest, startMqtt, testMqtt, validateMqtt } from '../src/ingest.js';

const preview = (format, payload, mapping = {}) => previewIngest({ deviceId: 'a', format, payload, mapping });
const expected = { sender: '+101', content: ' A&B ', sim: '0', receivedAt: 1704067200000, externalId: '88' };

test('预览：JSON 和 MQTT 复用别名、嵌套映射与时间规则，只返回短信字段', () => {
  const data = { sender: ' +101 ', msg: ' A&B ', slot: 0, time: 1704067200, msg_id: 88 };
  for (const format of ['json', 'mqtt']) {
    assert.deepEqual(preview(format, JSON.stringify({ phone: '本机', sms: data })), expected);
    const payload = JSON.stringify({ ...data, msg: '忽略', items: [{ text: data.msg }], token: '不验证', auth: { key: '不返回' } });
    assert.deepEqual(preview(format, payload, { content: 'items.0.text', token: 'auth.key' }), expected);
  }
});

test('预览：表单、GET 地址或查询字符串和纯文本按实际接收规则解析', () => {
  const query = 'device_id=a&who=%2B101&message=+A%26B+&sim=0&time=1704067200&sms_id=88&token=secret';
  assert.deepEqual(preview('form', query, { sender: 'who' }), expected);
  for (const prefix of ['', '?', 'https://example.invalid/api/webhook/sms/a?']) {
    assert.deepEqual(preview('get', prefix + query, { sender: 'who' }), expected);
  }
  const now = Date.now();
  const { receivedAt, ...text } = preview('text', ' 第一行\n第二行 ');
  assert.ok(receivedAt >= now && receivedAt <= Date.now());
  assert.deepEqual(text, { sender: '未知发件人', content: ' 第一行\n第二行 ', sim: 'sim1', externalId: '' });
});

test('预览：拒绝设备冲突、危险映射、格式异常、重复参数和超限内容', () => {
  const payload = '{"sender":"a","content":"demo","token":"secret"}';
  for (const override of [
    { deviceId: 'a/b' }, { format: 'constructor' }, { payload: {} }, { mapping: null },
    { mapping: { content: 'token' } }, { mapping: { token: 'auth', content: 'auth' } },
    { mapping: { sender: 'a.__proto__.x' } }, { payload: '{"constructor":"bad"}' },
    { format: 'mqtt', payload: '[{}]' }, { format: 'mqtt', payload: '{"deviceId":"b","sender":"a","msg":"x"}' },
    { format: 'form', payload: 'sender=a&msg=x&device_id=b' }, { format: 'get', payload: '?sender=a&sender=b&msg=x' },
    { format: 'get', payload: 'http://example.invalid/api/webhook/sms/b?sender=a&msg=x' },
    { format: 'text', payload: 'a'.repeat(8193) },
  ]) assert.throws(() => previewIngest({ deviceId: 'a', format: 'json', payload, ...override }), { status: 400 });
  assert.throws(() => preview('json', '中'.repeat(22000)), { status: 413 });
  assert.throws(() => preview('get', 'x'.repeat(8193)), { status: 414 });
});

test('MQTT：关闭时也校验地址、端口、主题和凭据，不返回敏感信息', async () => {
  assert.equal(validateMqtt({ enabled: false, host: 'localhost' }), undefined);
  for (const option of [
    { host: 'example.invalid' }, { host: '8.8.8.8' }, { host: 'mqtt://localhost' }, { port: 65536 },
    { topicPrefix: 'secret/#' }, { password: 'secret' }, { username: 'secret\0' }, { enabled: 'false' },
  ]) {
    const config = { enabled: false, ...option };
    const safe = err => err instanceof Error && err.status === 400 && /[一-龥]/.test(err.message) && !/secret/.test(err.message);
    assert.throws(() => validateMqtt(config), safe);
    await assert.rejects(testMqtt(config), safe);
  }
});

async function until(condition) {
  const end = Date.now() + 3000;
  while (!condition()) {
    assert.ok(Date.now() < end, `等待超时：${condition}`);
    await delay(10);
  }
}

async function localBroker(t, options = {}) {
  const broker = await Aedes.createBroker(options);
  const server = createServer(broker.handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => broker.close(resolve));
    await new Promise(resolve => server.close(resolve));
  });
  return { broker, port: server.address().port };
}

test('MQTT：试连确认 QoS 1 授权，成功、拒绝订阅或认证失败均关闭会话', async t => {
  const requests = [];
  const { broker, port } = await localBroker(t, {
    authenticate(client, user, password, done) { done(null, user === 'reader' && password?.toString() === 'secret'); },
    authorizeSubscribe(client, sub, done) {
      requests.push([sub.topic, sub.qos]);
      done(null, sub.topic === 'denied/+' ? null : sub);
    },
  });
  const config = { enabled: false, port, username: 'reader', password: 'secret', topicPrefix: 'lab' };
  await testMqtt(config);
  await until(() => !Object.keys(broker.clients).length);
  await assert.rejects(testMqtt({ ...config, topicPrefix: 'denied' }), { status: 400, message: /订阅失败/ });
  await assert.rejects(testMqtt({ ...config, password: 'wrong' }), err =>
    err.status === 400 && /连接/.test(err.message) && !/reader|secret|wrong/.test(err.message));
  await until(() => !Object.keys(broker.clients).length);
  assert.deepEqual(requests, [['lab/+', 1], ['denied/+', 1]]);
});

test('MQTT：对端无响应时试连约五秒超时并断开', { timeout: 10000 }, async t => {
  let socket;
  const server = createServer(peer => { socket = peer; peer.resume(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    socket?.destroy();
    return new Promise(resolve => server.close(resolve));
  });
  const start = Date.now();
  await assert.rejects(testMqtt({ port: server.address().port }), { status: 400, message: /超时/ });
  assert.ok(Date.now() - start < 6500);
  await until(() => socket?.destroyed);
});

test('MQTT：回调保留入库结果，异常、拒绝、限流和不可解析主题只报告安全原因', async t => {
  const { broker, port } = await localBroker(t);
  const logs = [];
  const result = { success: true, code: 200, duplicate: true, id: 23 };
  const subscriber = startMqtt({ enabled: true, port }, {
    getDevice: id => ({ id }),
    accept(id, token) {
      if (token !== 'secret') throw new Error(`secret: ${token}`);
      return result;
    },
  }, entry => {
    logs.push(entry);
    if (logs.length === 1) throw new Error('日志故障');
  });
  const payload = JSON.stringify({ sender: 'demo', content: '私密正文', token: 'secret' });
  const publish = (id, body = payload, retain = false) => new Promise((resolve, reject) => {
    broker.publish({ topic: `simpost/sms/${id}`, payload: Buffer.from(body), qos: 1, retain }, err => err ? reject(err) : resolve());
  });
  try {
    await until(() => subscriber.status().connected);
    await publish('a');
    await publish('bad id');
    await publish('a', payload, true);
    await publish('a', 'secret:非 JSON');
    await publish('a', payload.replace('secret', 'wrong'));
    await publish('a', '{}');
    for (let i = 0; i < 61; i++) await publish('b');
    await until(() => logs.length >= 67);
    assert.equal(logs.length, 67);
    assert.deepEqual(logs[0], { deviceId: 'a', result, error: null });
    assert.equal(logs[1].deviceId, null);
    assert.equal(logs[2].deviceId, 'a');
    assert.match(logs[1].error, /拒绝/);
    assert.match(logs[2].error, /保留/);
    assert.match(logs[3].error, /格式/);
    assert.match(logs[4].error, /入库失败/);
    assert.match(logs[5].error, /密钥/);
    assert.equal(logs.at(-2).result, result);
    assert.match(logs.at(-1).error, /限流/);
    for (const entry of logs.filter(e => e.error)) assert.equal(entry.result, null);
    assert.doesNotMatch(JSON.stringify(logs), /secret|wrong|私密正文|bad id|非 JSON/);
  } finally { await subscriber.close(); }
});
