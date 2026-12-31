import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { deliverGateway, previewGateway, validateGateway } from '../src/gateway.js'

const config = {
  url: 'http://127.0.0.1/send', auth: 'bearer', key: 'dummy-key', slot: 'slot-2', success: 'ok',
  template: JSON.stringify({ sender: '{{from}}', phones: ['{{to}}'], body: { text: '{{text}}', slot: '{{slot}}' },
    tag: 'REQ:{{requestId}}', notify: false, count: 1, extra: null }),
}
const message = { from: '10001', to: '10086', text: '模拟 " }, "to":"123"\n$& {{to}} {{slot}}', requestId: 'demo-001' }
const expected = { sender: message.from, phones: [message.to], body: { text: message.text, slot: config.slot },
  tag: 'REQ:demo-001', notify: false, count: 1, extra: null }
const safe = e => e.status === 400 && /[一-龥]/.test(e.message) && !/dummy|secret|https?:/.test(e.message)

async function fixture(t, reply) {
  const calls = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    calls.push({ method: req.method, path: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(chunks)) })
    reply(req, res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const url = `http://127.0.0.1:${server.address().port}`
  const send = (path, extra) => deliverGateway({ ...config, url: url + path, ...extra }, message)
  return { calls, url, send }
}

test('下发地址仅接受标准私有 IPv4 或指定回环，不接受凭据、片段、查询及地址变体', () => {
  for (const url of ['http://127.0.0.1:1', 'https://192.168.1.20/send', 'http://10.1.0.1:65535/api',
    'https://172.16.0.1', 'http://172.31.255.254/']) {
    assert.equal(validateGateway({ ...config, url, key: undefined }), undefined)
  }
  for (const url of [null, 1, 'file:///secret', 'http://0.0.0.0', 'http://localhost', 'http://example.invalid',
    'http://127.0.0.2', 'http://127.1', 'http://2130706433', 'http://0177.0.0.1', 'http://0x7f.0.0.1',
    'http://[::1]', 'http://127.0.0.1.', 'http://127.0.0.01', 'http://%31%32%37.0.0.1', 'http://169.254.169.254',
    'http://172.15.1.1', 'http://172.32.0.1', 'http://192.169.0.1', 'https://8.8.8.8', 'http://192.168.1.1:0',
    'http://127.0.0.1:65536', 'http://127.0.0.1:', 'http://secret@127.0.0.1', 'http://127.0.0.1@8.8.8.8',
    'http://127.0.0.1/?secret', 'http://127.0.0.1/?', 'http://127.0.0.1/#', 'http://127.0.0.1/a\\b',
    'http://127.0.0.1/\nsecret', 'http://127.0.0.1/%0d%0a', 'https://127.0.0.1//outside.invalid']) {
    assert.throws(() => validateGateway({ ...config, url }), safe)
  }
})

test('下发模板拒绝危险键、缺失/未知变量、错误类型、超限大小与深度', () => {
  for (const template of [null, '{}', [], '[]', 'secret', 'null', '{"to":"{{to}}"}', '{"text":"{{text}}"}',
    '{"{{to}}":"{{to}}{{text}}"}', '{"data":{"constructor":"{{to}}{{text}}"}}',
    '{"__proto__":"{{to}}{{text}}"}', '{"x.prototype.y":"{{to}}{{text}}"}',
    '{"x":"{{to}}{{text}}{{key}}"}', '{"x":"{{to}}{{text}} {{unknown"}', '{"x":"{{to}}{{{text}}}"}',
    '{"x":"{{to}}{{text}}","n":1e999}', config.template.padEnd(4097),
    '{"x":' + '['.repeat(13) + '"{{to}}{{text}}"' + ']'.repeat(13) + '}']) {
    assert.throws(() => validateGateway({ ...config, template }), safe)
  }
  for (const route of [null, { ...config, auth: 'secret' }, { ...config, success: 'secret' }]) {
    assert.throws(() => validateGateway(route), safe)
  }
  assert.throws(() => previewGateway(config, { ...message, text: '汉'.repeat(24000) }), safe)
})

test('预览不触网、不回显密钥；POST 仅一次，安全替换引号、换行、变量与请求头', async t => {
  const { calls, url, send } = await fixture(t, (_, res) => res.end('{"ok":true}'))
  for (const auth of ['none', 'bearer', 'x-api-key']) {
    const preview = previewGateway({ ...config, auth, url }, message)
    assert.deepEqual(preview.body, expected)
    assert.equal(preview.url, url)
    assert.ok(!JSON.stringify(preview).includes(config.key))
    assert.equal((await send('/test', { auth })).status, 'accepted')
  }
  for (const key of ['', undefined, 'secret\r\nx: 1', 'x'.repeat(513)]) {
    assert.equal((await send('/test', { key })).status, 'rejected')
  }
  assert.equal(calls.length, 3)
  for (const { method, path, headers, body } of calls) {
    assert.equal(method, 'POST')
    assert.equal(path, '/test')
    assert.match(headers['content-type'], /^application\/json/)
    assert.deepEqual(body, expected)
  }
  assert.equal(calls[0].headers.authorization, undefined)
  assert.equal(calls[0].headers['x-api-key'], undefined)
  assert.equal(calls[1].headers.authorization, 'Bearer dummy-key')
  assert.equal(calls[2].headers['x-api-key'], 'dummy-key')
})

test('只承认指定的成功条件；拒绝、重定向、超大、畸形和截断响应不重试、不泄露内容', async t => {
  const cases = [
    ['http', 204, '', 'accepted'], ['ok', 200, '{"ok":false}', 'rejected'], ['ok', 200, '{"ok":1}', 'unknown'],
    ['code0', 201, '{"code":0}', 'accepted'], ['code0', 200, '{"code":"0"}', 'unknown'],
    ['code0', 200, '{"code":3,"detail":"secret"}', 'rejected'], ['ok', 200, 'secret', 'unknown'],
    ['http', 307, 'secret', 'unknown'], ['http', 403, 'secret', 'rejected'], ['ok', 409, 'secret', 'unknown'],
    ['ok', 500, '{"ok":true}', 'unknown'], ['http', 200, 'x'.repeat(65537), 'unknown'], ['http', 200, null, 'unknown'],
  ]
  const { calls, send } = await fixture(t, (req, res) => {
    const [, status, content] = cases[Number(req.url.slice(1))] ?? ['http', 200, 'redirect']
    if (status === 307) res.setHeader('Location', '/other')
    res.writeHead(status)
    if (content === null) { res.write('secret'); res.destroy(); return }
    res.end(content)
  })
  for (const [i, [success, , , status]] of cases.entries()) {
    const result = await send('/' + i, { success })
    assert.equal(result.status, status)
    assert.doesNotMatch(JSON.stringify(result), /dummy|secret|模拟|127\.0\.0\.1/)
  }
  assert.equal(calls.length, cases.length)
})

test('网关持续回传数据仍触发五秒总超时，断开连接且绝不补发', { timeout: 10000 }, async t => {
  const { promise, resolve } = Promise.withResolvers()
  const { calls, send } = await fixture(t, (_, res) => {
    const interval = setInterval(() => res.write(' '), 100)
    res.once('close', () => { clearInterval(interval); resolve() })
  })
  const start = Date.now()
  assert.equal((await send('/slow')).status, 'unknown')
  await promise
  assert.ok(Date.now() - start >= 4500 && Date.now() - start < 8500)
  assert.equal(calls.length, 1)
})
