import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { chmodSync, lstatSync } from 'node:fs'
import { check } from './store.js'
import { validateGateway, previewGateway, deliverGateway } from './gateway.js'

const minute = 60000, day = 86400000
const hash = input => createHash('sha256').update(input).digest('hex')
const short = (s, max) => typeof s === 'string' && s.trim() && s.length <= max && !/[\x00-\x1f\x7f]/.test(s)
const masked = s => s.length > 7 ? `${s.slice(0, 3)}****${s.slice(-4)}` : `***${s.slice(-2)}`
function number(value, sender = false) {
  check(short(value, 48), '请填写有效号码')
  const digits = value.replace(/[ -]/g, '')
  if (sender) {
    const from = digits.replace(/^\+86/, '')
    check(/^1[3-9]\d{9}$/.test(from), '发件号码应为 11 位大陆手机号')
    return from
  }
  check(/^\+?\d{3,20}$/.test(digits), '收件号码应为 3–20 位数字，可带 +')
  return digits
}

function message({ from, to, text, requestId }) {
  check(typeof text === 'string' && text.trim() && text.length <= 500 && !text.includes('\0') && text.isWellFormed(), '短信正文需为 1–500 个字符')
  check(typeof requestId === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(requestId), '请求编号无效')
  return { from: number(from, true), to: number(to), text, requestId }
}

function gateway(input) {
  check(input && short(input.slot, 32), '请填写卡槽标识')
  const { url, auth, template, success } = input
  const route = { from: number(input.from, true), slot: input.slot.trim(), url, auth, template, success }
  validateGateway(route)
  return route
}

function settings(data, previous = []) {
  check(data && typeof data.enabled === 'boolean' && Array.isArray(data.routes) && data.routes.length <= 16, '最多配置 16 条发送线路')
  const routes = data.routes.map(input => {
    const route = gateway(input)
    check(short(input.name, 48) && typeof input.enabled === 'boolean', '请检查线路名称和开关')
    const old = previous.find(r => r.id === input.id)
    check(!input.id || old, '线路已变更，请刷新', 409)
    let key = ''
    if (route.auth !== 'none') {
      if (input.key === undefined) {
        check(old && old.url === route.url && old.auth === route.auth, '更换地址或鉴权方式后请重新填写密钥')
        key = old.key
      } else key = input.key
      check(typeof key === 'string' && /^[!-~]{1,512}$/.test(key), '请填写有效网关密钥（1–512 位可打印 ASCII，不含空格）')
    }
    return { ...route, id: old?.id || randomUUID(), name: input.name.trim(), enabled: input.enabled, key }
  })
  check(new Set(routes.map(r => r.id)).size === routes.length && new Set(routes.map(r => r.from)).size === routes.length,
    '同一发件号码只能绑定一条线路')
  return { enabled: data.enabled, routes }
}

function demoSettings() {
  return settings({ enabled: false, routes: [{ enabled: true, name: '示例网关', from: '13800000000', slot: 'SIM1',
    url: 'http://192.168.1.20:8080/sms/send', auth: 'none', success: 'ok',
    template: JSON.stringify({ from: '{{from}}', to: '{{to}}', text: '{{text}}', slot: '{{slot}}' }, null, 2) }] })
}

