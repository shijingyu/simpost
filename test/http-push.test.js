import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newLogin } from '../src/config.js'
import { start } from '../src/server.js'

const enable = { enabled: true, confirmContent: true, confirmPlain: true }
const sims = Array.from({ length: 6 }, (_, i) => ({ sim: 'sim' + (i + 1), phone: '1380000000' + (i + 1) }))

async function fixture(t) {
  const base = join(realpathSync(tmpdir()), 'sp-push-'), home = mkdtempSync(base)
  const dir = join(home, 'data'), file = join(home, 'config.json')
  const { password, auth } = newLogin()
  writeFileSync(file, JSON.stringify({ host: '127.0.0.1', prefix: 24, port: 0, httpOnly: true, httpIngestPort: 0,
    timezone: 'Asia/Shanghai', auth }), { mode: 0o600 })
  let app, origin, cookie, status = 204
  const hits = []
  const relay = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    hits.push({ method: req.method, url: req.url, headers: req.headers, payload: JSON.parse(Buffer.concat(chunks)) })
    if (status === 302) res.setHeader('Location', '/do-not-follow')
    res.writeHead(status).end('private-response')
  })
  t.after(async () => {
    await app?.close()
    await new Promise(resolve => relay.close(resolve))
    assert.ok(home.startsWith(base) && home.length === base.length + 6 && realpathSync(home) === home)
    rmSync(home, { recursive: true })
  })
  relay.listen(0, '127.0.0.1'); await once(relay, 'listening')
  const url = `http://127.0.0.1:${relay.address().port}/private-path?key=private-query`
  const target = { url, headerName: 'x-relay-key', headerValue: randomUUID() }
  const read = () => JSON.parse(readFileSync(file))
  const request = (path, method = 'GET', data, headers) => fetch(`${origin}/api/${path}`, { method,
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data) })
  async function api(path, method, data, expected = 200, headers) {
    const res = await request(path, method, data, headers)
    assert.equal(res.status, expected, `${method || 'GET'} ${path}`)
    const text = await res.text()
    assert.doesNotMatch(text, /private-response|private-path|private-query/)
    assert.ok(!text.includes(target.headerValue))
    return JSON.parse(text)
  }
  async function restart() {
    await app?.close()
    app = await start(read(), dir, file)
    origin = 'http://127.0.0.1:' + app.address.port
    cookie = ''
    await api('push', 'GET', undefined, 401)
    const login = await request('login', 'POST', { password })
    assert.equal(login.status, 200)
    cookie = login.headers.get('set-cookie').split(';')[0]
    await login.json()
  }
  await restart()
  const { token } = await api('devices', 'POST', { id: 'modem', name: '测试设备', sims })
  const ingest = sms => api('webhook/sms/modem', 'POST', sms, 200, { Cookie: '', 'X-Device-Key': token })
  const save = ({ revision }, changes, expected) => api('push', 'PUT', { revision, ...changes }, expected)
  const probe = ({ revision }) => api('push/test', 'POST', { revision, confirmPlain: true })
  return { api, request, save, probe, ingest, restart, read, file, target, hits, respond: code => { status = code } }
}

test('Webhook 推送：默认关闭，仅正式管理员可配置，校验地址、请求头、原文与明文确认', async t => {
  const { api, save, target, hits, read } = await fixture(t)
  const initial = await api('push')
  assert.equal(initial.enabled, false); assert.equal(initial.configured, false)
  const data = { ...enable, ...target, revision: initial.revision }
  for (const [path, method] of [['push', 'PUT'], ['push', 'POST'], ['push', 'DELETE'], ['push/test', 'POST'], ['push', 'GET']]) {
    const body = method === 'GET' ? undefined : data
    await api(path, method, body, 401, { Cookie: '' })
    await api(path, method, body, 403, { Origin: 'https://other.invalid' })
    await api('demo/' + path, method, body, 404)
  }
  for (const patch of [{ confirmContent: false }, { confirmPlain: false }, { url: '' }, { enabled: 1 },
    { url: 'http://203.0.113.1/sms' }, { url: 'http://169.254.169.254/' }, { url: 'file:///tmp/sms' },
    { url: 'https://user:pass@example.invalid/sms' }, { url: target.url + '#fragment' },
    { headerName: 'Host' }, { headerName: 'content-length' }, { headerName: 'Transfer-Encoding' },
    { headerName: 'Content-Type' }, { headerName: 'bad:name' }, { headerValue: 'key\r\nX-Other: value' }]) {
    await save(initial, { ...data, ...patch }, 400)
  }
  assert.equal(read().httpPush, undefined)
  const saved = await save(initial, { enabled: false, url: 'https://example.workers.dev/sms' })
  assert.equal(saved.origin, 'https://example.workers.dev')
  assert.deepEqual(hits, [])
})

