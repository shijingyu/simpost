import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import http from 'node:http'
import https from 'node:https'
import { start } from '../src/server.js'
import { createReceiver } from '../src/receive.js'

async function reserve(t) {
  const s = http.createServer()
  s.listen(0, '127.0.0.1')
  await once(s, 'listening')
  t.after(() => { if (s.listening) s.close() })
  let contacts = 0
  s.on('connection', () => { contacts++ })
  return { port: s.address().port, contacts: () => contacts, free: () => new Promise(resolve => s.close(resolve)) }
}

async function fixture(t) {
  const base = resolve(tmpdir(), 'sp-rx-'), home = mkdtempSync(base)
  const dir = join(home, 'data'), conf = join(home, 'conf'), file = join(conf, 'config.json')
  const init = execFileSync(process.execPath, [fileURLToPath(new URL('../src/admin.js', import.meta.url)), 'init'], {
    encoding: 'utf8', env: { ...process.env, SIMPOST_CONFIG_DIR: conf, SIMPOST_DATA_DIR: dir, SIMPOST_CERT: '', SIMPOST_KEY: '' },
  })
  const password = init.trim().split('：').at(-1)
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  const config = { ...read(), mcpOriginal: true, port: 0, mcpPort: 0 }
  writeFileSync(file, JSON.stringify(config))
  const ca = readFileSync(config.tls.cert)
  let app, cookie = ''
  t.after(async () => {
    await app?.close()
    assert.ok(home.startsWith(base) && home.length === base.length + 6 && resolve(home) === home)
    rmSync(home, { recursive: true })
  })
  async function request(path, method = 'GET', data, { plain = false, port = app.address.port, key } = {}) {
    const headers = { 'Content-Type': 'application/json' }
    if (key) headers['X-Device-Key'] = key
    else if (port === app.address.port && cookie) headers.Cookie = cookie
    const payload = data && JSON.stringify(data)
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload)
    const req = (plain ? http : https).request({ host: '127.0.0.1', port, method, path, ca, headers, agent: false })
    req.end(payload)
    const [res] = await once(req, 'response')
    const chunks = []
    for await (const c of res) chunks.push(c)
    if (res.headers['set-cookie']) cookie = res.headers['set-cookie'][0].split(';')[0]
    return { status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString()) }
  }
  async function restart() {
    await app?.close()
    app = await start(read(), dir, file)
    assert.equal((await request('/api/receive')).status, 401)
    assert.equal((await request('/api/demo/receive')).status, 401)
    assert.equal((await request('/api/login', 'POST', { password })).status, 200)
  }
  await restart()
  const settings = async () => (await request('/api/receive')).data
  return { request, restart, read, file, settings }
}

test('接收开关热更新、占用回滚、专用端口隔离、重启与配置冲突', async t => {
  const { request, read, file, restart, settings } = await fixture(t)
  const original = read(), current = await settings()
  const httpPort = await reserve(t), httpsPort = await reserve(t), occupied = await reserve(t)
  const save = value => request('/api/receive', 'PUT', value)
  const next = { ...current, httpEnabled: true, httpPort: httpPort.port, httpsPort: httpsPort.port, allowGet: false }
  assert.equal((await save(next)).status, 400)
  next.confirmPlain = true
  assert.equal((await save({ ...next, httpPort: current.adminPort })).status, 400)
  assert.equal((await save({ ...next, allowPost: false })).status, 400)
  await httpPort.free(); await httpsPort.free()
  assert.equal((await save({ ...next, httpPort: occupied.port })).status, 409)
  assert.deepEqual(read(), original)
  const saved = await save(next)
  assert.equal(saved.status, 200)
  assert.equal((await save(next)).status, 409)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(read().mcpOriginal, true)
  assert.deepEqual(read().auth, original.auth)
  const key = (await request('/api/devices', 'POST', { id: 'modem', name: '测试' })).data.token
  const hook = '/api/webhook/sms/modem', sms = { sender: 'TEST-SENDER', content: 'private-12345', externalId: 'abc' }
  assert.equal((await request(hook, 'POST', sms, { key })).status, 404)
  for (const o of [{ port: httpPort.port, plain: true }, { port: httpsPort.port }]) {
    assert.equal((await request('/api/receive', 'GET', undefined, o)).status, 404)
    assert.equal((await request('/api/login', 'POST', {}, o)).status, 404)
    assert.equal((await request(hook, 'GET', undefined, { ...o, key })).status, 405)
    assert.equal((await request(hook, 'POST', sms, { ...o, key })).status, 200)
  }
  assert.equal((await request(hook + '?token=secret-token', 'POST', sms, { port: httpsPort.port })).status, 401)
  const state = await settings()
  assert.deepEqual(state.logs.slice(0, 5).map(r => r.result), ['error', 'duplicate', 'error', 'ok', 'error'])
  assert.ok(state.logs[1].fields.includes('externalId'))
  assert.ok(!JSON.stringify(state).includes(key))
  assert.doesNotMatch(JSON.stringify(state), /private-12345|TEST-SENDER|secret-token/)
  const path = `/api/messages/${state.logs[1].messageId}`
  const message = (await request(path)).data
  assert.equal(message.content, sms.content)
  assert.equal(message.externalId, undefined)
  assert.notEqual((await request(path.replace('/api/', '/api/demo/'))).data.content, sms.content)
  await restart()
  const restored = await settings()
  assert.equal(restored.httpPort, httpPort.port); assert.deepEqual(restored.logs, [])
  assert.equal((await request(hook, 'POST', sms, { key, port: httpsPort.port })).status, 200)
  const disable = { ...restored, httpsPort: restored.adminPort, httpEnabled: false }
  assert.equal((await save(disable)).status, 200)
  await assert.rejects(request(hook, 'POST', sms, { key, port: httpPort.port, plain: true }), { code: 'ECONNREFUSED' })
  assert.equal((await request(hook, 'POST', sms, { key })).status, 200)
  assert.equal((await request(path, 'DELETE', {})).status, 200)
  assert.equal((await request(path)).status, 404)
  writeFileSync(file, JSON.stringify({ ...read(), changedByAdmin: true }))
  assert.equal((await save({ ...await settings(), allowGet: true })).status, 409)
  assert.equal(read().changedByAdmin, true)
  assert.equal((await settings()).allowGet, false)
})

