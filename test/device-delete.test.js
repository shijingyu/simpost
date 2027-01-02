import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newLogin } from '../src/config.js'
import { start } from '../src/server.js'
import { openStore } from '../src/store.js'

const phone = '13800000001'
const device = { name: '模拟网关', sims: [{ sim: 'sim1', phone }], mapping: { sim: 'slot' } }
const sms = { sender: '10086', content: '话费余额 15 元' }
const fragment = { ...sms, multipart: { id: 'part', index: 1, total: 2 } }
const confirmation = (store, id) => ({ confirm: true, deleteRevision: store.devices().find(d => d.id === id).deleteRevision })

function temporary() {
  const prefix = join(realpathSync(tmpdir()), 'sp-delete-'), dir = mkdtempSync(prefix)
  return { dir, cleanup() {
    assert.ok(dir.startsWith(prefix) && dir.length === prefix.length + 6 && realpathSync(dir) === dir)
    rmSync(dir, { recursive: true })
  } }
}

test('删除设备：旧库升级、停用设备和重启，历史可查可导出，密钥不可恢复', async t => {
  const { dir, cleanup } = temporary()
  const open = () => openStore(join(dir, 'inbox.sqlite'), { mcpOriginal: true })
  let store = open()
  t.after(async () => { await store.close(); cleanup() })
  const { token } = store.device('create', 'one', device)
  const { id } = store.accept('one', token, sms)
  store.editMessage(id, { starred: true })
  const before = store.getMessage(id)
  store.db.exec('DROP TRIGGER release_device_id; ALTER TABLE devices DROP COLUMN deleted')
  await store.close(); store = open()
  assert.equal(store.webhookKey('one').token, token)
  store.device('update', 'one', { enabled: false })
  const payload = confirmation(store, 'one')
  assert.doesNotMatch(JSON.stringify(store.summary()), /tokenHash|sealedToken/)
  assert.doesNotMatch(JSON.stringify(store.query('sms_devices', {})), /deleteRevision|tokenHash|simRevision/)
  assert.deepEqual(store.device('delete', 'one', payload), { ok: true })
  await store.close(); store = open()
  assert.equal(store.getDevice('one'), undefined)
  assert.throws(() => store.accept('one', token, sms), { status: 401 })
  for (const supplied of [undefined, token]) assert.throws(() => store.webhookKey('one', supplied), { status: 404 })
  for (const action of ['update', 'rotate', 'delete']) {
    assert.throws(() => store.device(action, 'one', { ...payload, enabled: true }), { status: 404 })
  }
  const summary = store.summary()
  assert.deepEqual(summary.devices, [])
  assert.deepEqual(summary.cards, [])
  assert.deepEqual(summary.archivedCards.map(c => ({ ...c })), [{ deviceId: 'one', sim: 'sim1' }])
  assert.doesNotMatch(JSON.stringify(summary), /模拟网关|13800000001/)
  assert.deepEqual(store.query('sms_devices', {}), { devices: [], cards: [] })
  const filter = { deviceId: 'one', sim: 'sim1' }
  assert.deepEqual(store.query('sms_list', filter).items, [before])
  assert.deepEqual(store.exportRows(filter), [before])
  assert.equal(store.query('sms_balance', filter).items[0].balance, 15)
  assert.equal(summary.starred, 1)
  assert.throws(() => store.device('create', 'one', device), { status: 409 })
  store.editMessage(id, null)
  assert.deepEqual(store.summary().archivedCards, [])
  assert.notEqual(store.device('create', 'one', device).token, token)
  assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(), [])
})

