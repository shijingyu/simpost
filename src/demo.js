import { readFileSync } from 'node:fs'
import { openStore } from './store.js'

// No production credentials, disk database, notification worker, MQTT or MCP connection.
export function createDemo(timezone, now = Date.now()) {
  const rows = JSON.parse(readFileSync(new URL('../examples/sms.json', import.meta.url), 'utf8'))
  const db = openStore(':memory:', { timezone, wechat: {} })
  const keys = new Map()
  for (const [id, name, sims] of [
    ['demo-lte', '书房网关', [{ sim: '移动主卡', phone: '13800000000' }, { sim: '电信副卡', phone: '18900000002' }]],
    ['demo-phone', '备用手机', [{ sim: '联通工作卡', phone: '18600000003' }, { sim: '广电备用卡', phone: '19200000004' }]],
  ]) {
    keys.set(id, db.device('create', id, { name, sims }).token)
  }
  db.saveRules(['取票码', '预约编号', '入场码', '饮品编号'].map(label => ({
    label, pattern: `${label}[：:]?\\s*([A-Z0-9-]+)`, enabled: true,
  })))
  // Preserve the spacing between samples while keeping the newest one current.
  const offset = now - Date.parse(rows[0].received_at)
  for (const row of rows.reverse()) {
    const { device_id: deviceId, sim, sender, content, external_id: externalId, isRead, starred } = row
    const { id } = db.accept(deviceId, keys.get(deviceId), {
      sim, sender, content, externalId, receivedAt: Date.parse(row.received_at) + offset,
    })
    db.editMessage(id, { isRead, starred })
  }
  return db
}
