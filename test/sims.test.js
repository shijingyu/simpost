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
