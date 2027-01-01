import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/store.js'
import { previewIngest, validateMapping } from '../src/ingest.js'

const config = { timezone: 'Asia/Shanghai', httpPush: { enabled: true, url: 'https://example.invalid/sms' } }
const sender = '10690000'
const preview = input => previewIngest({ deviceId: 'a', format: 'json', payload: JSON.stringify({ sender, content: '测试', ...input }) })
const part = (index, content, id = 'group', total = 2) => ({ sender, content, multipart: { id, index, total } })

test('长短信：识别 JSON、MQTT 和表单分组字段，拒绝残缺、冲突或越界的分段信息', () => {
  const expected = { id: '0', total: 2, index: 1 }
  assert.deepEqual(preview({ multipart: expected }).multipart, expected)
  assert.deepEqual(preview({ sms: { concatRef: 0, concatTotal: 2, concatSeq: 1 } }).multipart, expected)
  assert.deepEqual(previewIngest({ format: 'form', deviceId: 'a',
    payload: 'sender=s&content=abc&concat_ref=0&concat_total=2&concat_seq=1' }).multipart, expected)
  assert.deepEqual(previewIngest({ format: 'mqtt', deviceId: 'a', payload: JSON.stringify(part(1, '\n\t', 0)) }).multipart, expected)
  assert.ok(!('multipart' in preview({})))
  for (const data of [{ concatRef: 1 }, { multipart: null }, { multipart: [] }, { concatTotal: 3, multipart: expected },
    { multipart: { ...expected, total: 256 } }, { multipart: { ...expected, id: ' ' } }, { multipart: { ...expected, index: 0 } },
    { multipart: { ...expected, index: 3 } }, { multipart: { ...expected, index: [] } }, { concat_ref: 1, concat_total: 2 }]) {
    assert.throws(() => preview(data), { status: 400 })
  }
  assert.throws(() => validateMapping({ token: 'data.multipart.id' }), { status: 400 })
})

test('长短信：乱序和重启不丢段，保留原文和首段时间，整组重传只入库和排队一次', async t => {
  const base = join(realpathSync(tmpdir()), 'sp-parts-'), dir = mkdtempSync(base), file = join(dir, 'test.sqlite')
  let changes = 0
  const open = () => openStore(file, config, () => changes++)
  let store = open()
  t.after(async () => {
    await store.close()
    assert.ok(dir.startsWith(base) && dir.length === base.length + 6 && realpathSync(dir) === dir)
    rmSync(dir, { recursive: true })
  })
  const { token } = store.device('create', 'a', { name: 'a' })
  changes = 0
  const pieces = ['  验证码为：', '\r\n ', '001893🪴\\"\t' + '长'.repeat(6000)]
  const at = Date.parse('2024-01-02T00:05:00+08:00')
  const put = n => store.accept('a', token, preview({ content: pieces[n - 1], externalId: 'part-' + n,
    receivedAt: at + n - 1, concatRef: 'x', concatTotal: 3, concatSeq: n }))
  assert.deepEqual(put(3), { success: true, code: 200, id: null, pending: true, duplicate: false })
  assert.equal(put(3).duplicate, true)
  assert.equal(put(2).pending, true)
  assert.equal(changes, 0)
  assert.equal(store.summary().total, 0)
  assert.equal(store.push.status().pending, 0)
  await store.close()
  store = open()
  const { id } = put(1)
  const result = store.getMessage(id)
  assert.equal(result.content, pieces.join(''))
  assert.equal(result.receivedAt, at)
  assert.equal(result.category, 'otp')
  put(1); put(2)
  assert.deepEqual(put(3), { success: true, code: 200, id, duplicate: true })
  assert.equal(store.summary().total, 1)
  assert.equal(store.push.status().pending, 1)
  assert.equal(changes, 1)
  assert.equal(store.db.prepare('SELECT count(*) n FROM sms_segments').get().n, 0)
})

test('长短信：按设备、卡槽和发件人隔离；拒绝未认证、冲突、超长和超额分组，清理过期分段', async t => {
  const store = openStore(':memory:', config)
  t.after(() => store.close())
  const { token } = store.device('create', 'a', { name: 'a' })
  const b = store.device('create', 'b', { name: 'b' })
  const submit = data => store.accept('a', token, data)
  const pending = () => store.db.prepare('SELECT count(*) n FROM sms_segments').get().n
  assert.throws(() => store.accept('a', 'invalid', part(1, 'x')), { status: 401 })
  assert.equal(pending(), 0)
  submit(part(1, '第一段'))
  assert.throws(() => submit(part(1, '不同')), { status: 409 })
  assert.throws(() => submit(part(2, '冲突', 'group', 3)), { status: 409 })
  assert.throws(() => submit(part(2, 'X'.repeat(8192))), { status: 400 })
  assert.equal(store.accept('b', b.token, part(2, '其他设备')).pending, true)
  assert.equal(submit({ ...part(2, '其他卡'), sim: 'sim2' }).pending, true)
  assert.equal(submit({ ...part(2, '其他发件人'), sender: '10690001' }).pending, true)
  assert.equal(store.getMessage(submit(part(2, '第二段')).id).content, '第一段第二段')
  assert.equal(pending(), 3)
  for (let i = 0; i < 62; i++) submit(part(1, '片段', i))
  assert.throws(() => submit(part(1, '超额', 63)), { status: 429 })
  store.db.exec('UPDATE sms_segments SET expiresAt=1')
  assert.equal(submit(part(2, '新分组', 0)).pending, true)
  assert.equal(pending(), 1)
})
