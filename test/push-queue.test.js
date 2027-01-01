import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as turn } from 'node:timers/promises'
import { openStore } from '../src/store.js'

// Real sockets and SQLite, virtual time for the 5 s timeout and 370 s retry schedule.
async function setup(t) {
  const base = join(realpathSync(tmpdir()), 'sp-queue-'), dir = mkdtempSync(base)
  const calls = [], config = { timezone: 'Asia/Shanghai' }
  let inbox, response = 503, onChange
  const sink = createServer(async (req, res) => {
    const chunks = []
    for await (const part of req) chunks.push(part)
    calls.push({ at: Date.now(), data: JSON.parse(Buffer.concat(chunks)) })
    if (response) res.writeHead(response).end()
  })
  t.after(async () => {
    await inbox?.close()
    sink.closeAllConnections()
    await new Promise(resolve => sink.close(resolve))
    assert.ok(dir.startsWith(base) && dir.length === base.length + 6 && realpathSync(dir) === dir)
    rmSync(dir, { recursive: true })
  })
  sink.listen(0, '127.0.0.1'); await once(sink, 'listening')
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2024, 1, 1) })
  const tick = n => t.mock.timers.tick(n)
  const url = `http://127.0.0.1:${sink.address().port}/sms`
  async function restart() {
    await inbox?.close()
    inbox = openStore(join(dir, 'test.sqlite'), config, () => onChange?.(), patch => Object.assign(config, patch))
    inbox.push.start()
  }
  async function save(data) {
    const { revision } = await inbox.push.api('/api/push', 'GET')
    return inbox.push.api('/api/push', 'PUT', { revision, enabled: true, confirmContent: true, confirmPlain: true, ...data })
  }
  async function untilDelivered(ms) {
    const done = new Promise(resolve => { onChange = resolve })
    tick(ms)
    await done
    onChange = null
    await turn()
  }
  await restart()
  await save({ url })
  const { token } = inbox.device('create', 'a', { name: 'A', sims: [{ sim: 'sim6', phone: '13800000006' }] })
  const accept = (content, extra) => inbox.accept('a', token, { sim: 'sim6', sender: '10690000', content, ...extra })
  return { accept, tick, calls, save, url, restart, untilDelivered, sink, get inbox() { return inbox },
    status: () => inbox.push.status(), respond: code => { response = code } }
}

test('Webhook：分段乱序拼好才推，10/60/300 秒重试，重启和换卡不改变 ID、时间或号码', { timeout: 10000 }, async t => {
  const f = await setup(t)
  const part = index => ({ multipart: { id: 'demo-6', total: 2, index } })
  assert.ok(f.accept('尾\n', part(2)).pending)
  assert.equal(f.status().pending, 0)
  const start = Date.now()
  f.accept(' 首😃', part(1))
  await f.untilDelivered(1)
  assert.equal(f.status().lastCode, 503)
  f.inbox.device('update', 'a', { sims: [{ sim: 'sim6', phone: '13800000007' }] })
  await f.restart()
  for (const ms of [10000, 60000, 300000]) {
    assert.equal(f.status().pending, 1)
    f.tick(ms - 1)
    assert.equal(f.inbox.db.prepare('SELECT state FROM push_queue').get().state, 'pending')
    await f.untilDelivered(1)
  }
  f.tick(900000)
  assert.equal(f.status().pending, 0); assert.equal(f.status().failed, 1)
  assert.deepEqual(f.calls.map(c => c.at - start), [1, 10001, 70001, 370001])
  const first = f.calls[0].data
  for (const { data } of f.calls) assert.deepEqual(data, first)
  assert.equal(first.content, ' 首😃尾\n'); assert.equal(first.to, '13800000006')
  assert.equal(first.received_at, '2024-02-01T08:00:00+08:00')
  assert.ok(first.id)
})

test('Webhook：5 秒超时后新短信不等重试，2xx 即停止，停用、删除和换址取消积压', { timeout: 10000 }, async t => {
  const f = await setup(t)
  f.respond(null)
  const request = once(f.sink, 'request')
  f.accept('超时')
  f.tick(1); await request; await turn()
  f.tick(4999); assert.equal(f.status().lastAt, 0)
  await f.untilDelivered(1)
  assert.match(f.status().lastError, /超时/)
  f.respond(299)
  f.accept('后来收到')
  await f.untilDelivered(1)
  await f.untilDelivered(9999)
  assert.equal(f.status().sent, 2); assert.equal(f.status().lastError, null)
  assert.deepEqual(f.calls[0].data, f.calls[2].data)
  assert.notEqual(f.calls[0].data.id, f.calls[1].data.id)
  f.respond(400)
  const { id } = f.accept('待删除')
  await f.untilDelivered(1)
  f.inbox.editMessage(id, null)
  assert.equal(f.status().pending, 0)
  f.accept('换址前')
  await f.untilDelivered(1)
  await f.save({ url: f.url + '2' })
  assert.equal(f.status().pending, 0)
  f.accept('停用前')
  await f.untilDelivered(1)
  await f.save({ enabled: false }); await f.restart(); await f.save({ enabled: true })
  f.tick(600000); await turn()
  assert.equal(f.status().pending, 0); assert.equal(f.calls.length, 6)
})