test('删除设备：只清除目标分段和未完成投递，出错整体回滚，成功只通知一次', async t => {
  let changes = 0
  const store = openStore(':memory:', { httpPush: { enabled: true, url: 'http://127.0.0.1:9000/mock' } }, () => changes++)
  t.after(() => store.close())
  const db = store.db, keys = {}
  for (const id of ['one', 'two']) {
    keys[id] = store.device('create', id, device).token
    store.accept(id, keys[id], fragment)
    for (const state of ['pending', 'sending', 'sent']) {
      const m = store.accept(id, keys[id], { ...sms, externalId: state })
      db.prepare('UPDATE push_queue SET state=? WHERE messageId=?').run(state, m.id)
      db.prepare(`INSERT INTO notify_queue(event,messageId,audience,deliveryId,state,nextAt,updatedAt)
        VALUES (?,?,'mock','mock',?,0,0)`).run('sms:' + m.id, m.id, state)
    }
  }
  const remove = () => store.device('delete', 'one', confirmation(store, 'one'))
  const before = store.summary()
  changes = 0
  db.exec("CREATE TRIGGER fail_delete BEFORE UPDATE ON devices BEGIN SELECT RAISE(ABORT,'rollback'); END")
  assert.throws(remove, /rollback/)
  assert.deepEqual(store.summary(), before)
  assert.equal(changes, 0)
  assert.equal(db.prepare('SELECT count(*) n FROM sms_segments').get().n, 2)
  db.exec('DROP TRIGGER fail_delete')
  remove()
  assert.equal(changes, 1)
  for (const table of ['device_sims', 'sms_segments']) {
    assert.deepEqual(db.prepare(`SELECT deviceId FROM ${table}`).all().map(r => r.deviceId), ['two'])
  }
  for (const table of ['push_queue', 'notify_queue']) {
    assert.deepEqual(db.prepare(`SELECT deviceId,state FROM ${table} JOIN messages ON messageId=id ORDER BY id`)
      .all().map(r => [r.deviceId, r.state]), [['one', 'sent'], ['two', 'pending'], ['two', 'sending'], ['two', 'sent']])
  }
  assert.deepEqual(store.query('sms_devices', {}).devices.map(d => d.id), ['two'])
  assert.deepEqual(store.query('sms_devices', {}).cards.map(c => c.deviceId), ['two'])
  assert.equal(store.webhookKey('two').token, keys.two)
  assert.ok(store.accept('two', keys.two, sms).success)
})

test('删除设备：拒绝过期确认，空设备可同 ID 重建且不继承密钥和长短信', async t => {
  const store = openStore(':memory:', {})
  t.after(() => store.close())
  store.device('create', 'one', device)
  const stale = confirmation(store, 'one')
  store.device('update', 'one', { sims: [] })
  assert.throws(() => store.device('delete', 'one', stale), { status: 409 })
  const previous = confirmation(store, 'one')
  const { token } = store.device('rotate', 'one', {})
  assert.throws(() => store.device('delete', 'one', previous), { status: 409 })
  const valid = confirmation(store, 'one')
  assert.ok(store.accept('one', token, fragment).pending)
  store.device('delete', 'one', valid)
  assert.equal(store.db.prepare('SELECT count(*) n FROM devices').get().n, 0)
  const next = store.device('create', 'one', { ...device, sims: [] })
  assert.throws(() => store.device('delete', 'one', valid), { status: 409 })
  assert.throws(() => store.accept('one', token, sms), { status: 401 })
  assert.ok(store.accept('one', next.token, { ...sms, multipart: { ...fragment.multipart, index: 2 } }).pending)
})

test('删除设备：仅正式同源管理员确认后生效，Webhook 拒绝旧密钥，发送线路不变', async t => {
  const { dir, cleanup } = temporary()
  const { auth, password } = newLogin()
  const outbound = { enabled: false, routes: [{ name: '模拟线路', from: phone, slot: '1', enabled: true,
    url: 'http://127.0.0.1:9000/mock', auth: 'none', success: 'http', template: '{"to":"{{to}}","text":"{{text}}"}' }] }
  const app = await start({ host: '127.0.0.1', prefix: 24, port: 0, timezone: 'Asia/Shanghai', httpOnly: true, auth, outbound }, dir)
  t.after(async () => { await app.close(); cleanup() })
  const origin = `http://127.0.0.1:${app.address.port}`
  let cookie = ''
  const api = (path, method = 'GET', data, headers) => fetch(`${origin}/api/${path}`, { method,
    headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin, ...headers }, body: JSON.stringify(data) })
  const login = await api('login', 'POST', { password })
  cookie = login.headers.get('set-cookie').split(';')[0]
  const routes = await (await api('send')).json()
  assert.equal(routes.routes.length, 1)
  const { token } = await (await api('devices', 'POST', { ...device, id: 'one' })).json()
  const push = () => api('webhook/sms/one', 'POST', sms, { Cookie: '', 'X-Device-Key': token })
  const { deleteRevision } = (await (await api('summary')).json()).devices[0]
  const payload = { confirm: true, deleteRevision }
  const remove = headers => api('devices/one', 'DELETE', payload, headers)
  assert.equal((await remove({ Cookie: '' })).status, 401)
  assert.equal((await remove({ Origin: 'http://other.invalid' })).status, 403)
  assert.equal((await api('demo/devices/one', 'DELETE', payload)).status, 404)
  assert.equal((await api('devices/one/rotate', 'DELETE', payload)).status, 404)
  assert.equal((await api('devices/one', 'DELETE', { deleteRevision })).status, 400)
  assert.equal((await api('devices/one', 'DELETE', { confirm: true })).status, 400)
  assert.equal((await push()).status, 200)
  assert.equal((await remove()).status, 200)
  assert.equal((await remove()).status, 404)
  assert.equal((await push()).status, 401)
  assert.equal((await (await api('messages?deviceId=one')).json()).total, 1)
  assert.deepEqual(await (await api('send')).json(), routes)
})
