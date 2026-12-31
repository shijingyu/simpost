import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const entry = fileURLToPath(new URL('../mcp/server.js', import.meta.url));
const sample = { from: '13800000000', to: '10086', text: '55565' };
const accepted = { id: 'c08511dd-9b8d-47a2-95de-91262ca7aa2b', status: 'accepted', duplicate: false };

// Only temporary Unix sockets: never connect to a real device or gateway.
async function fixture(t, mode = 'cli') {
  const prefix = join(await realpath(tmpdir()), 'sp-send-');
  const home = await mkdtemp(prefix);
  const readerPath = join(home, 'read.sock'), senderPath = join(home, 'send.sock');
  const reads = [], sends = [], responses = [];
  const reader = createServer((req, res) => {
    reads.push([req.method, req.url]);
    res.end('{}');
  });
  const sender = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    sends.push([req.method, req.url, req.headers['content-type'], JSON.parse(Buffer.concat(chunks).toString())]);
    const respond = responses.shift();
    if (respond) return respond(res);
    res.end(JSON.stringify({ ...accepted, token: 'SECRET', raw: 'SECRET' }));
  });
  const client = new Client({ name: 'send-test', version: '1' });
  t.after(async () => {
    await client.close();
    for (const s of [sender, reader]) if (s.listening) await new Promise(done => s.close(done));
    assert.ok(home.startsWith(prefix) && home.length === prefix.length + 6 && await realpath(home) === home);
    await rm(home, { recursive: true });
  });
  reader.listen(readerPath);
  await once(reader, 'listening');
  sender.listen(senderPath);
  await once(sender, 'listening');
  const args = [entry, '--socket', readerPath];
  const env = { HOME: home, SIMPOST_SEND_SOCKET: senderPath };
  if (mode === 'cli') {
    env.SIMPOST_SEND_SOCKET = join(home, 'wrong.sock');
    args.push('--send-socket', senderPath);
  }
  await client.connect(new StdioClientTransport({ command: process.execPath, args, env }));
  const send = (overrides = {}) => client.callTool({ name: 'sms_send', arguments: { ...sample, ...overrides } });
  return { reads, sends, responses, client, send };
}

test('只有独立发送通道可下发；CLI 优先，发送工具标记副作用，严格限定输出', async t => {
  const { client, send, reads, sends } = await fixture(t);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 9);
  const tool = tools.find(t => t.name === 'sms_send');
  assert.deepEqual(tool.inputSchema.required, ['from', 'to', 'text']);
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.deepEqual(tool.annotations, { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true });
  assert.match(client.getInstructions(), /用户本次明确/);
  assert.match(tool.description, /不得自动重试/);
  await client.callTool({ name: 'sms_devices', arguments: {} });
  const text = ' 前后空格 &\n保留  ', requestId = 'request_01';
  const result = await send({ from: '+86 138-0000-0000', to: '+1 234-56', text, requestId });
  assert.ok(!result.isError);
  const value = JSON.parse(result.content[0].text);
  assert.match(value.message, /不代表短信已送达/);
  assert.deepEqual(value, { ...accepted, message: value.message });
  assert.deepEqual(reads, [['GET', '/v1/sms_devices']]);
  assert.deepEqual(sends, [['POST', '/v1/sms_send', 'application/json', { ...sample, to: '+123456', text, requestId }]]);
});

test('环境变量可单独启用；非法参数不下发，省略请求标识时每次生成新 UUID', async t => {
  const { send, sends } = await fixture(t, 'env');
  for (const invalid of [
    { from: '138888888' }, { from: '12300000000' }, { from: '0013800000000' }, { to: '' }, { to: '12' },
    { to: '10086,10010' }, { to: '1'.repeat(21) }, { to: '10086\n' }, { text: 55565 }, { text: ' \n' },
    { text: 'x\0' }, { text: '🦊'.repeat(251) }, { requestId: 'abc' }, { requestId: 'a'.repeat(65) },
    { requestId: 'invalid/id' }, { socket: '/tmp/other.sock' }, { url: 'https://example.invalid' },
  ]) assert.equal((await send(invalid)).isError, true, JSON.stringify(invalid));
  assert.equal(sends.length, 0);
  for (let i = 0; i < 2; i++) assert.ok(!(await send()).isError);
  const ids = sends.map(([, , , body]) => body.requestId);
  for (const id of ids) assert.match(id, /^[a-f\d-]{36}$/);
  assert.notEqual(ids[0], ids[1]);
});

test('仅网关已接受视为成功，重复请求不报作新发送；异常不泄漏详情、不重试', async t => {
  const { send, sends, responses } = await fixture(t);
  for (const status of ['accepted', 'pending', 'rejected', 'unknown']) {
    responses.push(res => res.end(JSON.stringify({ ...accepted, status, duplicate: true, raw: 'SECRET' })));
    const result = await send();
    assert.equal(result.isError, status !== 'accepted');
    assert.match(result.content[0].text, /未再次下发/);
    assert.doesNotMatch(result.content[0].text, /SECRET/);
  }
  const failures = [
    ...[400, 403, 404, 409, 429, 503, 500].map(status => res => res.writeHead(status).end('SECRET')),
    res => res.end('SECRET'), res => res.end('SECRET'.repeat(1024)), res => res.destroy(),
    res => res.end(JSON.stringify({ ...accepted, status: 'SECRET' })),
    res => res.end(JSON.stringify({ ...accepted, id: 'SECRET/?' })),
  ];
  for (const failure of failures) {
    responses.push(failure);
    const result = await send();
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /勿自动重发/);
    assert.doesNotMatch(JSON.stringify(result), /SECRET|sp-send-|ECONNRESET/);
  }
  assert.equal(sends.length, 4 + failures.length);
});

test('空、相对或与只读路径相同的发送套接字均拒绝启动', () => {
  for (const path of ['', 'relative.sock', '/tmp/test/../read.sock']) {
    const child = spawnSync(process.execPath, [entry, '--socket', '/tmp/read.sock', '--send-socket', path], {
      env: { HOME: '/tmp' }, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(child.status, 1);
    assert.match(child.stderr, /启动失败/);
    assert.doesNotMatch(child.stderr, /read\.sock|relative\.sock/);
  }
});
