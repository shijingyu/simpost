import assert from 'node:assert/strict'
import test from 'node:test'
import { openStore } from '../src/store.js'

function fixture(t) {
  const store = openStore(':memory:', { timezone: 'Asia/Shanghai', wechat: {} })
  t.after(() => store.close())
  return store
}

test('卡槽与手机号校验按设备隔离，错误不会部分更新设备或卡片', t => {
  const store = fixture(t)
  const sims = [{ sim: ' sim1 ', phone: '+86 138-0000-0001' }, { sim: 'sim2' }, { sim: '3', phone: '+12025550123' }]
  store.device('create', 'one', { name: '设备一', sims })
  store.device('create', 'two', { name: '设备二', sims: [{ sim: 'sim1', phone: '13800000002' }] })
  const before = store.summary().devices
  assert.deepEqual(before[0].sims.map(s => ({ ...s })), [{ sim: 'sim1', phone: '13800000001' }, { sim: 'sim2', phone: '' }, sims[2]])
  assert.equal(store.summary().cards.length, 4)
  for (const bad of [null, {}, [null], [{ sim: ' ' }], [{ sim: 'x'.repeat(65) }], [{ sim: 'A\nB' }],
    [{ sim: 'A', phone: 123 }], [{ sim: 'A', phone: '---' }], [{ sim: 'A', phone: '1380000' }],
    [{ sim: 'A', phone: '+8612300000000' }], [...sims, { sim: 'sim1' }], [...sims, { sim: 'B', phone: '13800000001' }],
    Array.from({ length: 33 }, (_, i) => ({ sim: String(i) }))]) {
    assert.throws(() => store.device('update', 'one', { name: '不能保存', sims: bad }), { status: 400 })
  }
  assert.deepEqual(store.summary().devices, before)
})

test('旧设备补录与移除卡片不改写短信；未登记卡槽可继续收件，空卡随登记移除', t => {
  const store = fixture(t)
  const { token } = store.device('create', 'old', { name: '旧设备' })
  const msg = { sender: '10086', content: '话费余额 15 元', externalId: 'id1' }
  const first = store.accept('old', token, msg)
  const history = store.getMessage(first.id)
  const sims = [{ sim: 'sim1', phone: '13800000001' }, { sim: 'sim2', phone: '13800000002' }]
  store.device('update', 'old', { sims })
  store.device('update', 'old', { mapping: { sim: 'slot' } })
  assert.deepEqual(store.summary().devices[0].sims.map(s => ({ ...s })), sims)
  assert.equal(store.accept('old', token, msg).duplicate, true)
  assert.equal(store.accept('old', token, { ...msg, sim: 'other' }).duplicate, false)
  assert.equal(store.summary().cards.length, 3)
  store.device('update', 'old', { sims: [] })
  assert.deepEqual(store.getMessage(first.id), history)
  assert.equal(store.summary().cards.length, 2)
  assert.equal(store.list({ deviceId: 'old', sim: 'sim1' }).total, 1)
  assert.equal(store.list({ deviceId: 'old', sim: 'other' }).total, 1)
})

