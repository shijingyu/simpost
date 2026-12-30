import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { classify, redact, maskSender } from './classify.js'
import { createNotifier, defaults, validateSettings } from './notify.js'
import { validateMapping } from './ingest.js'

export function check(condition, message = '请求参数无效', status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status })
}
const categories = ['telecom', 'parcel', 'otp', 'bank', 'ad', 'risk', 'other']
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(id)
const text = (value, max) => typeof value === 'string' && value.trim().length && value.length <= max && !value.includes('\0')
const hash = s => createHash('sha256').update(s).digest()
const columns = 'id,deviceId,sim,sender,content,receivedAt,category,balance,dataMB,pickupCode,courier,risk,isRead,starred'
const ordered = 'ORDER BY receivedAt DESC,id DESC'
const safeLabel = s => s.replace(/\D/g, '').length >= 7 ? 'card-' + hash(s).toString('hex').slice(0, 10) : s

export function integer(s, max = Number.MAX_SAFE_INTEGER, min = 1) {
  check(/^\d+$/.test(String(s)) && Number.isSafeInteger(Number(s)) && +s >= min && +s <= max, '数字参数超出范围')
  return Number(s)
}

// The hub runs with TZ set to the configured IANA zone. Use calendar days, not 24 h intervals.
function midnight(s, next) {
  check(/^\d{4}-\d\d-\d\d$/.test(s), '日期应为 YYYY-MM-DD')
  const [y, m, d] = s.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  check(date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d, '无效日期')
  if (next) date.setDate(date.getDate() + 1)
  return +date
}

function filters(f, ai = false) {
  check(f && typeof f === 'object' && !Array.isArray(f))
  check(f.q == null || typeof f.q === 'string', '搜索内容格式错误')
  const parts = ['1'], params = []
  const add = (clause, ...values) => { parts.push(clause); params.push(...values) }
  if (f.deviceId) {
    check(validId(f.deviceId), '设备 ID 无效')
    add(ai ? 'safeLabel(deviceId)=?' : 'deviceId=?', f.deviceId)
  }
  if (f.sim) {
    check(text(f.sim, 64), '卡名无效')
    add(ai ? 'safeLabel(sim)=?' : 'sim=?', f.sim)
  }
  if (f.category) {
    check(categories.includes(f.category), '分类无效')
    add('category=?', f.category)
  }
  if (f.from) add('receivedAt>=?', midnight(f.from, false))
  if (f.to) add('receivedAt<?', midnight(f.to, true))
  check(!(f.from && f.to && f.from > f.to), '起始日期不能晚于结束日期')
  if (String(f.unread) === '1') add('isRead=0')
  if (String(f.starred) === '1') add('starred=1')
  if (f.q?.trim()) {
    check(text(f.q, 128), '搜索词过长')
    // Never let the reader infer hidden digits through the hit count.
    const fields = ai ? ['masked(sender)', 'redacted(content,category)'] : ['sender', 'content']
    add(`(${fields.map(k => `instr(lower(${k}),lower(?))>0`).join(' OR ')})`, f.q.trim(), f.q.trim())
  }
  return { where: `WHERE ${parts.join(' AND ')}`, params }
}

function safeMessage(row) {
  const { pickupCode, ...result } = row
  return { ...result, sim: safeLabel(row.sim), deviceId: safeLabel(row.deviceId),
    sender: maskSender(row.sender), content: redact(row.content, row.category) }
}

