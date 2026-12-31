import assert from 'node:assert/strict'
import test from 'node:test'
import { chmodSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openStore } from '../src/store.js'

test('旧版设备保留收件能力，管理员可补录，保护文件异常不泄漏明文或丢失旧密钥', async t => {
  const prefix = join(realpathSync(tmpdir()), 'sp-key-'), dir = mkdtempSync(prefix)
  const file = join(dir, 'inbox.sqlite'), secret = join(dir, 'device-keys.secret')
  const open = () => openStore(file, { timezone: 'Asia/Shanghai', wechat: {}, mcpOriginal: true })
  let store = open()
  t.after(async () => {
    await store.close()
    assert.ok(dir.startsWith(prefix) && dir.length === prefix.length + 6 && realpathSync(dir) === dir)
    rmSync(dir, { recursive: true })
  })
  const { token } = store.device('create', 'a', { name: 'A' })
  assert.equal(statSync(secret).mode & 0o777, 0o600)
  store.db.exec('ALTER TABLE devices DROP COLUMN sealedToken')
  await store.close(); store = open()
  assert.equal(store.webhookKey('a').token, null)
  assert.ok(store.accept('a', token, { sender: '10086', content: '模拟短信' }).success)
  assert.throws(() => store.webhookKey('a', 'wrong'), { status: 400 })
  assert.equal(store.webhookKey('a').token, null)
  assert.equal(store.webhookKey('a', token).token, token)
  assert.equal(store.webhookKey('a').token, token)
  const second = store.device('create', 'b', { name: 'B' })
  store.db.exec("UPDATE devices SET sealedToken=(SELECT sealedToken FROM devices WHERE id='a') WHERE id='b'")
  assert.equal(store.webhookKey('b').token, null)
  assert.ok(store.accept('b', second.token, { sender: '10010', content: '模拟短信' }).success)
  assert.ok(!JSON.stringify([store.summary(), store.query('sms_devices', {}), store.getDevice('a')]).includes(token))
  chmodSync(secret, 0o644)
  assert.equal(store.webhookKey('a').token, null)
  assert.throws(() => store.device('rotate', 'a', {}))
  assert.ok(store.accept('a', token, { sender: '10086', content: '第二条模拟短信' }).success)
  chmodSync(secret, 0o600)
  assert.equal(store.webhookKey('a').token, token)
})
