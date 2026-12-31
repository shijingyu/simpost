import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import http from 'node:http'
import https from 'node:https'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { start } from '../src/server.js'

const sample = { from: '13800000000', to: '10086', text: '55565' }
const msg = { ...sample, requestId: 'test-req-1' }
const entry = path => fileURLToPath(new URL('../' + path, import.meta.url))

async function fixture(t) {
  const prefix = join(realpathSync(tmpdir()), 'sp-out-'), home = mkdtempSync(prefix)
  const dir = join(home, 'd'), conf = join(home, 'c'), file = join(conf, 'config.json')
  let app, cookie = '', client
  const hits = []
  const server = http.createServer(async (req, res) => {
    const parts = []
    for await (const part of req) parts.push(part)
    const payload = JSON.parse(Buffer.concat(parts).toString())
    hits.push({ path: req.url, key: req.headers['x-api-key'], payload })
    if (payload.body === 'lost') return res.destroy()
    res.end(JSON.stringify({ ok: payload.body !== 'reject', private: 'raw-gateway-response' }))
  })
  t.after(async () => {
    await client?.close()
    await app?.close()
    await new Promise(resolve => server.close(resolve))
    assert.ok(home.startsWith(prefix) && home.length === prefix.length + 6 && realpathSync(home) === home)
    rmSync(home, { recursive: true })
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const route = { from: sample.from, name: '主卡', slot: '2', enabled: true,
    url: `http://127.0.0.1:${server.address().port}/send`, auth: 'x-api-key', key: 'fixture-only', success: 'ok',
    template: '{"phone":"{{to}}","body":"{{text}}","slot":"{{slot}}","source":"{{from}}"}' }
  const init = execFileSync(process.execPath, [entry('src/admin.js'), 'init'], { encoding: 'utf8',
    env: { ...process.env, SIMPOST_CONFIG_DIR: conf, SIMPOST_DATA_DIR: dir, SIMPOST_CERT: '', SIMPOST_KEY: '' } })
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, JSON.stringify({ ...read(), port: 0, mcpPort: 0 }))
  const ca = readFileSync(read().tls.cert)
  async function api(path, method = 'GET', data, socketPath) {
    const req = (socketPath ? http : https).request({ ...(socketPath ? { socketPath } : { host: '127.0.0.1', port: app.address.port, ca }),
      path, method, agent: false, headers: { 'Content-Type': 'application/json', Cookie: socketPath ? '' : cookie } })
    req.end(data && JSON.stringify(data))
    const [res] = await once(req, 'response')
    if (path === '/api/login') cookie = res.headers['set-cookie'][0].split(';')[0]
    const chunks = []
    for await (const b of res) chunks.push(b)
    return { status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString()) }
  }
  async function restart() {
    await app?.close(); cookie = ''
    app = await start(read(), dir, file)
    assert.equal(statSync(app.sendSocket).mode & 0o777, 0o600)
    assert.equal((await api('/api/send')).status, 401)
    assert.equal((await api('/api/login', 'POST', { password: init.trim().split('：').at(-1) })).status, 200)
  }
  await restart()
  const get = async () => (await api('/api/send')).data
  async function enable() {
    const r = await api('/api/send', 'PUT', { revision: (await get()).revision, enabled: true, confirmDirect: true,
      confirmPlain: true, routes: [{ ...route, from: '13900000000', slot: '1' }, route] })
    assert.equal(r.status, 200); return r.data
  }
  async function mcp() {
    client = new Client({ name: 'simpost-outbound-test', version: '1' })
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [entry('mcp/server.js'), '--socket', app.socket, '--send-socket', app.sendSocket], env: { HOME: home } }))
    return args => client.callTool({ name: 'sms_send', arguments: args })
  }
  const send = data => api('/v1/sms_send', 'POST', data, app.sendSocket)
  return { api, hits, route, get, enable, send, mcp, restart, app, dir, read }
}