test('Webhook 推送：测试只发模拟短信，显示状态码且拒绝重定向；不返回密钥、URL 路径和响应正文', async t => {
  const { api, request, save, probe, hits, respond, target, file } = await fixture(t)
  const initial = await api('push')
  const saved = await save(initial, { ...target, enabled: false })
  assert.equal(saved.origin, new URL(target.url).origin)
  assert.equal(saved.headerSet, true); assert.equal(saved.headerName, target.headerName)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  await save(initial, { ...enable }, 409)
  await api('push/test', 'POST', { revision: initial.revision, confirmPlain: true }, 409)
  await api('push/test', 'POST', { revision: saved.revision }, 400)
  assert.deepEqual(hits, [])
  for (const code of [201, 302, 503]) {
    respond(code)
    const result = await probe(saved)
    assert.equal(result.statusCode, code); assert.equal(result.ok, code === 201)
    assert.equal(result.error === null, result.ok)
  }
  assert.equal(hits.length, 3); assert.equal(new Set(hits.map(h => h.payload.id)).size, 3)
  for (const { payload, headers, url } of hits) {
    assert.equal(url, '/private-path?key=private-query')
    assert.equal(headers['x-relay-key'], target.headerValue)
    assert.equal(payload.device, 'simpost-test'); assert.equal(payload.event, 'sms.received')
  }
  const summary = await api('summary')
  assert.equal(summary.total, 0); assert.deepEqual(summary.httpPush, saved.status)
  assert.equal(saved.status.channels.length, 1); assert.equal(saved.status.sent + saved.status.failed + saved.status.pending, 0)
  const backup = await request('backup')
  assert.equal(backup.status, 200)
  const bytes = Buffer.from(await backup.arrayBuffer())
  for (const secret of [target.headerValue, 'private-path', 'private-query']) assert.ok(!bytes.includes(secret))
  const moved = await save(saved, { url: target.url + '&changed=1', enabled: false })
  assert.equal(moved.headerSet, false)
  respond(204); await probe(moved)
  assert.equal(hits.at(-1).headers['x-relay-key'], undefined)
  const cleared = await save(moved, { enabled: false, url: '' })
  assert.equal(cleared.configured, false); assert.equal(cleared.headerSet, false)
})

test('Webhook 推送：重启保留配置，六张卡分别去重，仅投递新短信且完整保留原文、时区和本机号码', async t => {
  const { api, save, hits, target, restart, ingest, read } = await fixture(t)
  const initial = await api('push')
  const sms = { from: '10690001', content: '  【测试银行】验证码 001234\r\n' + '汉字 😄 "\\ & %\n'.repeat(600) + '  ',
    received_at: '2024-02-01T00:05:00+08:00', externalId: 'same-id' }
  await ingest({ ...sms, externalId: 'disabled' })
  const saved = await save(initial, { ...target, enabled: false })
  await ingest({ ...sms, externalId: 'saved-but-off' })
  await save(saved, enable)
  await api('settings', 'PUT', { enabled: false, lowBalance: 18 })
  await api('receive', 'PUT', { ...await api('receive'), allowGet: false, confirmPlain: true })
  await restart()
  const active = await api('push')
  assert.ok(active.enabled && active.headerSet); assert.equal(read().reception.allowGet, false)
  assert.equal((await api('summary')).settings.lowBalance, 18)
  assert.equal((await ingest({ ...sms, externalId: 'disabled' })).duplicate, true)
  await api('receive/preview', 'POST', { deviceId: 'modem', format: 'json', payload: JSON.stringify(sms) })
  assert.deepEqual(hits, [])
  for (const sim_slot of [1, 'SIM 2', 'slot3', 'SIM4', '卡槽5', 'sim6']) {
    const item = { ...sms, sim_slot }
    assert.equal((await ingest(item)).duplicate, false)
    assert.equal((await ingest(item)).duplicate, true)
  }
  await ingest({ ...sms, sim: '备用卡' })
  await t.waitFor(async () => assert.equal((await api('push')).status.sent, 7), { timeout: 5000 })
  assert.equal(hits.length, 7); assert.equal(new Set(hits.map(h => h.payload.id)).size, 7)
  for (const [index, { phone }] of sims.entries()) {
    const { method, headers, payload } = hits.find(h => h.payload.sim_slot === index + 1)
    assert.equal(method, 'POST'); assert.match(headers['content-type'], /^application\/json\b/)
    assert.equal(headers['x-relay-key'], target.headerValue)
    assert.equal(typeof payload.id, 'string'); assert.ok(payload.id)
    assert.deepEqual(payload, { event: 'sms.received', id: payload.id, device: 'modem', sim_slot: index + 1,
      from: sms.from, to: phone, content: sms.content, received_at: sms.received_at })
  }
  assert.equal(hits.find(h => h.payload.sim_slot === '备用卡').payload.to, '')
  const status = (await api('summary')).httpPush
  assert.equal(status.lastCode, 204); assert.equal(status.pending, 0); assert.equal(status.failed, 0)
  await save(active, { enabled: false, headerValue: '' })
  await ingest({ ...sms, externalId: 'stopped' })
  await restart()
  assert.equal((await api('push')).headerSet, false); assert.equal(hits.length, 7)
})

