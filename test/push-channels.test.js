import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/store.js'

const enable = { enabled: true, confirmContent: true, confirmPlain: true }

// Independent paths on the same host must not share a secret or delivery state.
async function fixture(t) {
  const base = join(realpathSync(tmpdir()), 'sp-channels-'), dir = mkdtempSync(base)
  const hits = [], responses = new Map(), config = { timezone: 'Asia/Shanghai' }
  let store
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const part of req) chunks.push(part)
    hits.push({ url: req.url, key: req.headers['x-relay-key'], data: JSON.parse(Buffer.concat(chunks)) })
    const code = responses.get(req.url) ?? 204
    if (code) res.writeHead(code).end()
  })
  t.after(async () => {
    await store?.close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    assert.ok(dir.startsWith(base) && dir.length === base.length + 6 && realpathSync(dir) === dir)
    rmSync(dir, { recursive: true })
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2024, 1, 1) })
  const path = key => `/private-path/${key}?secret=private-query`
  const target = key => ({ ...enable, name: `通道 ${key}`, url: `http://127.0.0.1:${server.address().port}${path(key)}`,
    headerName: 'x-relay-key', headerValue: `private-value-${key}` })
  async function restart() {
    await store?.close()
    store = openStore(join(dir, 'inbox.sqlite'), config, () => {}, patch => Object.assign(config, structuredClone(patch)))
    store.push.start()
  }
  await restart()
  const { token } = store.device('create', 'a', { name: '测试设备' })
  const view = () => store.push.api('/api/push', 'GET')
  async function request(method, data) {
    const { revision } = await view()
    const probe = method === 'TEST'
    const result = await store.push.api(probe ? '/api/push/test' : '/api/push', probe ? 'POST' : method, { revision, ...data })
    assert.doesNotMatch(JSON.stringify(result), /private-path|private-query|private-value/)
    return result
  }
  async function add(key, enabled = true) {
    const data = target(key)
    const list = await request('POST', { ...data, enabled })
    return list.channels.find(c => c.name === data.name).id
  }
  const summary = () => store.summary().httpPush
  const stat = id => summary().channels.find(c => c.id === id)
  const accept = content => store.accept('a', token, { sender: '10690000', content })
  async function advance(ms, check) {
    t.mock.timers.tick(ms)
    await t.waitFor(check, { interval: 5, timeout: 3000 })
  }
  return { target, restart, view, request, add, summary, stat, accept, advance,
    respond: (key, status) => responses.set(path(key), status), calls: key => hits.filter(h => h.url === path(key)) }
}

test('多通道：精确选择测试目标，密钥隔离，拒绝重名、重复地址、旧版本和歧义请求', async t => {
  const f = await fixture(t)
  assert.equal((await f.view()).maxChannels, 16)
  const a = await f.add('a', false), stale = await f.view(), b = await f.add('b')
  assert.ok(a && b && a !== b)
  const saved = await f.view()
  assert.equal(saved.channels.length, 2)
  assert.ok(saved.channels.every(c => c.headerSet && c.headerName === 'x-relay-key'))
  assert.doesNotMatch(JSON.stringify([saved, f.summary()]), /private-path|private-query|private-value/)
  const conflict = (method, data) => assert.rejects(f.request(method, data), { status: 409 })
  await conflict('POST', { ...f.target('c'), name: f.target('a').name })
  await conflict('POST', { ...f.target('c'), url: f.target('b').url })
  await conflict('PUT', { ...enable, id: a, url: f.target('b').url })
  await conflict('DELETE', { id: a, revision: stale.revision })
  await conflict('TEST', { id: a, confirmPlain: true, revision: stale.revision })
  await conflict('PUT', { enabled: false, url: '' })
  await conflict('TEST', { confirmPlain: true })
  await assert.rejects(f.request('PUT', { ...enable, id: a, confirmContent: false }), { status: 400 })
  await assert.rejects(f.request('TEST', { id: a }), { status: 400 })
  assert.deepEqual(await f.view(), saved)
  f.respond('a', 403)
  const result = await f.request('TEST', { id: a, confirmPlain: true })
  assert.equal(result.statusCode, 403); assert.equal(result.ok, false)
  assert.equal(f.calls('a').length, 1); assert.equal(f.calls('a')[0].data.device, 'simpost-test')
  assert.equal(f.calls('a')[0].key, f.target('a').headerValue)
  assert.equal(f.calls('b').length, 0); assert.deepEqual(await f.view(), saved)
})

