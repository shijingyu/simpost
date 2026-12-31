import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { newLogin } from '../src/config.js'
import { openClients } from '../src/mcp-clients.js'
import { readClient } from '../src/mcp-http.js'
import { start } from '../src/server.js'

function temp(t) {
  const base = join(realpathSync(tmpdir()), 'sp-pair-'), dir = mkdtempSync(base)
  t.after(() => {
    assert.ok(dir.startsWith(base) && dir.length === base.length + 6 && realpathSync(dir) === dir)
    rmSync(dir, { recursive: true })
  })
  return dir
}

test('配对：6 分钟有效，错误五次、超时、重启、取消或管理员退出均失效', t => {
  const dir = temp(t), ip = '127.0.0.1'
  let clock = 100000, loggedIn = true
  const options = { dir, url: 'https://127.0.0.1:8090/mcp', fingerprint: 'ab'.repeat(32),
    profile: read => read ? 'fake-read' : 'fake-full', active: () => loggedIn, now: () => clock }
  const c = openClients(options)
  const issue = () => c.admin('pair', { name: '笔记本', scope: 'full', autoGrant: true }, 'session')
  const pair = issue()
  assert.ok(pair.prompt.includes('--fingerprint ' + options.fingerprint))
  assert.ok(pair.prompt.includes(createHash('sha256').update(readFileSync(new URL('../deploy/pair-mcp.js', import.meta.url))).digest('hex')))
  assert.match(pair.prompt, /6 分钟/)
  assert.doesNotMatch(pair.prompt, /http-only|核对码|等待批准/)
  assert.equal(pair.pair.expiresAt - clock, 360000)
  assert.throws(issue, { status: 409 })
  const wrong = pair.code === '00000000' ? '00000001' : '00000000'
  for (let i = 0; i < 5; i++) assert.throws(() => c.redeem({ code: wrong }, ip), { status: 403 })
  assert.throws(() => c.redeem(pair, ip), { status: 403 })
  const expired = issue(); clock += 360000
  assert.throws(() => c.redeem(expired, ip), { status: 403 })
  const b = issue(); loggedIn = false
  assert.throws(() => c.redeem(b, ip), { status: 403 }); loggedIn = true
  const cancel = issue(); c.admin('cancel', { id: cancel.pair.id })
  assert.throws(() => c.redeem(cancel, ip), { status: 403 })
  const pending = issue()
  assert.throws(() => openClients(options).redeem(pending, ip), { status: 403 })
  assert.equal(c.admin('list').clients.length, 2)
  clock += 359999
  const grant = c.redeem(pending, ip)
  assert.equal(grant.scope, 'full'); assert.equal(c.admin('list').pair, null)
  assert.throws(() => c.redeem(pending, ip), { status: 403 })
  clock += 360000
  assert.equal(c.authorize(`Bearer ${grant.token}`).id, pending.pair.id)
  chmodSync(join(dir, 'mcp-http-clients.json'), 0o644)
  assert.throws(() => openClients(options), /权限/)
})

test('配对：独立授权只存摘要，按客户端撤销，端点改变不继承权限', t => {
  const dir = temp(t), ip = '127.0.0.1'
  const options = { dir, url: 'http://127.0.0.1:8090/mcp', fingerprint: '',
    profile: read => read ? 'fake-read' : 'fake-full', active: () => true }
  const c = openClients(options)
  const a = c.admin('pair', { name: 'Windows', scope: 'read', confirmPlain: true, autoGrant: true }, 'session')
  const { token } = c.redeem(a, ip), auth = `Bearer ${token}`
  const path = join(dir, 'mcp-http-clients.json')
  assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.ok(!readFileSync(path, 'utf8').includes(token))
  const row = c.authorize(auth)
  assert.equal(row.scope, 'read')
  const other = openClients(options)
  assert.equal(other.authorize(auth).id, row.id)
  c.admin('revoke', { id: row.id })
  assert.throws(() => c.seen(row, ip), { status: 401 })
  assert.equal(openClients(options).authorize(auth), undefined)
  assert.equal(c.authorize('fake-full').scope, 'full')
  const b = c.admin('pair', { name: 'Mac', scope: 'full', confirmPlain: true, autoGrant: true }, 'session')
  const full = `Bearer ${c.redeem(b, ip).token}`
  assert.equal(openClients({ ...options, url: 'http://127.0.0.1:8091/mcp' }).authorize(full), undefined)
  assert.equal(openClients(options).authorize(full), undefined)
})

async function fixture(t) {
  const dir = temp(t), { auth, password } = newLogin(), host = '127.0.0.1'
  const socket = createServer().listen(0, host)
  await once(socket, 'listening')
  const config = { host, prefix: 24, port: 0, timezone: 'Asia/Shanghai', httpOnly: true, httpIngestPort: 0,
    auth, mcpPort: socket.address().port }
  await new Promise(done => socket.close(done))
  let app, cookie, admin, url
  const req = async (path, body, status = 200, headers = {}) => {
    const manage = path.startsWith('/api/')
    const r = await fetch(new URL(path, manage ? admin : url), { method: body ? 'POST' : 'GET',
      headers: { ...(manage && cookie ? { cookie } : {}), 'Content-Type': 'application/json', Connection: 'close', ...headers },
      body: JSON.stringify(body) })
    assert.equal(r.status, status, path)
    assert.equal(r.headers.get('cache-control'), 'no-store')
    if (path === '/api/login') cookie = r.headers.get('set-cookie').split(';')[0]
    return r.json()
  }
  const restart = async () => {
    await app?.close(); app = await start(config, dir); url = app.mcpUrl; admin = `http://${host}:${app.address.port}`
    await req('/api/login', { password })
  }
  // Close the hub before the temporary directory is removed.
  await restart()
  return { dir, url, password, req, restart, close: () => app.close(), config }
}

