import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import https from 'node:https'
import { start } from '../src/server.js'

async function fixture(t) {
  const base = join(realpathSync(tmpdir()), 'sp-auth-'), home = mkdtempSync(base)
  const dir = join(home, 'data'), conf = join(home, 'conf'), file = join(conf, 'config.json')
  let app
  t.after(async () => {
    await app?.close()
    assert.ok(home.startsWith(base) && home.length === base.length + 6 && realpathSync(home) === home)
    rmSync(home, { recursive: true })
  })
  const init = execFileSync(process.execPath, [fileURLToPath(new URL('../src/admin.js', import.meta.url)), 'init'], {
    encoding: 'utf8', env: { ...process.env, SIMPOST_CONFIG_DIR: conf, SIMPOST_DATA_DIR: dir, SIMPOST_CERT: '', SIMPOST_KEY: '' },
  })
  const password = init.trim().split('：').at(-1)
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, JSON.stringify({ ...read(), port: 0, mcpPort: 0 }))
  const ca = readFileSync(read().tls.cert)
  async function restart() {
    await app?.close()
    app = await start(read(), dir, file)
  }
  await restart()
  async function request(path, data, cookie, options = {}) {
    const port = app.address.port, form = path === 'signin'
    const headers = { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' }
    if (cookie) headers.Cookie = cookie
    if (form && options.origin !== null) headers.Origin = options.origin ?? `https://127.0.0.1:${port}`
    const method = options.method ?? (data ? 'POST' : 'GET')
    const req = https.request({ host: '127.0.0.1', port, method, path: '/api/' + path, ca, headers, agent: false })
    req.end(data && (form ? new URLSearchParams(data).toString() : JSON.stringify(data)))
    const [res] = await once(req, 'response')
    const chunks = []
    for await (const chunk of res) chunks.push(chunk)
    const text = Buffer.concat(chunks).toString(), set = res.headers['set-cookie']?.[0] || ''
    return { status: res.statusCode, text, location: res.headers.location, cookie: set.split(';')[0],
      age: Number(/Max-Age=(\d+)/i.exec(set)?.[1]), secure: /HttpOnly/i.test(set) && /Secure;/i.test(set) && /SameSite=Strict/i.test(set) }
  }
  const access = async cookie => (await request('receive', null, cookie)).status
  return { request, password, access, restart, file, read, sessionFile: join(dir, 'sessions.json') }
}

test('仅允许管理员与指定期限；旧版登录默认 12 小时且重启失效', async t => {
  const { request, password, access, restart } = await fixture(t)
  assert.equal((await request('login', { username: 'guest', password })).status, 401)
  for (const rememberDays of [-1, 1, 31]) assert.equal((await request('login', { password, rememberDays })).status, 400)
  const login = await request('login', { password })
  assert.equal(login.status, 200)
  assert.ok(login.secure)
  assert.equal(login.age, 12 * 3600)
  assert.equal(await access(login.cookie), 200)
  await restart()
  assert.equal(await access(login.cookie), 401)
})

test('7 天和 30 天可跨重启使用，注销仅撤销当前会话且不会复活', async t => {
  const { request, password, access, restart, sessionFile } = await fixture(t)
  const sessions = []
  for (const rememberDays of [7, 30]) {
    const login = await request('login', { username: 'admin', password, rememberDays })
    assert.equal(login.status, 200)
    assert.ok(login.secure)
    assert.equal(login.age, rememberDays * 86400)
    sessions.push(login.cookie)
  }
  const saved = readFileSync(sessionFile, 'utf8')
  assert.equal(statSync(sessionFile).mode & 0o777, 0o600)
  assert.ok(!saved.includes(password) && sessions.every(c => !saved.includes(c.split('=')[1])))
  await restart()
  for (const cookie of sessions) assert.equal(await access(cookie), 200)
  const logout = await request('logout', {}, sessions[0])
  assert.equal(logout.status, 200)
  assert.equal(logout.age, 0)
  assert.equal(await access(sessions[0]), 401)
  await restart()
  assert.equal(await access(sessions[0]), 401)
  assert.equal(await access(sessions[1]), 200)
})

