import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { start } from '../src/server.js'
import { clientPath, readClient } from '../src/mcp-http.js'

async function fixture(t, plain = true) {
  const base = join(realpathSync(tmpdir()), 'sp-mcp-http-'), home = mkdtempSync(base)
  const dir = join(home, 'data'), conf = join(home, 'config'), file = join(conf, 'config.json')
  let app
  t.after(async () => {
    await app?.close()
    assert.ok(home.startsWith(base) && home.length === base.length + 6 && realpathSync(home) === home)
    rmSync(home, { recursive: true })
  })
  const cli = (path, ...args) => promisify(execFile)(process.execPath, [fileURLToPath(new URL('../' + path, import.meta.url)), ...args], {
    timeout: 20000, env: { ...process.env, SIMPOST_DATA_DIR: dir, SIMPOST_CONFIG_DIR: conf, SIMPOST_CERT: '', SIMPOST_KEY: '' } })
  const { stdout } = await cli('src/admin.js', 'init', ...(plain ? ['--http-only'] : []))
  const load = () => JSON.parse(readFileSync(file))
  const save = data => writeFileSync(file, JSON.stringify(data))
  const restart = async () => {
    await app?.close()
    app = await start(load(), dir, file)
    return app
  }
  const initial = load()
  assert.ok(initial.mcpPort >= 8090 && initial.mcpPort <= 8099)
  save({ ...initial, port: 0 })
  return { cli, home, file, dir, load, save, restart, password: stdout.trim().split('：').at(-1) }
}

