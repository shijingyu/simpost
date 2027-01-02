import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as turn } from 'node:timers/promises'
import { openStore } from '../src/store.js'
import { createPush } from '../src/push.js'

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
  const part = index => ({ sim: '6', multipart: { id: 'demo-6', total: 2, index } })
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

test('Webhook：卡槽同号时只给精确匹配的推送附上号码，不从正文猜测', async t => {
  const f = await setup(t)
  f.inbox.device('update', 'a', { sims: [{ sim: 'sim6', phone: '13800000006' }, { sim: '6', phone: '13800000007' }] })
  for (const sim of ['6', 'sim6', 'SIM 6', 'slot6']) f.accept('模拟号码 13800000006', { sim })
  const queued = () => f.inbox.db.prepare('SELECT phone FROM push_queue ORDER BY messageId').all().map(q => q.phone)
  assert.deepEqual(queued(), ['13800000007', '13800000006', '', ''])
  f.inbox.device('update', 'a', { sims: [{ sim: 'sim6', phone: '13800000006' }] })
  f.accept('新到达', { sim: 'slot6' })
  assert.deepEqual(queued(), ['13800000007', '13800000006', '', '', '13800000006'])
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

test('Webhook：原单通道不改配置即可迁移，保留密钥、历史统计、在途尝试和待重试 ID', async t => {
  const db = new DatabaseSync(':memory:')
  const prev = { enabled: true, url: 'https://example.invalid/private', headerName: 'x-relay-key', headerValue: randomUUID(), revision: randomUUID() }
  const target = createHash('sha256').update(JSON.stringify([prev.revision, prev.url, prev.headerName])).digest('hex')
  const id = randomUUID(), at = Date.now() + 600000
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE devices(id TEXT PRIMARY KEY,enabled INTEGER);
    CREATE TABLE device_sims(deviceId TEXT,sim TEXT,phone TEXT);
    CREATE TABLE messages(id INTEGER PRIMARY KEY,deviceId TEXT,sim TEXT,sender TEXT,content TEXT);
    INSERT INTO devices VALUES('a',1);
    INSERT INTO messages VALUES(1,'a','sim1','1069','one'),(2,'a','sim1','1069','two'),(3,'a','sim1','1069','three');
    CREATE TABLE push_queue(messageId INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      eventId TEXT NOT NULL UNIQUE, audience TEXT NOT NULL, phone TEXT NOT NULL, received TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
      nextAt INTEGER NOT NULL, lastAt INTEGER NOT NULL DEFAULT 0, code INTEGER, error TEXT);
    CREATE INDEX push_due ON push_queue(state,nextAt); CREATE INDEX push_last ON push_queue(lastAt)`)
  const insert = db.prepare("INSERT INTO push_queue VALUES(?,?,?,'','2026-01-01T00:00:00+08:00',?,?,?,123,NULL,NULL)")
  insert.run(1, id, target, 'pending', 2, at)
  insert.run(2, randomUUID(), target, 'sent', 1, at)
  insert.run(3, randomUUID(), target, 'sending', 3, at)
  let saved, push
  const open = initial => createPush({ db, initial, persist: patch => { saved = patch.httpPush }, changed() {}, send: () => assert.fail('unexpected send') })
  t.after(async () => { await push.close(); db.close() })
  push = open(prev); push.start()
  const migrated = await push.api('/api/push', 'GET')
  assert.equal(saved, undefined); assert.equal(migrated.channels[0].name, '默认通道')
  assert.equal(migrated.status.pending, 2); assert.equal(migrated.status.sent, 1)
  assert.equal(migrated.channels[0].headerSet, true); assert.ok(!JSON.stringify(migrated).includes(prev.headerValue))
  const list = await push.api('/api/push', 'POST', { revision: migrated.revision, name: '新增', enabled: false, url: 'https://other.invalid/sms' })
  assert.equal(saved.channels[0].headerValue, prev.headerValue)
  assert.equal(saved.channels[0].revision, prev.revision)
  await push.close(); push = open(saved); push.start()
  assert.deepEqual(await push.api('/api/push', 'GET'), list)
  assert.deepEqual({ ...db.prepare('SELECT eventId,state,attempts,nextAt FROM push_queue WHERE messageId=1').get() },
    { eventId: id, state: 'pending', attempts: 2, nextAt: at })
  assert.equal(db.prepare("SELECT count(*) n FROM push_queue WHERE state='pending' AND attempts=3").get().n, 1)
  db.exec('DELETE FROM messages WHERE id=1'); assert.equal(push.status().pending, 1)
})
