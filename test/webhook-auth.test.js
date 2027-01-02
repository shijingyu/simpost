import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { openStore } from '../src/store.js'
import { createReceiver } from '../src/receive.js'
import { previewIngest } from '../src/ingest.js'

const sample = { from: 'DEMO', message: '双卡模拟短信', sim_slot: 1, messageId: 'shared' }

async function fixture(t) {
  const store = openStore(':memory:', {})
  const { token } = store.device('create', 'dual', { name: '模拟双卡网关' })
  const other = store.device('create', 'other', { name: '另一台' }).token
  const server = createServer(async (req, res) => {
    try { res.end(JSON.stringify(await receiver.ingest(req, new URL(req.url, 'http://localhost')))) }
    catch (error) { res.writeHead(error.status ?? 500).end(JSON.stringify({ error: error.message })) }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  const receiver = createReceiver({ store, adminPort: port, config: { httpOnly: true } })
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    await receiver.close(); await store.close()
  })
  async function post(headers, data = sample, query = '') {
    const req = request({ host: '127.0.0.1', port, path: '/api/webhook/sms/dual' + query,
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers } })
    req.end(JSON.stringify(data))
    const [res] = await once(req, 'response')
    const chunks = []
    for await (const chunk of res) chunks.push(chunk)
    const response = JSON.parse(Buffer.concat(chunks))
    const { logs } = await receiver.api('/api/receive', 'GET')
    const output = JSON.stringify({ response, logs })
    for (const secret of [token, other, sample.message, 'private-value', 'sensitivePath']) {
      assert.ok(!output.includes(secret), '回执和日志不能泄露凭据、正文或自定义路径')
    }
    return { status: res.statusCode, response, sources: logs[0].authSources }
  }
  return { store, token, other, post }
}

test('Webhook：识别 Token / Device Key 常用请求头和正文字段，双卡独立去重', async t => {
  const { post, store, token } = await fixture(t)
  for (const name of ['Token', 'Device-Key', 'DeviceKey', 'X-Token', 'X-Device-Key']) {
    const r = await post({ [name.toUpperCase()]: token })
    assert.equal(r.status, 200)
    assert.equal(r.response.duplicate, name !== 'Token')
    assert.deepEqual(r.sources, [name])
  }
  const second = { ...sample, sim_slot: 2 }
  for (const [prefix, label] of [['', 'Authorization（无前缀）'], ['Token ', 'Authorization: Token'], ['bEaReR ', 'Bearer']]) {
    const r = await post({ Authorization: prefix + token }, second)
    assert.equal(r.status, 200)
    assert.equal(r.response.duplicate, !!prefix)
    assert.deepEqual(r.sources, [label])
  }
  for (const field of ['token', 'Token', 'device_key', 'deviceKey']) {
    const r = await post({}, { ...sample, [field]: token })
    assert.equal(r.status, 200)
    assert.deepEqual(r.sources, ['正文 ' + field])
    assert.throws(() => previewIngest({ deviceId: 'dual', format: 'json', payload: JSON.stringify(sample),
      mapping: { content: field } }), { status: 400 })
  }
  assert.deepEqual(store.list({}).items.map(m => m.sim).sort(), ['1', '2'])
  assert.ok(store.list({}).items.every(m => m.sender === sample.from && m.content === sample.message))
})

test('Webhook：拒绝重复、冲突、缺失、错误或已撤销的设备密钥，不回退到其他凭据', async t => {
  const { post, store, token, other } = await fixture(t)
  assert.deepEqual((await post({})).sources, [])
  for (const headers of [
    { Token: other }, { 'Device-Key': other }, { Authorization: other }, { Token: '' },
    { Token: token, 'X-Device-Key': other }, { 'Device-Key': token, 'X-Token': other },
    { Token: token, Authorization: 'Basic private-value' }, { Token: token, Authorization: 'Bearer' },
    { Token: token, Authorization: `Token ${other}` }, { Token: token, Authorization: `${token},${token}` },
    ...['Authorization', 'X-Device-Key', 'Device-Key', 'Token', 'X-Token', 'DeviceKey'].map(k => ({ [k]: [token, token] }))
  ]) assert.equal((await post(headers)).status, 401)
  for (const value of [null, false, {}, other, 'private-value', '']) {
    assert.equal((await post({ Token: token }, { ...sample, device_key: value })).status, 401)
  }
  assert.equal((await post({ Token: token }, sample, '?token=private-value')).status, 401)
  assert.equal(store.list({}).total, 0)
  const r = await post({ Token: token, 'Device-Key': token }, { ...sample, token })
  assert.equal(r.status, 200)
  assert.deepEqual(r.sources, ['Device-Key', 'Token', '正文 token'])
  const next = store.device('rotate', 'dual', {}).token
  assert.equal((await post({ Token: token })).status, 401)
  store.device('update', 'dual', { enabled: false })
  assert.equal((await post({ 'Device-Key': next })).status, 401)
})

test('Webhook：自定义密钥映射仍校验冲突，解析失败时只记录固定来源标签', async t => {
  const { post, store, token, other } = await fixture(t)
  store.device('update', 'dual', { mapping: { token: 'auth.sensitivePath' } })
  const data = { ...sample, auth: { sensitivePath: token } }
  assert.equal((await post({ 'Device-Key': other }, data)).status, 401)
  const bad = await post({ 'X-Token': token }, { auth: data.auth })
  assert.equal(bad.status, 400)
  assert.deepEqual(bad.sources, ['X-Token', '自定义密钥字段'])
  assert.equal((await post({}, data)).status, 200)
})
