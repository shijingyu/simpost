import { randomUUID, createHash } from 'node:crypto'
import { lookup } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { isIPv4 } from 'node:net'
import { destination, payload, readReceipt } from './push-providers.js'
import { slot } from './slots.js'

const retry = [10000, 60000, 300000]
const maxChannels = 16
const defaultName = '默认通道'
const defaults = { enabled: false, url: '', headerName: '', headerValue: '' }
const wecomHook = /^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[a-zA-Z0-9_-]{1,256}$/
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

function label(value, field) {
  requireValid(typeof value === 'string' && value.length <= 64 && value.isWellFormed() &&
    !/[\p{Cc}\p{Cf}]/u.test(value), `${field}不能包含控制字符或超过 64 个字符`)
  return value.trim()
}

function settings(data, before = defaults) {
  const { type = before.type ?? 'webhook', enabled, url = before.url } = data
  requireValid(['webhook', 'wecom', 'pushplus', 'feishu'].includes(type) && (!before.type || type === before.type), '请选择有效的通道类型，已保存的通道不能切换类型')
  requireValid(typeof enabled === 'boolean', '请检查通道开关')
  const reject = keys => requireValid(keys.every(key => data[key] === undefined), '请只填写当前通道类型的设置')
  if (type !== 'webhook') reject(['headerName', 'headerValue'])
  if (type !== 'feishu') reject(['secret', 'keyword'])
  if (type !== 'pushplus') reject(['token', 'topic'])
  if (type === 'wecom') {
    requireValid(typeof url === 'string' && wecomHook.test(url), '请填写企业微信群机器人的完整 HTTPS Webhook 地址，包含 key')
    return { type, enabled, url }
  }
  if (type === 'pushplus') {
    reject(['url'])
    const { token = before.token, topic = before.topic ?? '' } = data
    requireValid(typeof token === 'string' && /^[!-~]{1,512}$/.test(token), '请填写有效的 PushPlus Token')
    return { type, enabled, token, topic: label(topic, '群组编码') }
  }
  if (type === 'feishu') {
    requireValid(typeof url === 'string' && /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[a-zA-Z0-9_-]{1,256}$/.test(url), '请填写飞书群自定义机器人的 HTTPS Webhook 地址')
    const { secret = url === before.url ? before.secret : '', keyword = before.keyword ?? '' } = data
    requireValid(typeof secret === 'string' && /^[!-~]{0,512}$/.test(secret), '请检查飞书签名密钥')
    return { type, enabled, url, secret, keyword: label(keyword, '机器人关键词') }
  }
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
  return { type, enabled, url, headerName: value ? name : '', headerValue: value }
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
  const url = endpoint(destination(target))
  const message = payload(target, data)
  if (target.type === 'wecom' && Buffer.byteLength(message.text.content) > 2048) {
    return Promise.resolve({ ok: false, statusCode: null, error: '消息超过企业微信 2048 字节限制，未发送', permanent: true })
  }
  const body = Buffer.from(JSON.stringify(message))
  if (target.type === 'feishu' && body.length > 20 * 1024) {
    return Promise.resolve({ ok: false, statusCode: null, error: '消息超过飞书 20 KB 限制，未发送', permanent: true })
  }
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length }
  if (target.headerValue) headers[target.headerName] = target.headerValue
  const client = url.protocol === 'https:' ? https : http
  const failed = { ok: false, statusCode: null, error: '无法连接，请检查地址、网络和证书' }
  return new Promise(resolve => {
    let timer
    function finish(result) {
      if (timer) clearTimeout(timer)
      timer = null
      resolve(result)
    }
    const req = client.request(url, { method: 'POST', headers, agent: false, signal, lookup: resolveHost,
      family: 4, rejectUnauthorized: true, minVersion: 'TLSv1.2' }, res => {
      const statusCode = res.statusCode, ok = statusCode >= 200 && statusCode < 300
      if (ok && target.type !== 'webhook') return readReceipt(target.type, res, finish)
      finish({ ok, statusCode, error: ok ? null : `HTTP ${statusCode}` })
      res.destroy()
    })
    req.on('error', () => finish(failed))
    timer = setTimeout(() => {
      timer = null
      resolve({ ok: false, statusCode: null, error: '请求超时（5 秒）' })
      req.destroy()
    }, 5000)
    req.on('close', () => finish(failed))
    req.end(body)
  }).catch(() => failed)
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