test('发送默认关闭，管理页与只读套接字不能下发，演示和模拟预览绝不联网', async t => {
  const { api, hits, get, route, app, send } = await fixture(t)
  assert.equal((await send(msg)).status, 403)
  assert.equal((await api('/v1/sms_send', 'POST', msg, app.socket)).status, 404)
  assert.equal((await api('/v1/sms_list', 'GET', null, app.sendSocket)).status, 404)
  for (const root of ['/api/', '/api/demo/']) {
    assert.equal((await api(root + 'send', 'POST', msg)).status, 404)
    const preview = await api(root + 'send/preview', 'POST', { route, to: msg.to, text: msg.text })
    assert.equal(preview.data.body.phone, msg.to)
    assert.ok(!JSON.stringify(preview).includes(route.key))
  }
  const demo = (await api('/api/demo/send')).data
  const saved = await api('/api/demo/send', 'PUT', { ...demo, routes: [route], enabled: true, confirmDirect: true, confirmPlain: true })
  assert.equal(saved.data.enabled, true)
  assert.equal((await get()).enabled, false)
  assert.equal((await send(msg)).status, 403)
  assert.deepEqual(hits, [])
})

test('线路按号码唯一，切换网关不可复用密钥，持久化与接收设置互不覆盖', async t => {
  const { api, route, get, enable, read, restart } = await fixture(t)
  const next = { ...await get(), enabled: true, routes: [route] }
  const save = data => api('/api/send', 'PUT', data)
  assert.equal((await save(next)).status, 400)
  assert.equal((await save({ ...next, confirmDirect: true })).status, 400)
  const saved = await enable()
  assert.equal((await save(next)).status, 409)
  assert.ok(saved.routes[0].keySet && !JSON.stringify(saved).includes(route.key))
  const update = r => save({ ...saved, confirmDirect: true, confirmPlain: true, routes: [saved.routes[0], r] })
  assert.equal((await update({ ...saved.routes[1], url: route.url + '2' })).status, 400)
  assert.equal((await update({ ...saved.routes[1], from: '+86 139-0000-0000' })).status, 400)
  assert.equal((await update({ ...saved.routes[1], name: '改名' })).status, 200)
  assert.equal((await api('/api/receive', 'PUT', { ...(await api('/api/receive')).data, allowGet: false })).status, 200)
  await restart()
  assert.equal((await get()).routes[1].name, '改名')
  assert.equal(read().outbound.routes[1].key, route.key)
  assert.equal(read().reception.allowGet, false)
})

test('真实 MCP stdio → 专用套接字 → 模拟 HTTP 网关，匹配第二条线路且重启不重发', async t => {
  const { hits, enable, mcp, restart, get, route, dir, send } = await fixture(t)
  await enable()
  const call = await mcp()
  const response = await call({ ...sample, from: '+86 138-0000-0000' })
  assert.ok(!response.isError)
  const result = JSON.parse(response.content[0].text)
  assert.equal(result.status, 'accepted')
  assert.equal(result.duplicate, false)
  assert.deepEqual(hits, [{ path: '/send', key: route.key, payload: { source: msg.from, slot: '2', phone: msg.to, body: msg.text } }])
  assert.equal(JSON.parse((await call(sample)).content[0].text).duplicate, true)
  assert.equal((await call({ ...sample, from: '13700000000' })).isError, true)
  await restart()
  const again = await send(msg)
  assert.deepEqual(again.data, { id: result.id, duplicate: true, status: 'accepted' })
  assert.equal((await send({ ...msg, to: '10010' })).status, 409)
  assert.equal(hits.length, 1)
  const logs = (await get()).logs
  assert.equal(logs[0].status, 'accepted')
  assert.doesNotMatch(JSON.stringify(logs), /13800000000|10086|55565|fixture-only|raw-gateway-response/)
  assert.equal(statSync(join(dir, 'sender.sqlite')).mode & 0o777, 0o600)
})

test('并发合并、拒绝与断连不重试、限流、总开关即时生效', async t => {
  const { hits, api, send, enable, get } = await fixture(t)
  await enable()
  assert.equal((await send({ ...msg, url: 'http://127.0.0.1/' })).status, 400)
  const pair = await Promise.all([send(msg), send(msg)])
  assert.equal(pair.filter(r => r.data.duplicate).length, 1)
  assert.equal(hits.length, 1)
  for (const [text, expected] of [['lost', 'unknown'], ['reject', 'rejected'], ['x', 'accepted'], ['y', 'accepted']]) {
    const data = { ...msg, text, requestId: 'request-' + text }
    assert.equal((await send(data)).data.status, expected)
    assert.equal((await send(data)).data.duplicate, true)
  }
  assert.equal((await send({ ...msg, text: 'z', requestId: 'request-z' })).status, 429)
  assert.equal((await api('/api/send', 'PUT', { ...await get(), enabled: false })).status, 200)
  assert.equal((await send(msg)).status, 403)
  assert.equal(hits.length, 5)
})