test('仅管理员可模拟解析与修改映射；演示保存、连接测试、重置不影响真实设备', async t => {
  const { request, settings, read } = await fixture(t)
  const before = read()
  const real = await settings(), demo = (await request('/api/demo/receive')).data
  assert.ok(demo.logs.length > 0)
  const busy = await reserve(t)
  const next = { ...demo, httpEnabled: true, httpPort: busy.port, confirmPlain: true,
    mqtt: { ...demo.mqtt, enabled: true, port: busy.port, username: 'example', password: 'demo-only' } }
  assert.equal((await request('/api/demo/receive', 'PUT', next)).status, 200)
  assert.equal((await request('/api/demo/receive/test', 'POST', next)).data.simulated, true)
  assert.equal(busy.contacts(), 0)
  const mapping = { sender: 'event.person', content: 'event.body' }
  const sample = { deviceId: 'demo-lte', mapping, format: 'json', payload: JSON.stringify({ event: { person: 'test', body: '验证码 009922' }, token: 'discard' }) }
  for (const root of ['/api/demo/', '/api/']) {
    const parsed = await request(root + 'receive/preview', 'POST', sample)
    assert.equal(parsed.data.category, 'otp'); assert.equal(parsed.data.fields[0].value, '009922')
    assert.doesNotMatch(JSON.stringify(parsed.data), /discard/)
  }
  assert.equal((await request('/api/demo/receive/mapping', 'PUT', sample)).status, 200)
  assert.equal((await request('/api/receive/mapping', 'PUT', sample)).status, 404)
  assert.equal((await request('/api/summary')).data.total, 0)
  assert.equal((await request('/api/demo/summary')).data.total, 48)
  assert.deepEqual(await settings(), real); assert.deepEqual(read(), before)
  const { token } = (await request('/api/devices', 'POST', { id: 'demo-lte', name: '真实测试端' })).data
  assert.equal((await request('/api/receive/mapping', 'PUT', sample)).status, 200)
  assert.equal((await request('/api/webhook/sms/demo-lte', 'POST', JSON.parse(sample.payload), { key: token })).status, 401)
  assert.equal((await request('/api/webhook/sms/demo-lte', 'POST', { event: { person: 'test', body: 'ok' } }, { key: token })).status, 200)
  await request('/api/demo/reset', 'POST', {})
  assert.equal((await request('/api/demo/receive')).data.httpEnabled, false)
  assert.equal((await request('/api/summary')).data.total, 1)
  const write = mqtt => request('/api/receive', 'PUT', { ...real, mqtt })
  assert.equal((await write({ ...real.mqtt, host: 'example.org' })).status, 400)
  const saved = await write({ ...real.mqtt, username: 'test', password: 'nonpublic' })
  assert.equal(saved.status, 200); assert.equal(saved.data.mqtt.passwordSet, true)
  assert.doesNotMatch(JSON.stringify(saved), /nonpublic/)
  const changed = { ...saved.data, mqtt: { ...saved.data.mqtt, host: '192.168.1.20' } }
  assert.equal((await request('/api/receive/test', 'POST', changed)).status, 400)
  assert.equal((await request('/api/receive', 'PUT', changed)).status, 400)
  assert.equal((await request('/api/receive', 'PUT', saved.data)).status, 200)
  assert.equal(read().mqtt.password, 'nonpublic')
  assert.equal((await request('/api/receive', 'PUT', { ...await settings(), mqtt: { ...changed.mqtt, password: '' } })).status, 200)
  assert.equal(read().mqtt.password, '')
})

test('接收日志按最近 100 条限长，不存无法识别的设备 ID', async () => {
  const rx = createReceiver({ store: { getDevice: () => undefined }, adminPort: 8088 })
  for (let i = 0; i < 110; i++) await assert.rejects(rx.ingest({ method: 'GET', headers: {}, socket: { encrypted: true, localPort: 8088 } }, new URL('https://localhost/api/webhook/sms/unknown-sensitive')), { status: 401 })
  const state = await rx.api('/api/receive', 'GET')
  assert.equal(state.logs.length, 100)
  assert.doesNotMatch(JSON.stringify(state), /unknown-sensitive/)
  await rx.close()
})