test('到期或本地重置密码更换凭据后，持久会话重启时不会恢复', async t => {
  const { request, password, access, restart, file, read, sessionFile } = await fixture(t)
  const remembered = async () => (await request('login', { password, rememberDays: 30 })).cookie
  const expired = await remembered()
  const saved = JSON.parse(readFileSync(sessionFile, 'utf8'))
  saved.entries[0][1] = Date.now() - 1
  writeFileSync(sessionFile, JSON.stringify(saved))
  await restart()
  assert.equal(await access(expired), 401)
  const before = await remembered()
  const { newLogin } = await import('../src/config.js')
  writeFileSync(file, JSON.stringify({ ...read(), auth: newLogin().auth }))
  await restart()
  assert.equal(await access(before), 401)
})

test('原生表单限定同源；只跳转到本站正式或演示首页，失败不回显口令', async t => {
  const { request, password, access } = await fixture(t)
  const form = { username: 'admin', password, rememberDays: '7', next: 'https://other.invalid/' }
  for (const origin of [null, 'https://other.invalid']) {
    assert.equal((await request('signin', form, null, { origin })).status, 403)
  }
  const invalid = password + 'invalid'
  const failure = await request('signin', { ...form, password: invalid })
  assert.ok(!failure.cookie && !failure.text.includes(invalid) && !failure.location?.includes(invalid))
  assert.ok(!failure.location || /^\/(?![\/\\])/.test(failure.location))
  for (const demo of ['0', '1']) {
    const login = await request('signin', { ...form, demo })
    assert.equal(login.status, 303)
    assert.ok(login.location === (demo === '1' ? '/?demo=1' : '/'))
    assert.equal(login.age, 7 * 86400)
    assert.equal(await access(login.cookie), 200)
  }
  const lite = await request('signin', { ...form, lite: '1' })
  assert.equal(lite.location, '/api/lite')
  assert.ok(lite.secure)
  assert.match((await request('lite', null, lite.cookie)).text, /添加设备/)
})

test('改密须登录并验证原密码；拒绝演示、重复或越界密码及覆盖外部变更', async t => {
  const { request, password, file, read } = await fixture(t)
  const change = { currentPassword: password, newPassword: 'synthetic-new-password' }
  assert.equal((await request('password', change)).status, 401)
  const { cookie } = await request('login', { password })
  assert.equal((await request('demo/password', change, cookie)).status, 404)
  assert.equal((await request('password', { ...change, currentPassword: 'incorrect' }, cookie)).status, 403)
  for (const newPassword of [password, 'x'.repeat(11), 'x'.repeat(257)]) {
    assert.equal((await request('password', { ...change, newPassword }, cookie)).status, 400)
  }
  const external = JSON.stringify({ ...read(), changedByAdmin: true })
  writeFileSync(file, external)
  assert.equal((await request('password', change, cookie)).status, 409)
  assert.ok(readFileSync(file, 'utf8') === external)
})

test('改密保留接收设置、撤销所有会话；再次保存设置和重启后仅新密码有效', async t => {
  const { request, password, access, restart, file, read } = await fixture(t)
  const cookies = []
  for (const rememberDays of [0, 7, 30]) cookies.push((await request('login', { password, rememberDays })).cookie)
  async function save(cookie, allowGet) {
    const current = JSON.parse((await request('receive', null, cookie)).text)
    assert.equal((await request('receive', { ...current, allowGet }, cookie, { method: 'PUT' })).status, 200)
  }
  await save(cookies[0], false)
  const newPassword = 'synthetic-new-password'
  const result = await request('password', { currentPassword: password, newPassword }, cookies[1])
  assert.equal(result.status, 200)
  assert.ok(!result.text.includes(newPassword) && !readFileSync(file, 'utf8').includes(newPassword))
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(read().reception.allowGet, false)
  for (const cookie of cookies) assert.equal(await access(cookie), 401)
  assert.equal((await request('login', { password })).status, 401)
  await save((await request('login', { password: newPassword })).cookie, true)
  await restart()
  for (const cookie of cookies) assert.equal(await access(cookie), 401)
  assert.equal((await request('login', { password })).status, 401)
  assert.equal((await request('login', { password: newPassword })).status, 200)
  assert.equal(read().reception.allowGet, true)
})