async function sdk(profile) {
  const client = new Client({ name: 'simpost-http-test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(profile.url), { requestInit: { headers: profile.headers } }))
  return client
}

test('HTTP MCP：独立入口、自动配置、标准 SDK、多客户端、脱敏与原文、重启复用', async t => {
  const { cli, dir, restart, load, save, password } = await fixture(t)
  const reserved = createServer().listen(0, '127.0.0.1')
  await once(reserved, 'listening')
  save({ ...load(), httpIngestPort: reserved.address().port })
  await new Promise(done => reserved.close(done))
  const app = await restart(), profile = readClient(dir, true)
  const admin = `http://127.0.0.1:${app.address.port}`, ingest = `http://127.0.0.1:${app.ingest.port}`
  assert.equal(profile.url, app.mcpUrl)
  assert.equal(statSync(clientPath(dir)).mode & 0o777, 0o600)
  assert.notEqual(profile.url, admin + '/mcp')
  const post = (url, data, headers) => fetch(url, { method: 'POST', body: JSON.stringify(data), headers: { 'Content-Type': 'application/json', ...headers } })
  const cookie = (await post(admin + '/api/login', { password })).headers.get('set-cookie').split(';')[0]
  const { token } = await (await post(admin + '/api/devices', { id: 'test', name: '测试设备' }, { cookie })).json()
  const summary = await (await fetch(admin + '/api/summary', { headers: { cookie } })).text()
  assert.ok(!summary.includes(profile.headers.Authorization.slice(7)))
  const push = content => post(ingest + '/api/webhook/sms/test', { sender: '测试', content }, { 'X-Device-Key': token })
  for (const text of ['验证码：00aB19', '快递取件码：A-07-0012']) assert.equal((await push(text)).status, 200)
  for (const url of [admin, ingest]) assert.notEqual((await post(url + '/mcp', {}, profile.headers)).status, 200)
  for (const headers of [{}, { cookie }, { Authorization: 'Bearer ' + token }, { Authorization: 'Bearer ' + 'x'.repeat(43) }]) {
    assert.equal((await post(profile.url, {}, headers)).status, 401)
  }
  const a = await sdk(profile), b = await sdk(profile)
  const { tools } = await a.listTools()
  assert.equal(tools.length, 8)
  assert.ok(tools.every(x => x.annotations.readOnlyHint && x.name !== 'sms_send'))
  assert.match(a.getInstructions(), /不打码/)
  const query = async (client, name, args = {}) => {
    const result = await client.callTool({ name, arguments: args })
    assert.ok(!result.isError)
    return JSON.parse(result.content[0].text)
  }
  const [messages, parcels] = await Promise.all([query(a, 'sms_list'), query(b, 'sms_parcels')])
  assert.equal(messages.total, 2); assert.equal(parcels.total, 1)
  assert.doesNotMatch(JSON.stringify(messages), /00aB19|A-07-0012/)
  assert.equal((await query(a, 'sms_search', { q: '00aB19' })).total, 0)
  assert.ok((await a.callTool({ name: 'sms_send', arguments: {} })).isError)
  await a.close(); await b.close()
  save({ ...load(), port: app.address.port, mcpOriginal: true })
  await restart()
  assert.deepEqual(readClient(dir, true), profile)
  // Probe readiness from a new process, independent of the old fetch connection pool.
  assert.match((await cli('deploy/check-mcp.js')).stdout, /9 个工具已验证/)
  const fresh = await sdk(profile)
  assert.equal((await query(fresh, 'sms_search', { q: '00aB19' })).total, 1)
  assert.equal((await query(fresh, 'sms_parcels')).items[0].pickupCode, 'A-07-0012')
  await fresh.close()
})

test('HTTP MCP：九个工具与 stdio 完全一致；只读隔离、指定卡槽、网关去重与关闭直发', async t => {
  const { dir, restart, password } = await fixture(t)
  const app = await restart()
  const full = await sdk(readClient(dir)), reader = await sdk(readClient(dir, true))
  const local = new Client({ name: 'stdio-parity', version: '1' })
  const hits = []
  const gateway = createServer(async (req, res) => {
    const bytes = []
    for await (const chunk of req) bytes.push(chunk)
    hits.push(JSON.parse(Buffer.concat(bytes)))
    res.end('{"ok":true}')
  }).listen(0, '127.0.0.1')
  await once(gateway, 'listening')
  t.after(async () => {
    await Promise.all([local.close(), full.close(), reader.close()])
    await new Promise(resolve => gateway.close(resolve))
  })
  await local.connect(new StdioClientTransport({ command: process.execPath, env: { HOME: dir }, args: [
    fileURLToPath(new URL('../mcp/server.js', import.meta.url)), '--socket', app.socket, '--send-socket', app.sendSocket] }))
  const { tools } = await full.listTools()
  assert.equal(tools.length, 9)
  assert.deepEqual(tools, (await local.listTools()).tools)
  assert.equal(full.getInstructions(), local.getInstructions())
  assert.equal((await reader.listTools()).tools.length, 8)
  const message = { from: '13800000000', to: '10086', text: '模拟短信', requestId: 'http-test-0001' }
  const send = client => client.callTool({ name: 'sms_send', arguments: message })
  assert.ok((await send(full)).isError)
  const api = `http://127.0.0.1:${app.address.port}/api/`
  const login = await fetch(api + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) })
  const headers = { 'Content-Type': 'application/json', Cookie: login.headers.get('set-cookie').split(';')[0] }
  const route = { from: message.from, name: '测试', slot: '2', enabled: true, auth: 'none', success: 'ok',
    url: `http://127.0.0.1:${gateway.address().port}/send`, template: '{"to":"{{to}}","body":"{{text}}","sim":"{{slot}}"}' }
  async function enable(enabled) {
    const { revision } = await (await fetch(api + 'send', { headers })).json()
    const response = await fetch(api + 'send', { method: 'PUT', headers, body: JSON.stringify({ revision, enabled,
      confirmPlain: true, confirmDirect: true, routes: [route] }) })
    assert.equal(response.status, 200)
  }
  await enable(true)
  assert.ok((await send(reader)).isError)
  const profile = readClient(dir)
  const notification = await fetch(profile.url, { method: 'POST', headers: { ...profile.headers,
    'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'sms_send', arguments: message } }) })
  assert.equal(notification.status, 400)
  assert.deepEqual(hits, [])
  const result = JSON.parse((await send(full)).content[0].text)
  assert.equal(result.status, 'accepted'); assert.equal(result.duplicate, false)
  for (const client of [full, local]) assert.equal(JSON.parse((await send(client)).content[0].text).duplicate, true)
  await enable(false)
  assert.ok((await send(full)).isError)
  assert.deepEqual(hits, [{ to: message.to, body: message.text, sim: '2' }])
})

test('HTTP MCP：路径、方法、Host、Origin、请求大小、鉴权和私有文件保护', async t => {
  const { dir, restart } = await fixture(t)
  await restart()
  const { url, headers } = readClient(dir)
  const send = (path, extra = {}, body = '{}', method = 'POST') => new Promise((resolve, reject) => {
    const req = request(new URL(path, url), { method, headers: { ...headers, Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json', ...extra } }, res => { res.resume(); resolve(res.statusCode) })
    req.on('error', reject); req.end(body)
  })
  for (const path of ['/', '/api/summary', '/api/webhook/sms/test', '/v1/sms_list', '/mcp?token=test', '/mcp/']) assert.equal(await send(path), 404)
  for (const method of ['GET', 'DELETE', 'OPTIONS']) assert.equal(await send('/mcp', {}, '', method), 405)
  for (const extra of [{ Origin: 'https://untrusted.invalid' }, { Origin: 'null' }, { Host: 'other.invalid' }]) assert.equal(await send('/mcp', extra), 403)
  assert.equal(await send('/mcp', { Authorization: [headers.Authorization, headers.Authorization] }), 401)
  assert.equal(await send('/mcp', { 'Content-Type': 'text/plain' }), 415)
  assert.equal(await send('/mcp', { Accept: 'text/html' }), 406)
  assert.equal(await send('/mcp', {}, '[]'), 400)
  assert.equal(await send('/mcp', {}, '{'), 400)
  assert.equal(await send('/mcp', {}, 'x'.repeat(65537)), 413)
  chmodSync(clientPath(dir), 0o644)
  await assert.rejects(restart(), /权限/)
})

test('HTTPS MCP：旧配置显式升级，安装自检只查工具、不打印令牌；拒绝端口冲突', async t => {
  const { dir, home, file, cli, load, save, restart } = await fixture(t, false)
  const current = load(); delete current.mcpPort
  save(current)
  const old = await restart(); assert.equal(old.mcpUrl, null); await old.close()
  const port = old.address.port
  save({ ...current, port })
  await cli('src/admin.js', 'enable-mcp')
  const enabled = load()
  assert.deepEqual({ ...enabled, mcpPort: undefined }, { ...current, port, mcpPort: undefined })
  await cli('src/admin.js', 'enable-mcp'); assert.deepEqual(load(), enabled)
  await restart()
  const { url, headers } = readClient(dir)
  assert.match(url, /^https:\/\/127\.0\.0\.1:809\d\/mcp$/)
  const { stdout, stderr } = await cli('deploy/check-mcp.js', '--wait')
  assert.match(stdout, /9 个工具已验证/)
  assert.ok(!(stdout + stderr).includes(headers.Authorization.slice(7)))
  for (const path of [file, join(dir, 'sessions.json'), clientPath(dir, true)]) {
    await assert.rejects(cli('deploy/connect-mcp.js', path))
  }
  assert.deepEqual(load(), enabled)
  const target = join(home, 'client.json')
  await cli('deploy/connect-mcp.js', target)
  assert.equal(statSync(target).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(readFileSync(target)).mcpServers.simpost, readClient(dir))
  const existing = { settings: { theme: 'dark' }, mcpServers: { other: { command: 'example' } } }
  writeFileSync(target, JSON.stringify(existing))
  for (let i = 0; i < 2; i++) {
    const output = await cli('deploy/connect-mcp.js', target)
    assert.ok(!(output.stdout + output.stderr).includes(headers.Authorization.slice(7)))
    assert.deepEqual(JSON.parse(readFileSync(target)), { ...existing, mcpServers: { ...existing.mcpServers, simpost: readClient(dir) } })
  }
  for (const invalid of ['{', '{"mcpServers":{"simpost":{"command":"keep"}}}', '[]']) {
    writeFileSync(target, invalid)
    await assert.rejects(cli('deploy/connect-mcp.js', target))
    assert.equal(readFileSync(target, 'utf8'), invalid)
  }
  for (const mcpPort of [port, '8090', -1, 65536]) {
    save({ ...enabled, mcpPort })
    await assert.rejects(cli('src/admin.js', 'enable-mcp'), /独立端口/)
  }
})