test('卡槽别名：历史归类可逆，余额与流量独立取最新，筛选、导出和已读范围一致', t => {
  const store = fixture(t), deviceId = 'dual'
  const { token } = store.device('create', deviceId, { name: '模拟网关' })
  const start = Date.UTC(2024, 0, 1)
  const add = (sim, content, n) => store.accept(deviceId, token, { sim, sender: '10086', content, receivedAt: start + n }).id
  const id = add('1', '话费余额 39 元', 2)
  add('SIM1', '话费余额 55 元，剩余流量 8GB', 1)
  add('SIM 1', '剩余流量 2GB', 3)
  add('slot1', '顺丰快递已签收', 4)
  add('sim1', '模拟短信', 5)
  add('2', '话费余额 12 元', 6)
  const before = store.summary().cards
  assert.equal(before.length, 6)
  const phone = '13800000001'
  store.device('update', deviceId, { sims: [{ sim: 'sim1', phone }, { sim: 'sim2' }, { sim: 'sim3' }] })
  const { cards, recentParcels } = store.summary()
  assert.deepEqual(cards.map(c => [c.sim, c.count]), [['sim2', 1], ['sim1', 5], ['sim3', 0]])
  assert.deepEqual({ ...cards[1] }, { deviceId, sim: 'sim1', count: 5, balance: 39, balanceAt: start + 2,
    dataMB: 2048, dataAt: start + 3, lastSeen: start + 5 })
  assert.equal(recentParcels[0].sim, 'sim1')
  assert.equal(store.getMessage(id).sim, 'sim1')
  assert.equal(store.query('sms_read', { id }).sim, 'sim1')
  for (const sim of ['1', 'sim1', 'SIM 1', 'slot1']) {
    const f = { deviceId, sim }
    assert.equal(store.list(f).total, 5)
    assert.equal(store.query('sms_statistics', f).total, 5)
    assert.deepEqual(store.query('sms_balance', f).items, [{ ...cards[1] }])
    const rows = store.exportRows(f)
    assert.equal(rows.length, 5)
    assert.ok(rows.every(row => row.sim === 'sim1' && !('phone' in row)))
    assert.ok(!JSON.stringify(store.query('sms_list', f)).includes(phone))
  }
  assert.equal(store.readAll({ deviceId, sim: 'sim1' }).changes, 5)
  assert.equal(store.query('sms_unread', {}).items[0].sim, 'sim2')
  store.device('update', deviceId, { sims: [] })
  assert.deepEqual(store.summary().cards, before)
  assert.equal(store.getMessage(id).sim, '1')
})

test('卡槽别名：按设备隔离，同号冲突只认精确值，删除设备后保留原始卡名', t => {
  const store = fixture(t)
  const sims = [{ sim: '1' }, { sim: 'sim1' }]
  const a = store.device('create', 'a', { name: 'A', sims })
  const b = store.device('create', 'b', { name: 'B', sims: [{ sim: 'slot1' }, { sim: 'sim0' }] })
  const labels = ['1', 'sim1', 'SIM 1', 'slot1', '0', '工作卡1', 'sim1234567']
  for (const [deviceId, { token }] of [['a', a], ['b', b]]) {
    for (const sim of labels) store.accept(deviceId, token, { sim, sender: 'DEMO', content: '模拟', externalId: 'shared' })
  }
  const names = deviceId => store.list({ deviceId }).items.map(m => m.sim).reverse()
  assert.deepEqual(names('a'), labels)
  assert.deepEqual(names('b'), ['slot1', 'slot1', 'slot1', 'slot1', 'sim0', '工作卡1', 'sim1234567'])
  assert.equal(store.list({ deviceId: 'a', sim: '1' }).total, 1)
  assert.equal(store.list({ deviceId: 'b', sim: '1' }).total, 4)
  assert.equal(store.readAll({ sim: '1' }).changes, 1)
  assert.equal(store.query('sms_list', { deviceId: 'b', sim: 'sim1234567' }).total, 0)
  const masked = store.query('sms_devices', {}).cards.find(c => c.deviceId === 'b' && c.sim.startsWith('card-'))
  assert.equal(store.query('sms_list', { deviceId: 'b', sim: masked.sim }).total, 1)
  store.device('update', 'a', { sims: [{ sim: 'sim1' }] })
  assert.equal(store.list({ deviceId: 'a', sim: 'sim1' }).total, 4)
  assert.throws(() => store.device('update', 'a', { sims, simRevision: 'stale' }), { status: 409 })
  assert.equal(store.list({ deviceId: 'a', sim: 'sim1' }).total, 4)
  const { deleteRevision } = store.devices().find(d => d.id === 'a')
  store.device('delete', 'a', { confirm: true, deleteRevision })
  assert.deepEqual(names('a'), labels)
  assert.equal(store.summary().archivedCards.length, labels.length)
})