// v0.11 had one row per message. Keep each attempt, ID, and due time, but make
// room for independent deliveries of the same event to multiple destinations.
function prepareQueue(db) {
  const schema = `CREATE TABLE IF NOT EXISTS push_queue(
    messageId INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    eventId TEXT NOT NULL, audience TEXT NOT NULL, phone TEXT NOT NULL, received TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
    nextAt INTEGER NOT NULL, lastAt INTEGER NOT NULL DEFAULT 0, code INTEGER, error TEXT,
    PRIMARY KEY(messageId,audience), UNIQUE(audience,eventId))`
  db.exec('BEGIN IMMEDIATE')
  try {
    const legacy = db.prepare('PRAGMA table_info(push_queue)').all().some(c => c.name === 'audience' && !c.pk)
    if (legacy) db.exec('ALTER TABLE push_queue RENAME TO push_queue_v11')
    db.exec(schema)
    if (legacy) db.exec('INSERT INTO push_queue SELECT * FROM push_queue_v11; DROP TABLE push_queue_v11')
    db.exec(`CREATE INDEX IF NOT EXISTS push_due ON push_queue(audience,state,nextAt,messageId);
      CREATE INDEX IF NOT EXISTS push_last ON push_queue(audience,lastAt,messageId); COMMIT`)
  } catch (e) { db.exec('ROLLBACK'); throw e }
}

function channelName(name) {
  requireValid(typeof name === 'string' && name.trim() && name.trim().length <= 40 && name.isWellFormed() &&
    !/[\p{Cc}\p{Cf}]/u.test(name), '请填写 1–40 字的通道名称')
  return name.trim()
}

function validateList(list) {
  requireValid(list.length <= maxChannels, `最多可配置 ${maxChannels} 个通道`)
  const distinct = key => new Set(list.map(key)).size === list.length
  requireValid(distinct(c => c.id) && distinct(c => c.name.toLowerCase()), '通道名称重复', 409)
  requireValid(distinct(c => c.type === 'pushplus' ? JSON.stringify([c.token, c.topic]) : endpoint(c.url).href), '该接收目标已有通道', 409)
}

// No config write on upgrade. Preserve the old destination fingerprint until
// that channel's delivery settings actually change, even when other channels edit.
function loadChannels(initial, revision) {
  if (initial?.channels === undefined) {
    const config = settings(initial ?? defaults, defaults)
    requireValid(config.type === 'webhook', '单地址旧配置仅支持通用 Webhook')
    return config.url ? [{ id: 'default', name: defaultName, revision, ...config }] : []
  }
  requireValid(Array.isArray(initial.channels), 'Webhook 通道设置无效')
  const list = initial.channels.map(c => {
    requireValid(typeof c?.id === 'string' && /^[\w-]{1,64}$/.test(c.id) && typeof c.revision === 'string' && c.revision,
      'Webhook 通道标识无效')
    return { id: c.id, name: channelName(c.name), revision: c.revision, ...settings(c, defaults) }
  })
  validateList(list)
  return list
}

function audience(c) {
  // Preserve v0.11 and v0.12 queue keys exactly, including missing type.
  const key = c.type === 'webhook' ? [c.revision, c.url, c.headerName] : c.type === 'pushplus' ?
    [c.revision, c.type, c.token, c.topic] : [c.revision, c.type, c.url, c.keyword]
  return createHash('sha256').update(JSON.stringify(key)).digest('hex')
}

function publicFields(c) {
  if (c.type === 'wecom') return {}
  if (c.type === 'pushplus') return { tokenSet: !!c.token, topic: c.topic }
  if (c.type === 'feishu') return { secretSet: !!c.secret, keyword: c.keyword }
  return { headerName: c.headerName, headerSet: !!c.headerValue }
}