export function openStore(filename, config, changed = () => {}) {
  // The MCP caller cannot switch the server's disclosure policy via tool arguments.
  const mcpOriginal = config.mcpOriginal === true
  const db = new DatabaseSync(filename)
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS devices(
      id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
      mapping TEXT NOT NULL, tokenHash BLOB NOT NULL, lastSeen INTEGER);
    CREATE TABLE IF NOT EXISTS messages(
      id INTEGER PRIMARY KEY AUTOINCREMENT, deviceId TEXT NOT NULL REFERENCES devices(id),
      sim TEXT NOT NULL, sender TEXT NOT NULL, content TEXT NOT NULL, receivedAt INTEGER NOT NULL,
      category TEXT NOT NULL, balance REAL, dataMB REAL, pickupCode TEXT, courier TEXT, risk TEXT,
      isRead INTEGER NOT NULL DEFAULT 0, starred INTEGER NOT NULL DEFAULT 0,
      externalId TEXT, fingerprint BLOB, ingested INTEGER NOT NULL,
      UNIQUE(deviceId,sim,externalId));
    CREATE INDEX IF NOT EXISTS msg_date ON messages(receivedAt DESC,id DESC);
    CREATE INDEX IF NOT EXISTS msg_card ON messages(deviceId,sim,receivedAt DESC,id DESC);
    CREATE INDEX IF NOT EXISTS msg_duplicates ON messages(fingerprint,ingested);
    CREATE INDEX IF NOT EXISTS msg_category ON messages(category,receivedAt DESC);
    CREATE TABLE IF NOT EXISTS preferences(id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS extraction(id INTEGER PRIMARY KEY CHECK(id=1), rules TEXT NOT NULL);`)
  db.function('masked', s => maskSender(s))
  db.function('redacted', (s, category) => redact(s, category))
  db.function('safeLabel', safeLabel)
  const one = (sql, ...args) => db.prepare(sql).get(...args)
  const all = (sql, ...args) => db.prepare(sql).all(...args)
  const run = (sql, ...args) => db.prepare(sql).run(...args)
  const notifier = createNotifier({ db, config: config.wechat, timezone: config.timezone })
  let rules = JSON.parse(one('SELECT rules FROM extraction')?.rules || '[]')
  function saveRules(input) {
    check(Array.isArray(input) && input.length <= 12, '最多保存 12 条提取规则')
    const next = input.map((rule, i) => {
      check(text(rule?.label, 16) && text(rule.pattern, 200) && typeof rule.enabled === 'boolean', `请检查第 ${i + 1} 条规则的名称和表达式`)
      // Check syntax only. Never run user-defined patterns on the server.
      try { new RegExp(rule.pattern, 'giu') } catch { check(false, `第 ${i + 1} 条正则表达式无效`) }
      return { label: rule.label.trim(), pattern: rule.pattern, enabled: rule.enabled }
    })
    run('INSERT OR REPLACE INTO extraction VALUES(1,?)', JSON.stringify(next))
    rules = next
    changed()
    return { rules }
  }
  let settings = validateSettings({ ...defaults, ...JSON.parse(one('SELECT value FROM preferences')?.value || '{}') })
  function saveSettings(input) {
    const value = validateSettings(input)
    check(!value.enabled || notifier.status().configured, '请先在服务器上配置微信账号、收件人与发送令牌')
    run('INSERT OR REPLACE INTO preferences VALUES(1,?)', JSON.stringify(value))
    settings = value
    changed()
    return value
  }
  function getDevice(id) {
    const row = one('SELECT id,name,enabled,mapping FROM devices WHERE id=?', id)
    return row && { ...row, enabled: !!row.enabled, mapping: JSON.parse(row.mapping) }
  }
  function device(action, id, input) {
    check(validId(id), '设备 ID 只能使用 1–48 位英文、数字、下划线或短横线')
    const old = getDevice(id)
    if (action === 'create') check(!old, '设备 ID 已存在', 409)
    else check(old, '设备不存在', 404)
    const token = randomBytes(32).toString('base64url')
    if (action === 'rotate') run('UPDATE devices SET tokenHash=? WHERE id=?', hash(token), id)
    else {
      const { name, enabled = true, mapping = {} } = { ...old, ...input }
      check(text(name, 64) && typeof enabled === 'boolean', '设备名称或状态无效')
      const params = [name.trim(), Number(enabled), JSON.stringify(validateMapping(mapping)), id]
      if (old) run('UPDATE devices SET name=?,enabled=?,mapping=? WHERE id=?', ...params)
      else run('INSERT INTO devices(name,enabled,mapping,id,tokenHash) VALUES(?,?,?,?,?)', ...params, hash(token))
    }
    changed()
    return action === 'update' ? getDevice(id) : { id, token }
  }
  function accept(deviceId, token, { sim = 'sim1', sender, content, receivedAt = Date.now(), externalId = '' }) {
    const dev = one('SELECT enabled,tokenHash FROM devices WHERE id=?', deviceId)
    check(dev?.enabled && text(token, 256) && timingSafeEqual(dev.tokenHash, hash(token)), '设备或密钥无效', 401)
    const now = Date.now()
    check(text(sim, 64) && text(sender, 96) && text(content, 8192) && (externalId === '' || text(externalId, 128)), '短信字段无效')
    check(Number.isSafeInteger(receivedAt) && receivedAt >= Date.UTC(2000, 0) && receivedAt <= now + 86400000, '短信时间超出范围')
    const fingerprint = externalId ? null : hash(JSON.stringify([deviceId, sim, sender, content]))
    let id, duplicate
    db.exec('BEGIN IMMEDIATE')
    try {
      const prior = externalId
        ? one('SELECT id FROM messages WHERE deviceId=? AND sim=? AND externalId=?', deviceId, sim, externalId)
        : one('SELECT id FROM messages WHERE fingerprint=? AND ingested>=?', fingerprint, now - 120000)
      run('UPDATE devices SET lastSeen=? WHERE id=?', now, deviceId)
      duplicate = !!prior
      if (duplicate) id = prior.id
      else {
        const info = classify(content, sender)
        const { category, balance, dataMB, pickupCode, courier, risk } = info
        id = run(`INSERT INTO messages(deviceId,sim,sender,content,receivedAt,category,balance,dataMB,pickupCode,courier,risk,externalId,fingerprint,ingested)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, deviceId, sim, sender, content, receivedAt, category,
        balance, dataMB, pickupCode, courier, risk, externalId || null, fingerprint, now).lastInsertRowid
        notifier.enqueue({ id, deviceId, sim, sender, content, receivedAt, isRead: 0, starred: 0, ...info }, settings)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    if (!duplicate) changed()
    return { success: true, code: 200, id, duplicate }
  }

  function list(f, ai = false) {
    const masked = ai && !mcpOriginal
    const { where, params } = filters(f, masked)
    const limit = integer(f.limit ?? 30, ai ? 50 : 100), offset = integer(f.offset ?? 0, Number.MAX_SAFE_INTEGER, 0)
    const { total } = one(`SELECT count(*) total FROM messages ${where}`, ...params)
    const items = all(`SELECT ${columns} FROM messages ${where} ${ordered} LIMIT ? OFFSET ?`, ...params, limit, offset)
    return { total, items: masked ? items.map(safeMessage) : items }
  }
  function exportRows(f) {
    const { where, params } = filters(f)
    const { n, bytes } = one(`SELECT count(*) n,sum(length(CAST(content AS BLOB))) bytes FROM messages ${where}`, ...params)
    check(n <= 10000 && bytes <= 8 * 1024 * 1024, '导出上限为 1 万条或 8 MiB 正文，请缩小日期范围', 413)
    return all(`SELECT ${columns} FROM messages ${where} ${ordered}`, ...params)
  }
  function getMessage(id) {
    const row = one(`SELECT ${columns} FROM messages WHERE id=?`, id)
    check(row, '短信已删除或不存在', 404)
    return row
  }
  function editMessage(id, data) {
    let result
    if (data === null) result = run('DELETE FROM messages WHERE id=?', id)
    else {
      const keys = ['isRead', 'starred'].filter(k => k in data)
      check(keys.length && keys.every(k => typeof data[k] === 'boolean'))
      result = run(`UPDATE messages SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`, ...keys.map(k => +data[k]), id)
    }
    check(result.changes, '短信不存在', 404)
    changed()
    return { ok: true }
  }
  function readAll(f) {
    check(f && Object.keys(f).every(k => ['deviceId', 'sim', 'category', 'from', 'to', 'q', 'unread', 'starred', 'limit', 'offset'].includes(k)), '筛选参数无效')
    const { where, params } = filters(f)
    const { changes } = run(`UPDATE messages SET isRead=1 ${where} AND isRead=0`, ...params)
    changed()
    return { ok: true, changes }
  }
  function stats(f, ai = false) {
    const { where, params } = filters(f, ai)
    const counts = Object.fromEntries(categories.map(k => [k, 0]))
    for (const r of all(`SELECT category,count(*) n FROM messages ${where} GROUP BY category`, ...params)) counts[r.category] = r.n
    const day = new Date()
    const today = day.setHours(0, 0, 0, 0), end = day.setDate(day.getDate() + 1)
    return { ...one(`SELECT count(*) total,count(*) FILTER(WHERE receivedAt>=? AND receivedAt<?) today,
      count(*) FILTER(WHERE isRead=0) unread,count(*) FILTER(WHERE starred=1) starred FROM messages ${where}`, today, end, ...params),
    parcels: counts.parcel, categories: counts, timezone: config.timezone }
  }
  function devices(ai = false) {
    return all(`SELECT d.id,d.name,d.enabled,d.lastSeen,d.mapping,count(m.id) count
      FROM devices d LEFT JOIN messages m ON d.id=m.deviceId GROUP BY d.id ORDER BY d.id`).map(row => ai
      ? { id: mcpOriginal ? row.id : safeLabel(row.id), name: mcpOriginal ? row.name : safeLabel(row.name), enabled: !!row.enabled, count: row.count, lastSeen: row.lastSeen }
      : { ...row, enabled: !!row.enabled, mapping: JSON.parse(row.mapping) })
  }
  function cards(f, ai = false) {
    // Pick each metric independently: a later data-only notice must not erase the balance.
    const { where, params } = filters(f, ai)
    const rows = all(`WITH selected AS (SELECT id,deviceId,sim,receivedAt,balance,dataMB FROM messages ${where}),
      ranks AS (SELECT *,row_number() OVER (PARTITION BY deviceId,sim ORDER BY balance IS NULL, receivedAt DESC,id DESC) b,
      row_number() OVER (PARTITION BY deviceId,sim ORDER BY dataMB IS NULL, receivedAt DESC,id DESC) t FROM selected)
      SELECT deviceId,sim,max(receivedAt) lastSeen,count(*) count,
      max(balance) FILTER(WHERE b=1) balance, max(receivedAt) FILTER(WHERE b=1 AND balance IS NOT NULL) balanceAt,
      max(dataMB) FILTER(WHERE t=1) dataMB, max(receivedAt) FILTER(WHERE t=1 AND dataMB IS NOT NULL) dataAt
      FROM ranks GROUP BY deviceId,sim ORDER BY lastSeen DESC,deviceId,sim`, ...params)
    return ai ? rows.map(r => ({ ...r, deviceId: safeLabel(r.deviceId), sim: safeLabel(r.sim) })) : rows
  }
  function summary() {
    return { ...stats({}), devices: devices(), cards: cards({}), settings, rules, mcpOriginal, notify: notifier.status(),
      recentParcels: list({ category: 'parcel', limit: 6 }).items }
  }
  function query(tool, f) {
    switch (tool) {
      case 'sms_devices': return { devices: devices(true), cards: cards({}, !mcpOriginal) }
      case 'sms_statistics': return stats(f, !mcpOriginal)
      case 'sms_balance': {
        const items = cards(f, !mcpOriginal), start = integer(f.offset ?? 0, Number.MAX_SAFE_INTEGER, 0)
        return { total: items.length, items: items.slice(start, start + integer(f.limit ?? 30, 50)), timezone: config.timezone }
      }
      case 'sms_read': {
        const row = one(`SELECT ${columns} FROM messages WHERE id=?`, integer(f.id))
        check(row, '短信不存在', 404)
        return mcpOriginal ? row : safeMessage(row)
      }
      case 'sms_search': check(f.q?.trim(), '必须指定搜索词'); return list(f, true)
      case 'sms_list': return list(f, true)
      case 'sms_unread': return list({ ...f, unread: '1' }, true)
      case 'sms_parcels': return list({ ...f, category: 'parcel' }, true)
      default: check(false, '不存在该查询', 404)
    }
  }
  return { db, device, getDevice, accept, list, summary, query, getMessage, editMessage, readAll, saveSettings, saveRules, exportRows, notifyStatus: notifier.status,
    tick: () => notifier.tick(settings), async close() { await notifier.close(); db.close() } }
}