test('HTTP：同一码并发兑换仅成功一次，旧脚本不消耗配对码，不能提升权限', async t => {
  const { url, password, req, close } = await fixture(t)
  try {
    const fields = { name: 'WorkBuddy', scope: 'read', password, confirmPlain: true }
    await req('/api/mcp/pair', fields, 409) // stale UI expecting a separate approval
    const { code, pair } = await req('/api/mcp/pair', { ...fields, autoGrant: true })
    await req('/pair/claim', { code }, 404)
    await req('/pair/poll', {}, 404)
    await req('/api/mcp/approve', { id: pair.id }, 404)
    const send = () => fetch(new URL('/pair/redeem', url), { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, scope: 'full', name: 'fake' }) })
    const responses = await Promise.all([send(), send()])
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 403])
    for (const r of responses) {
      const body = await r.json()
      if (r.ok) { assert.equal(body.scope, 'read'); assert.match(body.token, /^sp_client_[\w-]{43}$/) }
      else assert.equal(body.token, undefined)
    }
    const info = await req('/api/mcp')
    assert.equal(info.pair, null); assert.equal(info.clients.length, 3)
    assert.equal(info.clients[0].name, fields.name); assert.equal(info.clients[0].id, pair.id)
    await req('/api/mcp/cancel', { id: pair.id }, 409)
  } finally { await close() }
})

test('HTTP：管理员隔离、单次领取、拒绝串用、权限列表、最近访问与独立撤销', async t => {
  const { dir, url, password, req, restart, close, config } = await fixture(t)
  try {
    const info = () => req('/api/mcp')
    const tools = async (token, status = 200) => (await req('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, status,
      { Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` })).result?.tools
    const fields = { name: 'WorkBuddy', scope: 'read', password, confirmPlain: true, autoGrant: true }
    await req('/api/mcp', undefined, 401, { cookie: '' })
    await req('/api/demo/mcp', undefined, 404)
    await req('/api/demo/mcp/pair', fields, 404)
    await req('/api/mcp/pair', fields, 401, { cookie: '' })
    await req('/api/mcp/pair', { ...fields, password: 'wrong' }, 403)
    await req('/api/mcp/pair', { ...fields, confirmPlain: false }, 400)
    await req('/api/mcp/pair', { ...fields, scope: 'admin' }, 400)
    await req('/api/mcp/pair', { ...fields, name: 'bad\nname' }, 400)
    await req('/pair/redeem', {}, 403, { Origin: 'http://other.invalid' })
    await req('/pair/redeem', undefined, 405)
    await req('/pair/redeem?code=fake', {}, 404)
    const initial = await info()
    assert.equal(initial.url, url); assert.equal(initial.sendEnabled, false)
    assert.equal(initial.clients.filter(c => c.legacy).length, 2)
    async function pair(name, scope) {
      const { code, pair, prompt } = await req('/api/mcp/pair', { ...fields, name, scope })
      assert.match(code, /^\d{8}$/); assert.ok(prompt.includes(code) && prompt.includes(url) && prompt.includes('--workbuddy'))
      assert.doesNotMatch(prompt, /Bearer sp_|sp_client_/); assert.ok(!prompt.includes(password))
      assert.equal((await info()).pair.code, undefined)
      await tools(code, 401)
      const result = await req('/pair/redeem', { code })
      assert.equal(result.scope, scope); assert.match(result.token, /^sp_client_[\w-]{43}$/)
      assert.deepEqual(Object.keys(result).sort(), ['scope', 'token'])
      await req('/pair/redeem', { code }, 403)
      const state = await info()
      assert.equal(state.pair, null); assert.equal(state.clients.find(c => c.id === pair.id).ip, '127.0.0.1')
      assert.ok(!JSON.stringify(state).includes(result.token))
      return { token: result.token, id: pair.id }
    }
    const a = await pair('WorkBuddy', 'read'), b = await pair('Desktop', 'full')
    const read = await tools(a.token), full = await tools(b.token)
    assert.equal(read.length, 8); assert.ok(read.every(t => t.name !== 'sms_send'))
    assert.equal(full.length, 9); assert.ok(full.some(t => t.name === 'sms_send'))
    const state = await info()
    assert.equal(state.pair, null); assert.ok(state.clients.find(c => c.id === a.id).lastSeen > 0)
    assert.doesNotMatch(JSON.stringify(state), /hash|sp_client_|sp_rw_|sp_ro_|ticket|codeHash/)
    await restart(); assert.ok((await info()).clients.find(c => c.id === a.id).lastSeen > 0)
    const legacy = initial.clients.find(c => c.scope === 'full'), before = readClient(dir).headers.Authorization.slice(7)
    await req('/api/mcp/revoke', { id: legacy.id }, 409)
    await req('/api/mcp/rotate', { id: legacy.id, password: 'wrong' }, 403)
    assert.equal((await tools(before)).length, 9)
    await req('/api/mcp/rotate', { id: legacy.id, password })
    await tools(before, 401); assert.equal((await tools(readClient(dir).headers.Authorization.slice(7))).length, 9)
    await req('/api/mcp/revoke', { id: a.id }); await tools(a.token, 401)
    await restart(); await tools(a.token, 401); await tools(before, 401)
    assert.equal((await tools(b.token)).length, 9)
    assert.ok(!existsSync(join(dir, 'sender.sqlite')))
    config.mcpPort = 0; await restart(); assert.deepEqual(await info(), { enabled: false })
    await req('/api/mcp/pair', fields, 409)
  } finally { await close() }
})