test('多通道：慢通道不阻塞其他通道，同一短信共享 ID，重启和改名只重试失败目标', async t => {
  const f = await fixture(t)
  const a = await f.add('a'), b = await f.add('b')
  await f.add('c', false)
  f.respond('a', 0) // Accept the request without sending a response.
  f.respond('b', 201)
  assert.equal(f.accept('共同事件').duplicate, false)
  assert.equal(f.accept('共同事件').duplicate, true)
  await f.advance(1, () => {
    assert.equal(f.calls('a').length, 1)
    assert.equal(f.stat(b).sent, 1)
  })
  assert.equal(f.stat(a).pending, 1); assert.equal(f.stat(a).lastAt, 0)
  const first = f.calls('a')[0].data
  assert.ok(first.id); assert.deepEqual(first, f.calls('b')[0].data)
  for (const key of ['a', 'b']) assert.equal(f.calls(key)[0].key, f.target(key).headerValue)
  await f.advance(5000, () => assert.match(f.stat(a).lastError || '', /超时/))
  await f.request('PUT', { ...enable, id: a, name: '重命名' })
  await f.restart()
  assert.equal((await f.view()).channels.find(c => c.id === a).name, '重命名')
  assert.equal(f.stat(a).pending, 1); assert.equal(f.stat(b).lastCode, 201)
  f.respond('a', 204)
  await f.advance(10000, () => assert.equal(f.stat(a).sent, 1))
  assert.deepEqual(f.calls('a')[1].data, first)
  assert.equal(f.calls('a')[1].key, f.target('a').headerValue)
  assert.equal(f.calls('b').length, 1); assert.equal(f.calls('c').length, 0)
  assert.equal(f.summary().sent, 2); assert.equal(f.summary().pending, 0)
})

test('多通道：单条线路换址、换密钥、停用和删除不影响其他通道积压，新通道不补发', async t => {
  const f = await fixture(t)
  const a = await f.add('a'), b = await f.add('b')
  f.respond('a', 503); f.respond('b', 503)
  f.accept('旧短信')
  await f.advance(1, () => {
    assert.equal(f.stat(a).lastCode, 503); assert.equal(f.stat(b).lastCode, 503)
  })
  const pending = f.stat(b), old = f.calls('b')[0].data
  assert.equal(pending.pending, 1)
  await f.request('PUT', { ...enable, id: a, headerName: 'x-relay-key', headerValue: 'private-value-new' })
  assert.equal(f.stat(a).pending, 0); assert.deepEqual(f.stat(b), pending)
  await f.request('TEST', { id: a, confirmPlain: true })
  assert.equal(f.calls('a')[1].key, 'private-value-new')
  const moved = await f.request('PUT', { ...enable, id: a, url: f.target('other').url })
  assert.equal(moved.channels.find(c => c.id === a).headerSet, false)
  await f.request('TEST', { id: a, confirmPlain: true })
  assert.equal(f.calls('other')[0].key, undefined)
  await f.request('PUT', { id: a, enabled: false })
  assert.deepEqual(f.stat(b), pending)
  await f.request('DELETE', { id: a })
  const c = await f.add('c')
  await f.restart()
  assert.equal(f.stat(a), undefined); assert.deepEqual(f.stat(b), pending)
  f.respond('b', 204)
  await f.advance(10000, () => assert.equal(f.stat(b).sent, 1))
  assert.deepEqual(f.calls('b')[1].data, old); assert.equal(f.calls('c').length, 0)
  f.accept('新短信')
  await f.advance(1, () => {
    assert.equal(f.stat(b).sent, 2); assert.equal(f.stat(c).sent, 1)
  })
  assert.equal(f.calls('a').length, 2); assert.equal(f.calls('other').length, 1)
  assert.notEqual(f.calls('b')[2].data.id, old.id)
  assert.deepEqual(f.calls('b')[2].data, f.calls('c')[0].data)
})
