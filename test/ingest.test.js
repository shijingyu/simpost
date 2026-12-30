import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer as httpServer } from 'node:http';
import { createConnection, createServer as tcpServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { MqttClient } from 'mqtt';
import { Aedes } from 'aedes';
import { httpIngest, startMqtt, validateMapping } from '../src/ingest.js';

const KEY = 'demo-key-a';
const BASE = '/api/webhook/sms';
const sample = { sender: 'TEST', content: '模拟短信' };
const mapping = {
  sender: 'event.items.0.contact.name', content: 'event.items.0.text', sim: 'event.sim',
  receivedAt: 'event.time', externalId: 'event.id', token: 'auth.secret',
};
const nested = {
  auth: { secret: 'demo-key-b' },
  event: { items: [{ contact: { name: 'DEMO' }, text: '第二条' }], sim: 0, time: '2024-01-01T08:00:00+08:00', id: 88 },
};

function fixture() {
  const keys = new Map([['a', KEY], ['b', 'demo-key-b']]);
  const rows = [];
  return {
    rows,
    getDevice(id) { return keys.has(id) ? { id, mapping: id === 'b' ? mapping : {} } : null; },
    accept(id, token, message) {
      if (keys.get(id) !== token) throw Object.assign(new Error('设备认证失败'), { status: 401 });
      rows.push({ id, ...message });
      return { success: true, code: 200, id: rows.length, duplicate: false };
    },
  };
}

async function web(t) {
  const ctx = fixture();
  const server = httpServer(async (req, res) => {
    try {
      res.end(JSON.stringify(await httpIngest(req, new URL(req.url, 'http://localhost'), ctx)));
    } catch (err) {
      res.writeHead(err.status ?? 500).end(JSON.stringify({ error: err.message }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  async function request(suffix, body, headers = {}, method = body === undefined ? 'GET' : 'POST') {
    if (body && typeof body === 'object' && body.constructor === Object) {
      body = JSON.stringify(body);
      headers['content-type'] ??= 'application/json';
    }
    const response = await fetch(`http://127.0.0.1:${server.address().port}${BASE}${suffix}`, {
      method, headers, body, duplex: 'half',
    });
    return { status: response.status, data: await response.json() };
  }
  return { request, rows: ctx.rows };
}

test('HTTP: JSON、表单、GET 和纯文本共用规范化逻辑，可区分同机不同卡槽', async t => {
  const { request, rows } = await web(t);
  const now = Date.now();
  const result = await request('/a', {
    from: '+10000', msg: ' 文本\n', sim_info: 'SIM-A', receive_time: 1704067200, msg_id: '001',
  }, { authorization: `Bearer ${KEY}` });
  assert.deepEqual(result, { status: 200, data: { success: true, code: 200, id: 1, duplicate: false } });
  assert.deepEqual(rows[0], { id: 'a', sender: '+10000', content: ' 文本\n', sim: 'SIM-A', receivedAt: 1704067200000, externalId: '001' });
  assert.equal((await request('', new URLSearchParams({ device_id: 'a', token: KEY, number: '+101', body: 'A&B', slot: '2', timestamp: '1704067200000' }))).status, 200);
  assert.deepEqual(rows[1], { id: 'a', sender: '+101', content: 'A&B', sim: '2', receivedAt: 1704067200000, externalId: '' });
  assert.equal((await request(`?device_id=a&token=${KEY}&address=Demo&text=OK`)).status, 200);
  assert.equal(rows[2].sim, 'sim1');
  assert.ok(rows[2].receivedAt >= now && rows[2].receivedAt <= Date.now());
  const headers = { 'x-device-id': 'a', 'x-device-key': KEY };
  assert.equal((await request('?sender=%2B102', 'line 1\nline 2', headers)).status, 200);
  assert.equal(rows[3].sender, '+102');
  assert.equal(rows[3].content, 'line 1\nline 2');
  assert.equal((await request('', '普通短信', headers)).status, 200);
  assert.equal(rows[4].sender, '未知发件人');
  assert.equal((await request('/a?phone=demo&message=GET', undefined, headers)).status, 200);
  assert.equal((await request('', { deviceId: 'a', phone: '本机', data: { sender: '发件人', body: '文本', sim_name: '卡三' }, token: KEY })).status, 200);
  assert.equal(rows[6].sender, '发件人');
  assert.equal(rows[6].sim, '卡三');
});

test('HTTP: 设备自定义映射支持嵌套对象、数组下标、时间偏移与数值零', async t => {
  const { request, rows } = await web(t);
  assert.deepEqual(validateMapping({ sender: ' contact.name ', sim: '' }), { sender: 'contact.name' });
  assert.equal((await request('/b', nested)).status, 200);
  assert.deepEqual(rows[0], { id: 'b', sender: 'DEMO', content: '第二条', sim: '0', receivedAt: 1704067200000, externalId: '88' });
  for (const bad of [[], null, { constructor: 'x' }, { __proto__: { a: true } }, { foo: 'x' }, { sender: [] },
    { sim: 'a..b' }, { sim: 'a.__proto__.value' }, { sender: 'constructor.name' }, { token: 'k', content: 'k' }, { content: 'token' },
    { token: 'data.message' }, { token: 'sender' }, { token: 'sms.simName' }]) {
    assert.throws(() => validateMapping(bad), { status: 400 });
  }
});

test('HTTP: 拒绝设备编号冲突、跨设备密钥、重名参数和多来源密钥冲突', async t => {
  const { request, rows } = await web(t);
  const data = { ...sample, token: KEY };
  for (const [suffix, body, headers, status] of [
    ['', data, {}, 400], ['/a', sample, {}, 401], ['/unregistered', data, {}, 401],
    ['/a', { ...data, device_id: 'b' }, {}, 400], ['/a?deviceId=b', data, {}, 400],
    ['/a', data, { 'x-device-id': 'b' }, 400], ['/a?device_id=a&device_id=b', data, {}, 400],
    ['/a', { ...sample, token: 'demo-key-b' }, {}, 401], ['/a', data, { 'x-device-key': 'wrong' }, 401],
    ['/b', { ...nested, auth: { secret: KEY } }, {}, 401], ['/a', data, { authorization: 'Basic no' }, 401],
    ['/a/extra', data, {}, 404], ['/a', { ...data, token: { key: KEY } }, {}, 401],
  ]) assert.equal((await request(suffix, body, headers)).status, status);
  assert.equal(rows.length, 0);
});

test('HTTP: 拒绝危险键、异常类型、越界时间、超大及分块超限请求', async t => {
  const { request, rows } = await web(t);
  const auth = { 'x-device-key': KEY };
  const json = { ...auth, 'content-type': 'application/json' };
  for (const body of ['{', '[]', '{"sender":"x","content":"y","items":[{"__proto__":{"infected":1}}]}', 'null']) {
    assert.equal((await request('/a', body, json)).status, 400);
  }
  for (const override of [
    { sender: [] }, { sender: 'x'.repeat(97) }, { content: {} }, { content: ' ' }, { content: 'x'.repeat(8193) }, { content: '\ud800' },
    { sim: 'x'.repeat(65) }, { externalId: 'x'.repeat(129) }, { receivedAt: '2024-02-31' },
    { receivedAt: -1 }, { receivedAt: Date.now() + 86400000 * 2 }, { receivedAt: 'not-a-date' },
  ]) assert.equal((await request('/a', { ...sample, ...override }, auth)).status, 400);
  assert.equal((await request('/a?constructor.prototype.infected=1', sample, auth)).status, 400);
  assert.equal((await request('/a', new URLSearchParams({ ...sample, '__proto__[infected]': '1' }), auth)).status, 400);
  assert.equal({}.infected, undefined);
  assert.equal((await request('/a', 'x', { ...auth, 'content-type': 'application/xml' })).status, 415);
  assert.equal((await request('/a', Buffer.from([0xff]), json)).status, 400);
  assert.equal((await request('/a', 'x'.repeat(65537), auth)).status, 413);
  async function* chunks() { yield Buffer.alloc(50000); yield Buffer.alloc(20000); }
  assert.equal((await request('/a', chunks(), auth)).status, 413);
  assert.equal((await request('/a?text=' + 'x'.repeat(8200), undefined, auth)).status, 414);
  assert.equal((await request('/a', undefined, auth, 'PUT')).status, 405);
  assert.equal(rows.length, 0);
});

test('MQTT: 默认关闭，非法主机和代理形式不得开启连接', async () => {
  assert.deepEqual(startMqtt({}, fixture()).status(), { enabled: false, connected: false, error: null });
  for (const option of [
    ...['203.0.113.1', '172.32.0.1', '0.0.0.0', 'example.invalid', '127.1', 'localhost:1883', 'mqtt://127.0.0.1', '127.0.0.1@bad', '::ffff:127.0.0.1'].map(host => ({ host })),
    { port: 0 }, { port: 65536 }, { topicPrefix: 'foo/+' }, { topicPrefix: 'a/#' }, { password: 'no-user' },
  ]) {
    const mqtt = startMqtt({ enabled: true, ...option }, fixture());
    try {
      assert.equal(mqtt.status().connected, false);
      assert.ok(mqtt.status().error);
    } finally { await mqtt.close(); }
  }
});

async function until(condition, timeout = 6000) {
  const end = Date.now() + timeout;
  while (!condition()) {
    assert.ok(Date.now() < end, `等待超时：${condition}`);
    await delay(15);
  }
}

test('MQTT: 真实回环 broker、QoS 1、拒绝保留消息与跨设备写入、自动重连', { timeout: 90000 }, async t => {
  const ctx = fixture();
  const broker = await Aedes.createBroker({
    authenticate(client, user, password, done) {
      done(null, client.id === 'phone' || (user === 'reader' && password?.toString() === 'test-broker-key'));
    },
  });
  const server = tcpServer(broker.handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  let subscriber;
  let publisher;
  t.after(async () => {
    await subscriber?.close();
    await publisher?.endAsync(true);
    await new Promise(resolve => broker.close(resolve));
    await new Promise(resolve => server.close(resolve));
  });
  publisher = new MqttClient(() => createConnection({ host: '127.0.0.1', port }), { reconnectPeriod: 0, clientId: 'phone' });
  await once(publisher, 'connect');
  const publish = (id, data, retain = false) => publisher.publishAsync(`lab/messages/${id}`,
    typeof data === 'string' ? data : JSON.stringify(data), { qos: 1, retain });
  const data = { ...sample, device_id: 'a', token: KEY };
  await publish('a', { ...data, content: '旧的保留消息' }, true);
  const config = { enabled: true, host: 'localhost', port, topicPrefix: 'lab/messages', username: 'reader' };
  subscriber = startMqtt({ ...config, password: 'wrong-password' }, ctx);
  await until(() => subscriber.status().error);
  assert.equal(subscriber.status().connected, false);
  assert.doesNotMatch(subscriber.status().error, /wrong-password|reader/);
  await subscriber.close();
  subscriber = startMqtt({ ...config, password: 'test-broker-key' }, ctx);
  await until(() => subscriber.status().connected);
  await publish('a', { ...data, content: '在线保留消息' }, true);
  await until(() => subscriber.status().error?.includes('保留'));
  await publish('a', { ...data, token: 'demo-key-b' });
  await publish('a', { ...data, device_id: 'b' });
  await publish('b', { ...nested, deviceId: 'a' });
  await publish('a', sample);
  await publish('a', 'not-json');
  await publish('a', 'X'.repeat(65537));
  await publish('a', data);
  await publish('b', nested);
  await until(() => ctx.rows.length >= 2);
  assert.deepEqual(ctx.rows.map(row => [row.id, row.content]), [['a', '模拟短信'], ['b', '第二条']]);
  assert.equal(subscriber.status().error, null);
  const session = Object.values(broker.clients).find(c => c.id !== 'phone');
  session.close();
  await until(() => !subscriber.status().connected && subscriber.status().error);
  await until(() => subscriber.status().connected);
  await publish('a', { ...data, content: '重连成功' });
  await until(() => ctx.rows.length >= 3);
  assert.equal(ctx.rows[2].content, '重连成功');
  for (let i = 0; i < 65; i++) await publish('a', { ...data, content: `模拟重试 ${i}` });
  await until(() => subscriber.status().error?.includes('限流'));
  await publish('b', nested);
  await until(() => ctx.rows.at(-1).id === 'b');
  assert.ok(ctx.rows.filter(row => row.id === 'a').length <= 60);
  assert.equal(subscriber.status().error, null);
  await subscriber.close();
  assert.equal(subscriber.status().connected, false);
});
