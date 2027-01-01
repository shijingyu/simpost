import { randomUUID, createHash } from 'node:crypto'
import { lookup } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { isIPv4 } from 'node:net'

const retry = [10000, 60000, 300000]
const defaults = { enabled: false, url: '', headerName: '', headerValue: '' }
const reserved = /^(?:host|connection|keep-alive|content-.*|transfer-encoding|te|trailer|upgrade|expect|proxy-.*|forwarded|x-forwarded-.*|cookie|origin|referer|via|constructor|prototype)$/i

function requireValid(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status })
}

function local(ip) {
  return ip === '127.0.0.1' || /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip)
}

function permitted(ip) {
  const [a, b] = ip.split('.').map(Number)
  return isIPv4(ip) && (local(ip) || (a > 0 && a < 224 && a !== 127 && !(a === 169 && b === 254) &&
    !(a === 100 && b >= 64 && b <= 127)))
}

function endpoint(value) {
  const match = typeof value === 'string' && value.length <= 2048 &&
    /^https?:\/\/([a-z0-9.-]+)(?::[1-9]\d{0,4})?(?:[/?][^#]*)?$/i.exec(value)
  const url = match && URL.parse(value)
  requireValid(url && url.hostname === match[1].toLowerCase() && !/[\x00-\x20\x7f\\]|%(?:00|0a|0d)/i.test(value) &&
    !url.pathname.startsWith('/api/webhook/sms'), '请填写有效的 Webhook URL，不含用户信息、片段或简信收件路径')
  const host = url.hostname
  if (isIPv4(host)) requireValid(permitted(host), '不支持此目标地址')
  if (url.protocol === 'http:') {
    requireValid(host === 'localhost' || (isIPv4(host) && local(host)), '公网请使用 HTTPS，HTTP 仅支持本机或私有 IPv4')
  }
  return url
}

function settings(data, before) {
  const { enabled, url = before.url } = data
  requireValid(typeof enabled === 'boolean' && typeof url === 'string', '请检查 Webhook 设置')
  if (url) endpoint(url)
  else requireValid(!enabled, '请先填写 Webhook URL')
  const name = data.headerName ?? before.headerName
  const keep = url && url === before.url && name === before.headerName
  const value = data.headerValue === undefined ? (keep ? before.headerValue : '') : data.headerValue
  if (value !== '') {
    requireValid(url && typeof name === 'string' && /^[a-zA-Z][\w-]{0,63}$/.test(name) && !reserved.test(name), '请检查自定义请求头名称')
    requireValid(typeof value === 'string' && /^[ -~]{1,1024}$/.test(value) && value.trim() === value, '请求头值须为可见 ASCII 字符，不能包含换行或首尾空格')
  }
  return { enabled, url, headerName: value ? name : '', headerValue: value }
}

// Validate the address actually used for the socket. Never follow redirects, inherit
// a proxy or expose a response body (which might echo credentials or the SMS).
function resolveHost(host, options, done) {
  if (host === 'localhost') return done(null, '127.0.0.1', 4)
  lookup(host, { family: 4 }, (error, ip) => {
    if (error || !permitted(ip)) return done(new Error('unavailable'))
    done(null, ip, 4)
  })
}

function post(target, data, signal) {
  const url = endpoint(target.url)
  const body = Buffer.from(JSON.stringify(data))
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length }
  if (target.headerValue) headers[target.headerName] = target.headerValue
  const client = url.protocol === 'https:' ? https : http
  const failed = { ok: false, statusCode: null, error: '无法连接，请检查地址、网络和证书' }
  return new Promise(resolve => {
    const req = client.request(url, { method: 'POST', headers, agent: false, signal, lookup: resolveHost,
      family: 4, rejectUnauthorized: true, minVersion: 'TLSv1.2' }, res => {
      const statusCode = res.statusCode, ok = statusCode >= 200 && statusCode < 300
      resolve({ ok, statusCode, error: ok ? null : `HTTP ${statusCode}` })
      res.destroy()
    })
    req.on('error', () => resolve(failed))
    const timer = setTimeout(() => {
      resolve({ ok: false, statusCode: null, error: '请求超时（5 秒）' })
      req.destroy()
    }, 5000)
    req.on('close', () => { clearTimeout(timer); resolve(failed) })
    req.end(body)
  }).catch(() => failed)
}

function slot(sim) {
  const n = /^(?:(?:sim|slot|卡槽|卡)[ _-]?)?(\d{1,6})$/i.exec(sim)
  return n ? Number(n[1]) : sim
}

function makeClock(timeZone) {
  const clock = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'longOffset' })
  return ms => {
    const p = Object.fromEntries(clock.formatToParts(ms).map(x => [x.type, x.value]))
    const fraction = ms % 1000 ? '.' + String(ms % 1000).padStart(3, '0') : ''
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${fraction}${p.timeZoneName.slice(3) || '+00:00'}`
  }
}

export function createPush({ db, initial, timezone = 'Asia/Shanghai', persist, changed, send = post }) {
  const iso = makeClock(timezone)
  let config = settings(initial ?? defaults, defaults)
  let revision = initial?.revision || randomUUID()
  // A manual destination edit must not redirect a backlog, even if the revision was copied.
  const audience = () => createHash('sha256').update(JSON.stringify([revision, config.url, config.headerName])).digest('hex')
  let target = audience(), controller = new AbortController(), timer, running, testing, started = false
  db.exec(`CREATE TABLE IF NOT EXISTS push_queue(
    messageId INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    eventId TEXT NOT NULL UNIQUE, audience TEXT NOT NULL, phone TEXT NOT NULL, received TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
    nextAt INTEGER NOT NULL, lastAt INTEGER NOT NULL DEFAULT 0, code INTEGER, error TEXT);
    CREATE INDEX IF NOT EXISTS push_due ON push_queue(state,nextAt);
    CREATE INDEX IF NOT EXISTS push_last ON push_queue(lastAt)`)
  const insert = db.prepare(`INSERT INTO push_queue(messageId,eventId,audience,phone,received,nextAt)
    VALUES (?,?,?,coalesce((SELECT phone FROM device_sims WHERE deviceId=? AND sim=?),''),?,?)`)
  const next = db.prepare("SELECT messageId,nextAt FROM push_queue WHERE state='pending' ORDER BY nextAt,messageId LIMIT 1")
  const get = db.prepare(`SELECT q.eventId AS id,m.deviceId AS device,m.sim,m.sender,m.content,q.phone,q.received,q.attempts
    FROM push_queue q JOIN messages m ON m.id=q.messageId JOIN devices d ON d.id=m.deviceId
    WHERE q.messageId=? AND q.audience=? AND d.enabled=1`)
  const finish = db.prepare(`UPDATE push_queue SET state=?,lastAt=?,nextAt=?,code=?,error=?,
    phone=CASE WHEN ?='pending' THEN phone ELSE '' END WHERE messageId=? AND audience=?`)

  function enqueue(id, device, sim, receivedAt) {
    if (config.enabled) insert.run(id, randomUUID(), target, device, sim, iso(receivedAt), Date.now())
  }
  function status() {
    const totals = Object.fromEntries(db.prepare('SELECT state,count(*) n FROM push_queue GROUP BY state').all().map(r => [r.state, r.n]))
    const last = db.prepare('SELECT lastAt,code,error FROM push_queue WHERE lastAt>0 ORDER BY lastAt DESC,messageId DESC LIMIT 1').get()
    return { pending: (totals.pending ?? 0) + (totals.sending ?? 0), sent: totals.sent ?? 0, failed: totals.failed ?? 0,
      lastAt: last?.lastAt ?? 0, lastCode: last?.code ?? null, lastError: last?.error ?? null }
  }
  function view() {
    return { revision, enabled: config.enabled, configured: !!config.url, origin: config.url ? endpoint(config.url).origin : '',
      headerName: config.headerName, headerSet: !!config.headerValue, status: status() }
  }

  async function deliver(messageId) {
    const m = get.get(messageId, target)
    if (!m) return db.prepare('DELETE FROM push_queue WHERE messageId=?').run(messageId)
    const delay = retry[m.attempts] || 0
    // Reserve the attempt before I/O so interruption cannot restart the retry budget.
    db.prepare("UPDATE push_queue SET state='sending',attempts=attempts+1,nextAt=? WHERE messageId=?")
      .run(Date.now() + delay, messageId)
    const { signal } = controller
    const result = await send(config, { event: 'sms.received', id: m.id, device: m.device, sim_slot: slot(m.sim),
      from: m.sender, to: m.phone, content: m.content, received_at: m.received }, signal)
    if (signal.aborted) return
    const state = result.ok ? 'sent' : delay ? 'pending' : 'failed'
    const now = Date.now()
    finish.run(state, now, now + delay, result.statusCode, result.error, state, messageId, target)
    changed()
  }
  function wake() {
    if (!started || !config.enabled || running) return
    clearTimeout(timer)
    const job = next.get()
    if (!job) return
    timer = setTimeout(() => {
      running = deliver(job.messageId).catch(() => console.error('Webhook 投递异常')).finally(() => {
        running = null
        wake()
      })
    }, Math.min(2147483647, Math.max(0, job.nextAt - Date.now())))
    timer.unref()
  }
  function start() {
    db.prepare('DELETE FROM push_queue WHERE audience<>?').run(config.enabled ? target : '')
    db.prepare(`UPDATE push_queue SET state=CASE WHEN attempts>=4 THEN 'failed' ELSE 'pending' END,
      error='上次请求中断',lastAt=?,code=NULL WHERE state='sending'`).run(Date.now())
    started = true
    wake()
  }
  async function api(path, method, data) {
    if (path === '/api/push' && method === 'GET') return view()
    const test = path === '/api/push/test' && method === 'POST'
    requireValid(test || (path === '/api/push' && method === 'PUT'), '未找到接口', 404)
    requireValid(data.revision === revision, 'Webhook 设置已变更，请刷新后重试', 409)
    const next = test ? config : settings(data, config)
    if ((test || next.enabled) && /^http:/i.test(next.url)) requireValid(data.confirmPlain === true, '请确认 HTTP 明文风险')
    if (test) {
      requireValid(next.url, '请先保存 Webhook URL')
      requireValid(!testing, '正在测试推送', 409)
      testing = send(next, { event: 'sms.received', id: randomUUID(), device: 'simpost-test', sim_slot: 1,
        from: '10690000', to: '13800000000', content: '【简信】这是一条 Webhook 测试短信。', received_at: iso(Date.now()) }, controller.signal)
      try { return await testing } finally { testing = null }
    }
    requireValid(persist, '当前服务不支持保存设置', 409)
    requireValid(!next.enabled || data.confirmContent === true, '请确认允许推送所有新短信原文')
    if (JSON.stringify(next) === JSON.stringify(config)) return view()
    const id = randomUUID()
    persist({ httpPush: { ...next, revision: id } })
    clearTimeout(timer)
    controller.abort()
    controller = new AbortController()
    config = next
    revision = id
    target = audience()
    db.exec('DELETE FROM push_queue')
    changed()
    return view()
  }
  async function close() {
    started = false
    clearTimeout(timer)
    controller.abort()
    await Promise.allSettled([running, testing])
  }
  return { api, start, enqueue, wake, status, close }
}
