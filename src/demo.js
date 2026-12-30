import { readFileSync } from 'node:fs'
import { openStore } from './store.js'

// No production credentials, disk database, notification worker, MQTT or MCP connection.
export function createDemo(timezone, now = Date.now()) {
  const rows = JSON.parse(readFileSync(new URL('../examples/sms.json', import.meta.url), 'utf8'))
  const db = openStore(':memory:', { timezone, wechat: {} })
  const keys = new Map()
  for (const [id, name] of [['demo-lte', '书房网关'], ['demo-phone', '备用手机']]) {
    keys.set(id, db.device('create', id, { name }).token)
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
