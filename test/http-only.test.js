import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { start } from '../src/server.js'

test('显式纯 HTTP：无证书启动，原生登录、设备鉴权、收件开关和会话隔离', async t => {
  const base = join(realpathSync(tmpdir()), 'sp-http-'), home = mkdtempSync(base)
  const dir = join(home, 'state'), conf = join(home, 'etc'), file = join(conf, 'config.json')
  let app, origin, cookie = ''
  t.after(async () => {
    await app?.close()
    assert.ok(home.startsWith(base) && home.length === base.length + 6 && realpathSync(home) === home)
    rmSync(home, { recursive: true })
  })
  const env = { ...process.env, SIMPOST_CONFIG_DIR: conf, SIMPOST_DATA_DIR: dir, SIMPOST_CERT: '/not-a-cert', SIMPOST_KEY: '/not-a-key' }
  const init = execFileSync(process.execPath, [fileURLToPath(new URL('../src/admin.js', import.meta.url)), 'init', '--http-only'],
    { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] })
  const password = init.trim().split('：').at(-1)
  assert.match(init, /http:\/\/127\.0\.0\.1:8088/)
  assert.deepEqual(readdirSync(conf), ['config.json'])
  const read = () => JSON.parse(readFileSync(file))
  assert.equal(read().httpOnly, true)
  assert.ok(!read().tls)
  const config = new URL('../src/config.js', import.meta.url).href
  const check = () => execFileSync(process.execPath, ['--input-type=module', '-e', `import {readConfig} from '${config}';readConfig()`], {env, stdio: 'pipe'})
  check()
  const initial = read()
  for (const httpOnly of [undefined, false, 'true']) {
    writeFileSync(file, JSON.stringify({...initial, httpOnly}))
    assert.throws(check)
  }
  writeFileSync(file, JSON.stringify({...initial, port: 0, mcpPort: 0}))
  async function restart() {
    await app?.close()
    app = await start(read(), dir, file)
    origin = 'http://127.0.0.1:' + app.address.port
  }
  await restart()
  const req = (path, method = 'GET', value, headers = {}) => fetch(origin + '/api/' + path, {
    method, redirect: 'manual', headers: {Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', ...headers},
    body: typeof value === 'string' ? value : JSON.stringify(value),
  })
  const form = new URLSearchParams({username: 'admin', password, rememberDays: '7'}).toString()
  const headers = {'Content-Type': 'application/x-www-form-urlencoded'}
  assert.equal((await req('summary')).status, 401)
  assert.equal((await req('signin', 'POST', form, {...headers, Origin: 'http://other.invalid'})).status, 403)
  const login = await req('signin', 'POST', form, headers)
  assert.equal(login.status, 303)
  assert.equal(login.headers.get('location'), '/')
  const set = login.headers.get('set-cookie')
  assert.match(set, /^simpost-http=[a-f0-9]+; HttpOnly; SameSite=Strict; Path=\/api\/; Max-Age=604800$/)
  cookie = set.split(';')[0]
  assert.equal((await req('summary', 'GET', undefined, {Cookie: cookie.replace('simpost-http', '__Secure-simpost')})).status, 401)
  const settings = async () => (await req('receive')).json()
  const current = await settings()
  assert.equal(current.httpOnly, true); assert.equal(current.httpsEnabled, false)
  assert.equal(current.httpEnabled, true); assert.equal(current.httpPort, app.address.port)
  const device = await (await req('devices', 'POST', {id: 'device', name: '测试设备'})).json()
  const push = key => req('webhook/sms/device', 'POST', {sender:'10086', content:'测试短信'}, {'X-Device-Key':key, Cookie:''})
  assert.equal((await push('incorrect')).status, 401)
  assert.equal((await push(device.token)).status, 200)
  assert.equal((await (await req('summary')).json()).total, 1)
  for (const patch of [{httpsEnabled:true}, {httpPort: 7}, {confirmPlain:false}]) {
    assert.equal((await req('receive', 'PUT', {...current, confirmPlain:true, ...patch})).status, 400)
  }
  assert.equal((await req('receive', 'PUT', {...current, httpEnabled:false})).status, 200)
  assert.equal((await push(device.token)).status, 404)
  await restart()
  const off = await settings()
  assert.equal(off.httpEnabled, false)
  assert.equal((await req('receive', 'PUT', {...off, httpEnabled:true, confirmPlain:true})).status, 200)
  await restart()
  assert.equal((await push(device.token)).status, 200)
  // Preserve a dedicated plaintext Webhook across changes and restarts. It must not serve admin APIs.
  const reserved = createServer().listen(0, '127.0.0.1')
  await once(reserved, 'listening')
  const httpPort = reserved.address().port, endpoint = 'http://127.0.0.1:' + httpPort
  await new Promise(resolve => reserved.close(resolve))
  const save = async patch => {
    const response = await req('receive', 'PUT', {...await settings(), confirmPlain: true, ...patch})
    assert.equal(response.status, 200)
  }
  await save({httpPort})
  assert.equal(read().httpIngestPort, httpPort)
  await save({httpEnabled: false})
  await restart()
  assert.equal((await settings()).httpPort, httpPort)
  await save({httpEnabled: true})
  await restart()
  assert.equal((await settings()).httpPort, httpPort)
  assert.equal((await push(device.token)).status, 404)
  for (const path of ['/', '/api/summary', '/app.js', '/lite', '/api/lite', '/lite-copy.js']) {
    assert.equal((await fetch(endpoint + path, {headers: {Cookie: cookie}})).status, 404)
  }
  assert.equal((await fetch(endpoint + '/api/webhook/sms/device', {method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Device-Key': device.token},
    body: JSON.stringify({sender: '10086', content: '独立端口测试'})})).status, 200)
  await save({httpPort: app.address.port})
  assert.equal(read().httpIngestPort, 0)
  assert.equal((await push(device.token)).status, 200)
  assert.equal((await req('logout', 'POST', {})).status, 200)
  assert.equal((await req('summary')).status, 401)
})