test('Webhook 推送：多个通道独立持久化，达到上限后仍可编辑和删除', async t => {
  const { api, target, read, restart, hits } = await fixture(t)
  let state = await api('push')
  const add = i => ({ revision: state.revision, enabled: false, name: `通道 ${i}`, url: `${target.url}&n=${i}` })
  for (const name of ['', '  ', 'x'.repeat(41), 'A\nB']) await api('push', 'POST', { ...add(0), name }, 400)
  for (let i = 0; i < 16; i++) state = await api('push', 'POST', add(i))
  await api('push', 'POST', add(16), 400)
  const { id } = state.channels[3]
  state = await api('push', 'PUT', { revision: state.revision, id, name: '备用', enabled: false })
  assert.equal(read().httpPush.channels.length, 16)
  await restart()
  assert.deepEqual(await api('push'), state)
  await api('push', 'DELETE', { revision: state.revision, id: 'unknown' }, 404)
  state = await api('push', 'DELETE', { revision: state.revision, id })
  assert.equal(state.channels.length, 15)
  assert.ok(!read().httpPush.channels.some(c => c.id === id)); assert.equal(hits.length, 0)
})

test('平台管理：固定 HTTPS 目标，隔离凭据，拒绝旧客户端误操作，配置和备份不回显', async t => {
  const { api, read, restart, request, file } = await fixture(t)
  const token = randomUUID(), secret = randomUUID(), hook = randomUUID()
  const url = `https://open.feishu.cn/open-apis/bot/v2/hook/${hook}`
  const plus = { name: '个人', enabled: false, type: 'pushplus', token }
  const bot = { name: '通知群', enabled: false, type: 'feishu', url, secret }
  const key = randomUUID(), wecom = { name: '企业群', enabled: false, type: 'wecom', url: `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${key}` }
  let state = await api('push')
  const add = (data, status) => api('push', 'POST', { ...data, revision: state.revision }, status)
  for (const invalid of [{ ...plus, type: 'unknown' }, { ...plus, url }, { ...plus, headerValue: token },
    { ...plus, topic: 'a\nb' }, { ...bot, token }, { ...bot, secret: 'a\rb' }, { ...bot, keyword: 123 },
    ...[url.replace('https:', 'http:'), url.replace('.cn/', '.cn.example.org/'), url + '?key=x', url + '/../x',
      url.replace('open.feishu.cn', 'open.feishu.cn@localhost')].map(bad => ({ ...bot, url: bad }))]) await add(invalid, 400)
  assert.equal(read().httpPush, undefined)
  for (const bad of ['', url, wecom.url.replace('https:', 'http:'), wecom.url.replace('.com/', '.com.attacker.invalid/'),
    wecom.url.replace('.com/', '.com@localhost/'), wecom.url.replace('/send?', '/other?'), wecom.url.replace(key, ''),
    wecom.url + '&key=x', wecom.url + '#fragment', wecom.url + '%0a']) await add({ ...wecom, url: bad }, 400)
  for (const extra of [{ token }, { headerName: 'x-key' }, { secret }, { keyword: 'x' }, { enabled: true }]) await add({ ...wecom, ...extra }, 400)
  state = await add(plus)
  await api('push', 'PUT', { revision: state.revision, url: '', enabled: false }, 409)
  state = await add(bot)
  state = await add(wecom)
  assert.equal(state.channels[2].origin, 'https://qyapi.weixin.qq.com')
  await add({ ...wecom, name: '重复群' }, 409)
  await api('push', 'PUT', { ...wecom, revision: state.revision, id: state.channels[1].id }, 400)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  await restart(); assert.deepEqual(await api('push'), state)
  const bytes = Buffer.from(await (await request('backup')).arrayBuffer())
  for (const credential of [token, secret, hook, key]) {
    assert.ok(!JSON.stringify(state).includes(credential)); assert.ok(!bytes.includes(credential))
  }
  const id = state.channels[1].id
  const cleared = await api('push', 'PUT', { revision: state.revision, id, enabled: false, secret: '' })
  assert.equal(cleared.channels[1].secretSet, false); assert.equal(read().httpPush.channels[0].token, token)
})
