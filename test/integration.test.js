import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import http from 'node:http'
import https from 'node:https'
import { unzipSync, strFromU8 } from 'fflate'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { start } from '../src/server.js'
import { network } from '../src/config.js'

test('拒绝通配和公网监听；不放行其他子网', () => {
  for (const ip of ['0.0.0.0', '::', '8.8.8.8', '172.32.1.5', 'localhost', '127.0.0.1.example.com']) {
    assert.throws(() => network(ip, 24))
  }
  const permitted = network('192.168.1.5', 24)
  for (const ip of ['192.168.1.8', '127.0.0.1']) assert.equal(permitted(ip), true)
  for (const ip of ['192.168.2.8', '203.0.113.1', '::1', '172.16.1.2']) assert.equal(permitted(ip), false)
})

test('真实 HTTPS / SSE → SQLite → Unix socket → MCP stdio；多卡、脱敏、导出、重启', { timeout: 30000 }, async t => {
  const base = resolve(tmpdir(), 'sp-it-'), home = mkdtempSync(base)
  const dir = join(home, 'state'), c = join(home, 'etc')
  let app, events, client
  t.after(async () => {
    events?.destroy()
    await client?.close()
    await app?.close()
    assert.ok(home.startsWith(base) && home.length === base.length + 6 && resolve(home) === home)
    rmSync(home, { recursive: true })
  })
  const file = path => fileURLToPath(new URL('../' + path, import.meta.url))
  const init = execFileSync(process.execPath, [file('src/admin.js'), 'init'], { encoding: 'utf8',
    env: { ...process.env, SIMPOST_CONFIG_DIR: c, SIMPOST_DATA_DIR: dir } })
  const password = init.trim().split('：').at(-1)
  const config = JSON.parse(readFileSync(join(c, 'config.json')))
  assert.equal(JSON.stringify(config).includes(password), false)
  config.port = 0
  config.mcpPort = 0
  const reserve = http.createServer()
  reserve.listen(0, '127.0.0.1'); await once(reserve, 'listening')
  config.httpIngestPort = reserve.address().port
  reserve.close(); await once(reserve, 'close')
  app = await start(config, dir)
  assert.equal(statSync(app.socket).mode & 0o777, 0o600)
  await assert.rejects(start(config, dir), /已.*运行/)
  const ca = readFileSync(config.tls.cert)
  let cookie = ''
  async function api(path, method = 'GET', data, headers = {}, plain = false) {
    const req = (plain ? http : https).request({ host: config.host, port: plain ? app.ingest.port : app.address.port,
      method, path, ca, servername: '', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers } })
    req.end(data && JSON.stringify(data))
    const [res] = await once(req, 'response')
    const chunks = []
    for await (const chunk of res) chunks.push(chunk)
    const buf = Buffer.concat(chunks)
    return { status: res.statusCode, headers: res.headers, buf, json: () => JSON.parse(buf) }
  }
  assert.equal((await api('/api/summary')).status, 401)
  assert.equal((await api('/api/demo/summary')).status, 401)
  assert.equal((await api('/api/devices/lan/sims', 'PUT', { sims: [] })).status, 401)
  const keyPath = '/api/devices/lan/webhook-key'
  assert.equal((await api(keyPath, 'POST', {})).status, 401)
  assert.equal((await api('/api/rules', 'PUT', { rules: [] })).status, 401)
  assert.equal((await api('/api/login', 'POST', { password }, { Origin: 'https://bad.invalid' })).status, 403)
  assert.equal((await api('/api/login', 'POST', { password }, { Host: 'bad.invalid' })).status, 403)
  assert.equal((await api('/api/login', 'POST', { password: 'wrong' })).status, 401)
  const login = await api('/api/login', 'POST', { password })
  assert.equal(login.status, 200)
  assert.match(login.headers['set-cookie'][0], /HttpOnly; Secure; SameSite=Strict/)
  cookie = login.headers['set-cookie'][0].split(';')[0]
  assert.equal((await api('/api/summary', 'GET', null, {}, true)).status, 404)
  assert.equal((await api('/v1/sms_list')).status, 404)
  assert.equal((await api('/api/settings', 'PUT', { enabled: true })).status, 400)
  const rules = [{ label: '预约编号', pattern: '预约编号：(\\w+)', enabled: true }]
  assert.equal((await api('/api/rules', 'PUT', { rules: [{ ...rules[0], pattern: '(' }] })).status, 400)
  assert.equal((await api('/api/rules', 'PUT', { rules: Array(13).fill(rules[0]) })).status, 400)
  assert.deepEqual((await api('/api/rules', 'PUT', { rules })).json(), { rules })
  const sims = [{ sim: '卡一', phone: '13800000001' }, { sim: '卡二', phone: '13800000002' }]
  const created = await api('/api/devices', 'POST', { id: 'lan', name: '测试模块', mapping: {}, sims })
  const { token } = created.json()
  assert.ok(token)
  const credentials = await api(keyPath, 'POST', {})
  assert.equal(credentials.headers['cache-control'], 'no-store')
  assert.deepEqual(credentials.json(), { token })
  assert.equal((await api(keyPath)).status, 404)
  assert.equal((await api(keyPath, 'POST', {}, {}, true)).status, 404)
  assert.equal((await api(keyPath, 'POST', {}, { Origin: 'https://bad.invalid' })).status, 403)
  assert.equal((await api('/api/demo/devices/lan/webhook-key', 'POST', {})).status, 404)
  assert.equal((await api(keyPath, 'POST', { token: 'incorrect' })).status, 400)
  assert.equal((await api(keyPath, 'POST', {})).json().token, token)
  const before = (await api('/api/summary')).json()
  assert.deepEqual(before.devices[0].sims, sims)
  assert.deepEqual(before.cards.map(c => [c.sim, c.count, c.balance]), [['卡一', 0, null], ['卡二', 0, null]])
  const push = (data, key = token, plain = false) => api('/api/webhook/sms/lan', 'POST', data, { 'X-Device-Key': key }, plain)
  const sms = { sender: '10086', sim_name: '卡一', content: '您当前话费余额为21.38元，剩余流量1GB', external_id: 'm1', received_at: '2025-07-31 23:59:59' }
  assert.equal((await push(sms, 'bad')).status, 401)
  const sub = https.get({ host: config.host, port: app.address.port, ca, path: '/api/events', headers: { Cookie: cookie } })
  ;[events] = await once(sub, 'response')
  assert.equal(events.statusCode, 200)
  const change = new Promise(resolve => events.on('data', chunk => { if (chunk.includes('data: changed')) resolve() }))
  const first = (await push(sms)).json()
  assert.equal(first.duplicate, false)
  await change
  events.destroy()
  assert.equal((await push(sms)).json().duplicate, true)
  assert.equal((await push({ ...sms, sim_name: '卡二' })).json().duplicate, false)
  await push({ sender: '10086', sim: '卡一', content: '剩余流量为500MB', receivedAt: '2025-08-01 00:00:00' }, token, true)
  const otp = { sender: '13800000000', content: '验证码 045908，勿泄露。' }
  const otpId = (await push(otp)).json().id
  assert.equal((await push(otp)).json().duplicate, true)
  await push({ sender: '顺丰', content: '快递到了，取件码 3871' })
  await push({ sender: '测试', content: '=1+2 <script> & \'"' })
  const summary = (await api('/api/summary')).json()
  assert.equal(summary.total, 6)
  assert.deepEqual(summary.rules, rules)
  assert.equal(summary.mcpOriginal, false)
  assert.equal(summary.cards.length, 3)
  assert.ok(!JSON.stringify(summary).includes(token))
  const simRevision = summary.devices[0].simRevision
  const updated = [...sims, { sim: 'sim1', phone: '13800000003' }]
  const attached = await api('/api/devices/lan/sims', 'PUT', { sims: updated, simRevision, enabled: false })
  assert.equal(attached.status, 200)
  assert.equal(attached.json().enabled, true)
  assert.deepEqual(attached.json().sims, updated)
  assert.equal((await api('/api/devices/lan/sims', 'PUT', { sims: [], simRevision })).status, 409)
  assert.equal((await api('/api/summary')).json().cards.length, 3)
  assert.doesNotMatch((await api('/api/export.csv')).buf.toString(), /1380000000[123]/)
  assert.equal((await api('/api/messages?from=2025-07-31&to=2025-07-31')).json().total, 2)
  assert.equal((await api('/api/messages?q=045908')).json().total, 1)
  const card = summary.cards.find(r => r.sim === '卡一')
  assert.equal(card.dataMB, 500); assert.equal(card.balance, 21.38)
  assert.equal(card.balanceAt + 1000, card.dataAt)
  client = new Client({ name: 'simpost-integration', version: '1' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [file('mcp/server.js'), '--socket', app.socket], env: { HOME: home } }))
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args })
    assert.ok(!result.isError, result.content[0].text)
    assert.doesNotMatch(result.content[0].text, /(?<!\d)(045908|1380000000[0-3]|3871)(?!\d)|pickupCode|tokenHash|simRevision/)
    return JSON.parse(result.content[0].text)
  }
  assert.equal((await call('sms_list')).total, 6)
  assert.equal((await call('sms_search', { q: '045908' })).total, 0)
  assert.equal((await call('sms_unread')).total, 6)
  assert.equal((await call('sms_statistics')).unread, 6)
  assert.equal((await call('sms_read', { id: otpId })).category, 'otp')
  assert.equal((await call('sms_devices')).devices[0].count, 6)
  assert.equal((await call('sms_balance', { sim: '卡一' })).items[0].balance, 21.38)
  assert.equal((await call('sms_parcels')).total, 1)
  const preview = (await api('/api/demo/summary')).json()
  assert.equal(preview.demo, true)
  assert.equal(preview.total, 48)
  assert.equal(preview.devices.length, 2)
  assert.equal(preview.cards.length, 4)
  assert.deepEqual(preview.categories, {telecom: 12, parcel: 8, otp: 7, bank: 4, risk: 3, ad: 4, other: 10})
  assert.equal(preview.cards.find(c => c.sim === '联通工作卡').balance, 126.30)
  assert.equal(preview.cards.find(c => c.sim === '电信副卡').dataMB, 380)
  assert.equal(preview.cards.find(c => c.sim === '广电备用卡').balance, 0)
  assert.equal(preview.notify.configured, false)
  assert.equal(preview.mqtt.enabled, false)
  assert.equal((await api('/api/demo/backup')).status, 404)
  assert.equal((await api('/api/demo/settings', 'PUT', {enabled: true})).status, 404)
  assert.equal((await api('/api/demo/devices', 'POST', {id:'no'})).status, 404)
  assert.equal((await api('/api/demo/devices/lan/sims', 'PUT', { sims: [] })).status, 404)
  assert.equal((await api('/api/demo/devices/demo-lte/sims', 'PUT', { sims: [] })).status, 200)
  assert.deepEqual((await api('/api/demo/summary')).json().devices[0].sims, [])
  assert.deepEqual((await api('/api/summary')).json().devices[0].sims, updated)
  assert.equal((await api('/api/demo/messages?offset=30')).json().items.length, 18)
  assert.equal((await api('/api/demo/messages?q=006712')).json().total, 1)
  assert.doesNotMatch((await api('/api/demo/export.csv')).buf.toString(), /045908|13800000000/)
  assert.equal((await api('/api/demo/rules', 'PUT', {rules:[]})).status, 200)
  assert.equal((await api('/api/demo/read-all', 'POST', {filters:{}})).json().changes, preview.unread)
  assert.equal((await api('/api/demo/messages/1', 'DELETE')).status, 200)
  assert.equal((await api('/api/demo/summary')).json().total, 47)
  assert.equal((await call('sms_unread')).total, 6)
  assert.equal((await api('/api/summary')).json().total, 6)
  assert.deepEqual((await api('/api/summary')).json().rules, rules)
  assert.equal((await api('/api/demo/reset', 'POST', {})).status, 200)
  const reset = (await api('/api/demo/summary')).json()
  assert.equal(reset.total, 48)
  assert.equal(reset.unread, preview.unread)
  assert.deepEqual(reset.rules, preview.rules)
  assert.deepEqual(reset.devices[0].sims, preview.devices[0].sims)
  assert.equal((await api('/api/messages/' + first.id, 'PATCH', { starred: true })).status, 200)
  assert.equal((await api('/api/read-all', 'POST', { filters: { category: 'telecom' } })).json().changes, 3)
  assert.equal((await call('sms_unread')).total, 3)
  assert.match((await api('/api/export.csv')).buf.toString(), /"'=1\+2/)
  const sheet = strFromU8(unzipSync((await api('/api/export.xlsx')).buf)['xl/worksheets/sheet1.xml'])
  assert.match(sheet, /&lt;script&gt;/); assert.doesNotMatch(sheet, /<f>/)
  const snapshot = join(home, 'snapshot.sqlite')
  writeFileSync(snapshot, (await api('/api/backup')).buf)
  assert.ok(!readFileSync(snapshot).includes(token))
  assert.ok(!readFileSync(snapshot).includes(readFileSync(join(dir, 'device-keys.secret'))))
  assert.ok(!(await api('/api/receive')).buf.includes(token))
  const copy = new DatabaseSync(snapshot, { readOnly: true })
  assert.equal(copy.prepare('SELECT count(*) n FROM messages').get().n, 6)
  assert.equal(copy.prepare('SELECT count(*) n FROM device_sims').get().n, 3)
  copy.close()
  assert.equal((await api('/api/messages/' + first.id, 'DELETE')).status, 200)
  const rotated = (await api('/api/devices/lan/rotate', 'POST', {})).json().token
  assert.notEqual(rotated, token)
  assert.equal((await api(keyPath, 'POST', { token })).status, 400)
  assert.equal((await api(keyPath, 'POST', {})).json().token, rotated)
  assert.equal((await push(sms)).status, 401)
  assert.equal((await api('/api/devices/lan', 'PATCH', { enabled: false })).status, 200)
  assert.equal((await push(sms, rotated)).status, 401)
  await api('/api/logout', 'POST', {})
  assert.equal((await api('/api/summary')).status, 401)
  await app.close(); app = await start(config, dir)
  assert.equal((await call('sms_statistics')).total, 5)
  // The original-text policy is server-side only and does not require restarting the MCP client.
  await app.close(); app = await start({ ...config, mcpOriginal: true }, dir)
  const original = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args })
    assert.ok(!result.isError)
    assert.doesNotMatch(result.content[0].text, /tokenHash|mapping|externalId|fingerprint|1380000000[123]|simRevision/)
    return JSON.parse(result.content[0].text)
  }
  assert.equal((await original('sms_read', { id: otpId })).content, otp.content)
  assert.equal((await original('sms_search', { q: '045908' })).items[0].sender, otp.sender)
  assert.equal((await original('sms_unread', { category: 'otp' })).items[0].content, otp.content)
  assert.equal((await original('sms_parcels')).items[0].pickupCode, '3871')
  assert.equal((await original('sms_devices')).devices[0].id, 'lan')
  cookie = (await api('/api/login', 'POST', { password })).headers['set-cookie'][0].split(';')[0]
  const reopened = (await api('/api/summary')).json()
  assert.equal((await api(keyPath, 'POST', {})).json().token, rotated)
  assert.ok(!JSON.stringify(reopened).includes(rotated))
  assert.equal(reopened.mcpOriginal, true)
  assert.deepEqual(reopened.devices[0].sims, updated)
  assert.deepEqual(reopened.rules, rules)
  assert.equal((await api('/api/rules', 'PUT', { rules: [] })).status, 200)
  assert.deepEqual((await api('/api/summary')).json().rules, [])
})