export function createPush({ db, initial, timezone = 'Asia/Shanghai', persist, changed, send = post }) {
  const iso = makeClock(timezone)
  let revision = initial?.revision || randomUUID(), started = false
  let channels = loadChannels(initial, revision)
  const workers = new Map()
  prepareQueue(db)
  const insert = db.prepare(`INSERT INTO push_queue(messageId,eventId,audience,phone,received,nextAt)
    VALUES (?,?,?,coalesce((SELECT phone FROM device_sims WHERE deviceId=? AND sim=?),''),?,?)`)
  const next = db.prepare("SELECT messageId,nextAt FROM push_queue WHERE audience=? AND state='pending' ORDER BY nextAt,messageId LIMIT 1")
  const get = db.prepare(`SELECT q.eventId AS id,m.deviceId AS device,m.sim,m.sender,m.content,q.phone,q.received,q.attempts
    FROM push_queue q JOIN messages m ON m.id=q.messageId JOIN devices d ON d.id=m.deviceId
    WHERE q.messageId=? AND q.audience=? AND d.enabled=1`)
  const finish = db.prepare(`UPDATE push_queue SET state=?,lastAt=?,nextAt=?,code=?,error=?,
    phone=CASE WHEN ?='pending' THEN phone ELSE '' END WHERE messageId=? AND audience=?`)
  const counts = db.prepare('SELECT state,count(*) n FROM push_queue WHERE audience=? GROUP BY state')
  const latest = db.prepare('SELECT lastAt,code,error FROM push_queue WHERE audience=? AND lastAt>0 ORDER BY lastAt DESC,messageId DESC LIMIT 1')

  function worker(config) {
    return { config, target: audience(config), controller: new AbortController() }
  }
  for (const c of channels) workers.set(c.id, worker(c))

  function enqueue(id, device, sim, receivedAt) {
    let eventId, received
    for (const { config, target } of workers.values()) {
      if (config.enabled) insert.run(id, eventId ??= randomUUID(), target, device, sim, received ??= iso(receivedAt), Date.now())
    }
  }
  function channelStatus(target) {
    const totals = Object.fromEntries(counts.all(target).map(r => [r.state, r.n]))
    const last = latest.get(target)
    return { pending: (totals.pending ?? 0) + (totals.sending ?? 0), sent: totals.sent ?? 0, failed: totals.failed ?? 0,
      lastAt: last?.lastAt ?? 0, lastCode: last?.code ?? null, lastError: last?.error ?? null }
  }
  function status() {
    const result = { pending: 0, sent: 0, failed: 0, lastAt: 0, lastCode: null, lastError: null, channels: [] }
    for (const { config, target } of workers.values()) {
      const s = channelStatus(target)
      result.channels.push({ id: config.id, ...s })
      result.pending += s.pending; result.sent += s.sent; result.failed += s.failed
      if (s.lastAt > result.lastAt) {
        result.lastAt = s.lastAt; result.lastCode = s.lastCode; result.lastError = s.lastError
      }
    }
    return result
  }
  function view() {
    const stats = status()
    const list = channels.map(c => ({ id: c.id, name: c.name, enabled: c.enabled, configured: true,
      type: c.type, origin: endpoint(destination(c)).origin, ...publicFields(c),
      status: stats.channels.find(s => s.id === c.id) }))
    // Old single-destination clients can still operate on zero or one channel.
    const single = list.length === 1 && list[0].type === 'webhook' ? list[0] : { enabled: false, configured: false, origin: '', headerName: '', headerSet: false }
    return { ...single, revision, maxChannels, channels: list, status: stats }
  }

  async function deliver({ config, target, controller }, messageId) {
    const m = get.get(messageId, target)
    if (!m) return db.prepare('DELETE FROM push_queue WHERE messageId=? AND audience=?').run(messageId, target)
    const delay = retry[m.attempts] || 0
    // Reserve the attempt before I/O so interruption cannot restart the retry budget.
    db.prepare("UPDATE push_queue SET state='sending',attempts=attempts+1,nextAt=? WHERE messageId=? AND audience=?")
      .run(Date.now() + delay, messageId, target)
    const { signal } = controller
    const result = await send(config, { event: 'sms.received', id: m.id, device: m.device, sim_slot: slot(m.sim),
      from: m.sender, to: m.phone, content: m.content, received_at: m.received }, signal)
    if (signal.aborted) return
    const state = result.ok ? 'sent' : delay && !result.permanent ? 'pending' : 'failed'
    const now = Date.now()
    finish.run(state, now, now + delay, result.statusCode, result.error, state, messageId, target)
    changed()
  }
  function schedule(w) {
    if (!started || !w.config.enabled || w.running || w.controller.signal.aborted) return
    if (w.timer) clearTimeout(w.timer)
    const job = next.get(w.target)
    if (!job) { w.timer = null; return }
    w.timer = setTimeout(() => {
      w.timer = null
      w.running = deliver(w, job.messageId).catch(() => console.error('Webhook 投递异常')).finally(() => {
        w.running = null
        schedule(w)
      })
    }, Math.min(2147483647, Math.max(0, job.nextAt - Date.now())))
    w.timer.unref()
  }
  function wake() {
    for (const w of workers.values()) schedule(w)
  }
  function start() {
    const active = channels.filter(c => c.enabled).map(audience)
    db.prepare(`DELETE FROM push_queue WHERE audience NOT IN (${active.map(() => '?').join(',')})`).run(...active)
    db.prepare(`UPDATE push_queue SET state=CASE WHEN attempts>=4 THEN 'failed' ELSE 'pending' END,
      error='上次请求中断',lastAt=?,code=NULL WHERE state='sending'`).run(Date.now())
    started = true
    wake()
  }
  function stop(w) {
    if (w.timer) clearTimeout(w.timer)
    w.controller.abort()
  }
  function save(old, next) {
    const list = old ? channels.flatMap(c => c !== old ? [c] : next ? [next] : []) : [...channels, next]
    validateList(list)
    const version = randomUUID()
    persist({ httpPush: { revision: version, channels: list } })
    revision = version
    channels = list
    const w = old && workers.get(old.id)
    if (w && old.revision === next?.revision) {
      // A display-only rename must not abort a test, cancel retries or change IDs.
      w.config = next
    } else {
      if (w) { stop(w); if (!next) workers.delete(old.id) }
      if (next) workers.set(next.id, worker(next))
      if (w) db.prepare('DELETE FROM push_queue WHERE audience=?').run(w.target)
    }
    changed()
    return view()
  }
  async function api(path, method, data) {
    if (path === '/api/push' && method === 'GET') return view()
    const test = path === '/api/push/test' && method === 'POST'
    requireValid(test || (path === '/api/push' && ['POST', 'PUT', 'DELETE'].includes(method)), '未找到接口', 404)
    requireValid(data.revision === revision, 'Webhook 设置已变更，请刷新后重试', 409)
    const create = !test && method === 'POST'
    const legacy = data.id === undefined && (test || method === 'PUT')
    requireValid(!legacy || (!channels.length || (channels.length === 1 && channels[0].type === 'webhook')), '请选择 Webhook 通道，请刷新页面后重试', 409)
    requireValid(!legacy || data.type === undefined || data.type === 'webhook', '请通过添加通道创建新类型')
    const old = create ? null : legacy ? channels[0] : channels.find(c => c.id === data.id)
    requireValid(create || old || (legacy && !test), 'Webhook 通道不存在', 404)
    if (test) {
      requireValid(!/^http:/i.test(old.url) || data.confirmPlain === true, '请确认 HTTP 明文风险')
      const w = workers.get(old.id)
      requireValid(!w.testing, '该通道正在测试推送', 409)
      w.testing = send(old, { event: 'sms.received', id: randomUUID(), device: 'simpost-test', sim_slot: 1,
        from: '10690000', to: '13800000000', content: '【简信】这是一条 Webhook 测试短信。', received_at: iso(Date.now()) }, w.controller.signal)
      try {
        const { ok, statusCode, error } = await w.testing
        return { ok, statusCode, error }
      } finally { w.testing = null }
    }
    requireValid(persist, '当前服务不支持保存设置', 409)
    if (method === 'DELETE' || (legacy && data.url === '' && data.enabled === false)) return old ? save(old, null) : view()
    const name = channelName(data.name === undefined ? (old?.name ?? (legacy ? defaultName : '')) : data.name)
    const config = settings(data, old ?? defaults)
    requireValid(destination(config), '请先填写 Webhook URL')
    if (config.type === 'webhook' && config.url !== old?.url) {
      requireValid(!wecomHook.test(config.url), '这是企业微信群机器人地址，请在「企业微信群机器人」中添加')
    }
    if (config.type === 'wecom') {
      requireValid(!channels.some(c => c.type === 'webhook' && c.url === config.url),
        '此地址已保存在「Webhook 推送」。请先核对并删除对应旧通道，或使用新的机器人地址。', 409)
    }
    requireValid(!config.enabled || data.confirmContent === true, '请确认允许推送所有新短信原文')
    requireValid(!config.enabled || !/^http:/i.test(config.url) || data.confirmPlain === true, '请确认 HTTP 明文风险')
    const unchanged = old && Object.keys(config).every(k => config[k] === old[k])
    if (unchanged && old.name === name) return view()
    return save(old, { id: old?.id ?? randomUUID(), name, revision: unchanged ? old.revision : randomUUID(), ...config })
  }
  async function close() {
    started = false
    const pending = []
    for (const w of workers.values()) { stop(w); pending.push(w.running, w.testing) }
    await Promise.allSettled(pending)
  }
  return { api, start, enqueue, wake, status, close }
}