// Journal the attempt BEFORE any network I/O. No SMS text, credentials or
// unmasked numbers go into the journal; it is not part of inbox exports.
function openJournal(filename) {
  const stat = lstatSync(filename, { throwIfNoEntry: false })
  if (stat) check(stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077), '请检查发送记录文件权限', 409)
  const db = new DatabaseSync(filename)
  chmodSync(filename, 0o600)
  db.exec(`PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS attempts(id TEXT PRIMARY KEY, at INTEGER NOT NULL, source TEXT NOT NULL,
      sender TEXT NOT NULL, recipient TEXT NOT NULL, slot TEXT NOT NULL, fingerprint TEXT NOT NULL,
      status TEXT NOT NULL, detail TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS requests(request TEXT PRIMARY KEY, attempt TEXT NOT NULL);
    UPDATE attempts SET status='unknown', detail='发送时服务中断，请先核实，勿自动重发' WHERE status='pending';`)
  const one = (sql, ...values) => db.prepare(sql).get(...values)
  const run = (sql, ...values) => db.prepare(sql).run(...values)
  function reserve(route, { from, to, text, requestId }) {
    const now = Date.now(), source = hash(from), request = hash(requestId)
    const fingerprint = hash(JSON.stringify([from, to, text]))
    run('DELETE FROM attempts WHERE at < ?', now - 7 * day)
    run('DELETE FROM requests WHERE attempt NOT IN (SELECT id FROM attempts)')
    const prior = one('SELECT id,status,fingerprint FROM attempts JOIN requests ON id=attempt WHERE request=?', request)
    check(!prior || prior.fingerprint === fingerprint, '同一请求编号不能用于不同内容', 409)
    const same = prior || one('SELECT id,status FROM attempts WHERE fingerprint=? AND at>? ORDER BY at DESC LIMIT 1', fingerprint, now - minute)
    if (same) {
      if (!prior) {
        check(one('SELECT COUNT(*) n FROM requests WHERE attempt=?', same.id).n < 32, '重复请求过多', 429)
        run('INSERT INTO requests VALUES(?,?)', request, same.id)
      }
      return { id: same.id, status: same.status, duplicate: true }
    }
    const counts = one(`SELECT COUNT(*) AS total, SUM(source=?) AS perDay, SUM(source=? AND at>?) AS perMinute
      FROM attempts WHERE at>?`, source, source, now - minute, now - day)
    check(counts.total < 60 && counts.perDay < 30 && counts.perMinute < 5, '超过发送限额', 429)
    const id = randomUUID()
    db.exec('BEGIN IMMEDIATE')
    try {
      run(`INSERT INTO attempts VALUES(?,?,?,?,?,?,?,'pending','正在请求网关')`, id, now, source, masked(from), masked(to), route.slot, fingerprint)
      run('INSERT INTO requests VALUES(?,?)', request, id)
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    return { id, duplicate: false }
  }
  return { reserve,
    finish: (id, status, detail) => run('UPDATE attempts SET status=?,detail=? WHERE id=?', status, detail, id),
    logs: () => db.prepare('SELECT id,at,sender AS "from",recipient AS "to",slot,status,detail FROM attempts ORDER BY at DESC,rowid DESC LIMIT 100').all(),
    close: () => db.close() }
}

export function createSender({ filename, initial, persist, demo = false }) {
  let config = demo ? demoSettings() : initial ? settings(initial, initial.routes) : { enabled: false, routes: [] }
  let revision = randomUUID(), stopped = false
  const pending = new Set()
  let journal = !demo && lstatSync(filename, { throwIfNoEntry: false }) ? openJournal(filename) : null
  const snapshot = () => ({ enabled: config.enabled, revision,
    routes: config.routes.map(({ key, ...route }) => ({ ...route, keySet: !!key })), logs: journal?.logs() || [] })
  function api(path, method, data) {
    if (path === '/api/send' && method === 'GET') return snapshot()
    if (path === '/api/send/preview' && method === 'POST') {
      const route = gateway(data.route)
      return previewGateway(route, message({ from: route.from, to: data.to, text: data.text, requestId: 'preview-only' }))
    }
    check(path === '/api/send' && method === 'PUT', '此处不提供短信下发', 404)
    check(data.revision === revision, '发送设置已变更，请刷新后重试', 409)
    const next = settings(data, config.routes)
    if (next.enabled) {
      check(data.confirmDirect === true, '请确认开启 MCP 直接发送和资费风险')
      check(next.routes.some(r => r.enabled), '请先启用至少一条线路')
      if (next.routes.some(r => r.enabled && /^http:/i.test(r.url))) check(data.confirmPlain === true, '请确认 HTTP 明文风险')
    }
    if (!demo) {
      check(persist, '未配置可写配置文件', 409)
      persist({ outbound: next })
    }
    config = next
    revision = randomUUID()
    return snapshot()
  }
  async function send(input) {
    check(!demo && !stopped && config.enabled, '未开启 MCP 发送', 403)
    check(Object.keys(input).every(k => ['from', 'to', 'text', 'requestId'].includes(k)), '仅支持号码、正文与请求编号')
    const msg = message(input)
    const route = config.routes.find(r => r.enabled && r.from === msg.from)
    check(route, '此发件号码没有启用的发送线路', 404)
    journal ??= openJournal(filename)
    const attempt = journal.reserve(route, msg)
    if (attempt.duplicate) return attempt
    const task = deliverGateway(route, msg).catch(() => ({ status: 'unknown', detail: '网关结果未知，请核实后再操作' }))
    pending.add(task)
    try {
      const { status, detail } = await task
      journal.finish(attempt.id, status, detail)
      return { ...attempt, status }
    } finally { pending.delete(task) }
  }
  return { api, send, enabled: () => config.enabled, async close() {
    stopped = true
    await Promise.allSettled([...pending])
    journal?.close()
  } }
}
