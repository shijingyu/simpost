import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { randomUUID, X509Certificate } from 'node:crypto'
import { chmodSync, createReadStream, existsSync, lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'
import { backup } from 'node:sqlite'
import { authenticate, configPath, dataDir, network, passwordAuth, privateDir, readConfig } from './config.js'
import { openSessions } from './sessions.js'
import { createSender } from './send.js'
import { check, integer, openStore } from './store.js'
import { createReceiver, configWriter } from './receive.js'
import { csv, xlsx } from './export.js'
import { createDemo } from './demo.js'
import { litePage } from './lite.js'
import { endpoint, mcpHandler, prepareClient } from './mcp-http.js'
import { openClients } from './mcp-clients.js'

const assets = new Map([['/index.html', 'text/html'], ['/style.css', 'text/css'], ['/app.js', 'text/javascript'], ['/mark.svg', 'image/svg+xml']])
assets.set('/fields.js', 'text/javascript')
assets.set('/match-worker.js', 'text/javascript')
assets.set('/receive.js', 'text/javascript')
assets.set('/receive.css', 'text/css')
assets.set('/send.js', 'text/javascript')
assets.set('/send.css', 'text/css')
assets.set('/push.js', 'text/javascript')
assets.set('/push.css', 'text/css')
assets.set('/mcp.js', 'text/javascript')
assets.set('/mcp.css', 'text/css')
assets.set('/lite.css', 'text/css')
assets.set('/lite-copy.js', 'text/javascript')
function json(res, value, code = 200) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(value))
}

function handle(handler) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'")
    try {
      check(/^\/(?![\\/])/.test(req.url), '地址无效')
      const url = new URL(req.url, 'http://localhost')
      const value = await handler(req, res, url, Object.fromEntries(url.searchParams))
      if (!res.headersSent) json(res, value)
    } catch (e) {
      if (res.headersSent) return res.destroy()
      const known = e.status >= 400 && e.status < 500
      if (!known) console.error('请求处理失败', e.code || e.name)
      json(res, { error: known ? e.message : '服务暂时不可用' }, known ? e.status : 500)
      req.resume()
    }
  }
}

async function body(req, limit = 16384, form = false) {
  const media = req.headers['content-type']?.split(';')[0].trim().toLowerCase()
  check(media === (form ? 'application/x-www-form-urlencoded' : 'application/json'), '请求格式错误', 415)
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    check(size <= limit, '请求过大', 413)
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString()
  if (form) return Object.fromEntries(new URLSearchParams(raw))
  let data
  try { data = JSON.parse(raw || '{}') } catch { check(false, 'JSON 格式错误') }
  check(data && typeof data === 'object' && !Array.isArray(data))
  return data
}

// The private state directory is never served as a static file root.
async function prepareSocket(path) {
  if (Buffer.byteLength(path) > 102) throw new Error('数据目录路径过长，无法创建 Unix 套接字')
  if (!existsSync(path)) return
  const stat = lstatSync(path)
  if (!stat.isSocket() || stat.uid !== process.getuid()) throw new Error('拒绝覆盖未知文件')
  const probe = net.createConnection(path)
  try {
    await once(probe, 'connect')
    throw new Error('同一数据目录已有服务在运行')
  } catch (e) {
    if (e.code !== 'ECONNREFUSED' || lstatSync(path).ino !== stat.ino) throw e
    unlinkSync(path)
  } finally { probe.destroy() }
}

export async function start(config, dir = dataDir, file = null) {
  process.env.TZ = config.timezone
  const allowed = network(config.host, config.prefix)
  privateDir(dir)
  const socket = join(dir, 'reader.sock'), sendSocket = join(dir, 'sender.sock')
  await prepareSocket(socket)
  await prepareSocket(sendSocket)
  // Only an explicit operator setting permits plaintext. Never fall back on a TLS failure.
  const httpOnly = config.httpOnly === true
  const tls = httpOnly ? null : { key: readFileSync(config.tls.key), cert: readFileSync(config.tls.cert), minVersion: 'TLSv1.2' }
  const cookie = httpOnly ? 'simpost-http' : '__Secure-simpost'
  const sessionSalt = salt => httpOnly ? 'http:' + salt : salt
  let auth = config.auth
  const persist = file ? configWriter(file, config) : null
  const sessions = openSessions(dir, sessionSalt(auth.salt)), streams = new Map(), limits = new Map(), servers = []
  const { active } = sessions
  let closing = false, busy = false, backingUp = false, interval, notifyTimer, receiver, adminPort, clients
  function flushClients(force) {
    try { clients?.flush(force) } catch { console.error('无法保存 MCP 最近访问记录') }
  }
  function broadcast(heartbeat = false) {
    for (const [res, id] of streams) {
      if (!active(id) || closing) { streams.delete(res); res.end() }
      else if (!res.write(heartbeat ? ': keepalive\n\n' : 'data: changed\n\n')) res.destroy()
    }
  }
  const sender = createSender({ filename: join(dir, 'sender.sqlite'), initial: config.outbound, persist })
  const store = openStore(join(dir, 'inbox.sqlite'), config, broadcast, persist)
  let demo, demoReceiver, demoSender
  function loadDemo() {
    demo = createDemo(config.timezone)
    demoReceiver = createReceiver({ store: demo, demo: true, adminPort: 8088, config: { httpOnly } })
    demoSender = createSender({ demo: true })
  }
  function rate(key, max) {
    const now = Date.now()
    if (!limits.has(key) || limits.get(key).until <= now) limits.set(key, { count: 0, until: now + 60000 })
    check(++limits.get(key).count <= max, '请求频繁，请稍后重试', 429)
  }
  async function download(res) {
    check(!backingUp, '正在备份，请稍后再试', 409)
    backingUp = true
    const file = join(dir, `backup-${randomUUID()}.sqlite`)
    try {
      await backup(store.db, file)
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="simpost.sqlite"' })
      await pipeline(createReadStream(file), res)
    } finally {
      backingUp = false
      if (existsSync(file)) unlinkSync(file)
    }
  }
  async function web(req, res, url, f) {
    const { method, headers, socket: connection } = req
    let { pathname: path } = url
    const ip = connection.remoteAddress
    const origin = new URL(`http${connection.encrypted ? 's' : ''}://${config.host}:${connection.localPort}`)
    check(allowed(ip) && [origin.host, `${config.host}:${connection.localPort}`].includes(headers.host), '地址不允许', 403)
    check(!headers.origin || headers.origin === origin.origin, '拒绝跨源请求', 403)
    if (path.startsWith('/api/webhook/sms')) {
      rate('ingest:' + ip, 120)
      check(receiver && !closing, '服务尚未就绪', 409)
      return receiver.ingest(req, url)
    }
    check(connection.localPort === adminPort && !!connection.encrypted === !httpOnly, '仅提供短信接收', 404)
    const asset = path === '/' ? '/index.html' : path
    if (method === 'GET' && assets.has(asset)) {
      if (asset === '/index.html') res.setHeader('Referrer-Policy', 'same-origin')
      const data = readFileSync(new URL('../public' + asset, import.meta.url))
      res.writeHead(200, { 'Content-Type': assets.get(asset) + '; charset=utf-8' })
      return res.end(data)
    }
    function redirect(location) {
      res.writeHead(303, { Location: location })
      res.end()
    }
    // Keep the session cookie scoped to /api/. External links only get the public login form.
    if (method === 'GET' && (path === '/lite' || path === '/lite/')) return redirect('/api/lite')
    const local = !headers['sec-fetch-site'] || ['same-origin', 'none'].includes(headers['sec-fetch-site'])
    const reader = method === 'GET' && path === '/api/lite'
    check(local || reader, '拒绝跨源请求', 403)
    const sid = headers.cookie?.split(/;\s*/).find(s => s.startsWith(cookie + '='))?.slice(cookie.length + 1)
    const setCookie = (id, age) => res.setHeader('Set-Cookie', `${cookie}=${id}; HttpOnly;${httpOnly ? '' : ' Secure;'} SameSite=Strict; Path=/api/; Max-Age=${age}`)
    if (reader || (method === 'POST' && path === '/api/lite')) {
      let form
      if (!reader) {
        check(headers.origin === origin.origin, '表单来源不正确', 403)
        form = await body(req, 32768, true)
        if (!active(sid) || closing) return redirect('/api/lite')
        if (form.op === 'logout') {
          sessions.revoke(sid); setCookie('', 0); broadcast(true)
          return redirect('/api/lite')
        }
        if (form.op === 'guide' || form.op === 'restore') rate('webhook-key:' + ip, 90)
      }
      const page = litePage(local && active(sid) ? store : null, f, form, config.host, httpOnly, receiver?.transport())
      if (!page) return redirect('/api/lite?saved=1')
      res.writeHead(page.status, { 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'same-origin',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" })
      return res.end(page.html)
    }
    if (method === 'POST' && (path === '/api/login' || path === '/api/signin')) {
      const form = path === '/api/signin'
      if (form) check(headers.origin === origin.origin, '登录来源不正确', 403)
      const data = await body(req, 16384, form)
      const home = form && data.demo === '1' ? '/?demo=1' : form && data.lite === '1' ? '/api/lite' : '/'
      try {
        rate('login:' + ip, 10)
        const days = form && ['0', '7', '30'].includes(data.rememberDays) ? Number(data.rememberDays) :
          data.rememberDays === undefined ? 0 : data.rememberDays
        check([0, 7, 30].includes(days), '登录时长无效')
        check(!busy && !closing, '请稍后登录', 429)
        busy = true
        try {
          const valid = await authenticate(data.password, auth)
          check(valid && (data.username === 'admin' || (!form && data.username === undefined)), '账号或密码不正确', 401)
          check(!closing, '请稍后登录', 429)
          const { token, age } = sessions.issue(sid, days)
          setCookie(token, age)
          broadcast(true)
        } finally { busy = false }
      } catch (e) {
        if (!form || ![400, 401, 429].includes(e.status)) throw e
        return redirect(`${home}${home.includes('?') ? '&' : '?'}signin=${e.status === 429 ? 'busy' : 'invalid'}`)
      }
      if (form) return redirect(home)
      return { ok: true }
    }
    check(active(sid), '请重新登录', 401)
    // Scope each request explicitly; opening a demo tab cannot switch a live tab.
    const preview = path.startsWith('/api/demo/')
    if (preview) {
      path = '/api/' + path.slice('/api/demo/'.length)
      if (method === 'POST' && path === '/api/reset') {
        await body(req)
        rate('reset:' + ip, 10)
        const old = demo
        loadDemo()
        await old?.close()
        return { ok: true }
      }
      check(/^\/api\/(?:summary|messages(?:\/\d+)?|read-all|rules|export\.(?:csv|xlsx)|receive(?:\/(?:mapping|preview|test))?|send(?:\/preview)?|devices\/[\w-]+\/sims)$/.test(path), '演示模式不提供此操作', 404)
      if (!demo) loadDemo()
    }
    if (path === '/api/mcp' && method === 'GET') {
      if (!clients) return { enabled: false }
      return { ...clients.admin('list'), sendEnabled: sender.enabled() }
    }
    const mcp = /^\/api\/mcp\/(pair|cancel|revoke|rotate)$/.exec(path)
    if (mcp && method === 'POST') {
      check(clients && !closing, '独立 MCP 未启用', 409)
      const action = mcp[1], data = await body(req, 4096)
      check(active(sid) && !closing, '请重新登录', 401)
      if (action === 'pair' || action === 'rotate') {
        rate('mcp-admin:' + ip, 10)
        check(!busy, '请稍后再试', 429)
        busy = true
        try {
          check(await authenticate(data.password, auth), '管理员密码不正确', 403)
          check(active(sid) && !closing, '请重新登录', 401)
        } finally { busy = false }
      }
      return clients.admin(action, data, sid)
    }
    if (path === '/api/push' || path === '/api/push/test') {
      if (path === '/api/push/test') rate('push-test:' + ip, 10)
      const data = method === 'GET' ? null : await body(req)
      check(active(sid) && !closing, '请重新登录', 401)
      return store.push.api(path, method, data)
    }
    if (path === '/api/send' || path.startsWith('/api/send/')) {
      const data = method === 'GET' ? null : await body(req, 384 * 1024)
      check(active(sid) && !closing, '请重新登录', 401)
      return (preview ? demoSender : sender).api(path, method, data)
    }
    if (path === '/api/receive' || path.startsWith('/api/receive/')) {
      if (path === '/api/receive/test') rate('test:' + ip, 10)
      const data = method === 'GET' ? null : await body(req, path === '/api/receive/preview' ? 160 * 1024 : 16384)
      check(active(sid) && !closing, '请重新登录', 401)
      return (preview ? demoReceiver : receiver).api(path, method, data)
    }
    if (method === 'GET') {
      const inbox = preview ? demo : store
      const channels = preview ? demoReceiver : receiver
      if (path === '/api/summary') return { ...inbox.summary(), demo: preview,
        reception: channels.transport(), mqtt: channels.status() }
      if (path === '/api/messages') return inbox.list(f)
      const message = /^\/api\/messages\/(\d+)$/.exec(path)
      if (message) return inbox.getMessage(integer(message[1]))
      if (path === '/api/events') {
        check(streams.size < 64, '实时连接过多', 429)
        res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
        res.write(': connected\n\n')
        streams.set(res, sid)
        res.on('close', () => streams.delete(res))
        return
      }
      if (path === '/api/backup') return download(res)
      if (path === '/api/export.csv' || path === '/api/export.xlsx') {
        const excel = path.endsWith('xlsx')
        const file = (excel ? xlsx : csv)(inbox.exportRows(f))
        res.writeHead(200, { 'Content-Disposition': `attachment; filename="simpost${preview ? '-demo' : ''}.${excel ? 'xlsx' : 'csv'}"`,
          'Content-Type': excel ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8' })
        return res.end(file)
      }
    } else {
      const data = await body(req)
      check(active(sid) && !closing, '请重新登录', 401)
      const inbox = preview ? demo : store
      if (method === 'POST' && path === '/api/logout') {
        sessions.revoke(sid); setCookie('', 0); broadcast(true)
        return { ok: true }
      }
      if (method === 'POST' && path === '/api/password') {
        check(persist, '当前实例未启用密码写入', 409)
        rate('password:' + ip, 10)
        check(!busy, '请稍后再试', 429)
        const { currentPassword, newPassword } = data
        check(typeof newPassword === 'string' && newPassword.trim().length >= 12 && newPassword.length <= 256 &&
          newPassword.isWellFormed() && !/[\r\n\0]/.test(newPassword), '新密码需为 12–256 个字符，不含换行')
        check(newPassword !== currentPassword, '新密码不能与当前密码相同')
        busy = true
        try {
          check(await authenticate(currentPassword, auth), '当前密码不正确', 403)
          const next = await passwordAuth(newPassword)
          check(active(sid) && !closing, '请重新登录', 401)
          persist({ auth: next })
          auth = next
          sessions.reset(sessionSalt(next.salt)); setCookie('', 0); broadcast(true)
        } finally { busy = false }
        return { ok: true }
      }
      if (method === 'PUT' && path === '/api/settings') return store.saveSettings(data)
      if (method === 'PUT' && path === '/api/rules') return inbox.saveRules(data.rules)
      if (method === 'POST' && path === '/api/read-all') return inbox.readAll(data.filters)
      const keyRequest = /^\/api\/devices\/([\w-]{1,48})\/webhook-key$/.exec(path)
      if (!preview && keyRequest && method === 'POST') {
        rate('webhook-key:' + ip, 90)
        return store.webhookKey(keyRequest[1], data.token)
      }
      const sims = /^\/api\/devices\/([\w-]+)\/sims$/.exec(path)
      if (sims && method === 'PUT') {
        check(Array.isArray(data.sims), '请提供 SIM 卡列表')
        return inbox.device('update', sims[1], { sims: data.sims, simRevision: data.simRevision })
      }
      if (method === 'POST' && path === '/api/devices') return store.device('create', data.id, data)
      const device = /^\/api\/devices\/([\w-]+)(\/rotate)?$/.exec(path)
      if (!preview && device && method === 'DELETE' && !device[2]) return store.device('delete', device[1], data)
      if (device && method === 'PATCH' && !device[2]) return store.device('update', device[1], data)
      if (device && method === 'POST' && device[2]) return store.device('rotate', device[1], data)
      const message = /^\/api\/messages\/(\d+)$/.exec(path)
      if (message && ['PATCH', 'DELETE'].includes(method)) return inbox.editMessage(integer(message[1]), method === 'PATCH' ? data : null)
    }
    check(false, '未找到接口', 404)
  }
  async function listen(server, address, permanent = true) {
    if (permanent) servers.push(server)
    server.maxConnections = 128
    server.requestTimeout = 20000
    server.headersTimeout = 10000
    server.listen(address)
    await once(server, 'listening')
    return server.address()
  }
  async function bind(secure, port) {
    const server = secure ? https.createServer(tls, handle(web)) : http.createServer(handle(web))
    await listen(server, { host: config.host, port }, false)
    return { close() { server.close(); server.closeAllConnections() } }
  }
  async function close() {
    if (closing) return
    closing = true
    clearInterval(interval); clearInterval(notifyTimer); broadcast()
    await receiver?.close()
    await sender.close()
    await Promise.all(servers.map(server => new Promise(resolve => {
      server.close(resolve)
      server.closeAllConnections()
    })))
    await demo?.close()
    flushClients(true)
    await store.close()
  }
  try {
    const reader = http.createServer(handle((req, res, url, f) => {
      check(req.method === 'GET' && url.pathname.startsWith('/v1/'), '只支持本机只读查询', 404)
      return store.query(url.pathname.slice(4), f)
    }))
    await listen(reader, { path: socket })
    chmodSync(socket, 0o600)
    // Separate capability: neither the HTTP admin API nor the reader can send.
    const writer = http.createServer(handle(async (req, res, url) => {
      check(req.method === 'POST' && url.pathname === '/v1/sms_send' && !url.search, '仅支持本机短信下发', 404)
      check(!closing, '服务正在关闭', 409)
      return sender.send(await body(req))
    }))
    await listen(writer, { path: sendSocket })
    chmodSync(sendSocket, 0o600)
    const admin = httpOnly ? http.createServer(handle(web)) : https.createServer(tls, handle(web))
    const address = await listen(admin, { host: config.host, port: config.port })
    adminPort = address.port
    receiver = createReceiver({ store, config, adminPort, bind, changed: broadcast,
      persist: persist || (() => {}) })
    await receiver.start()
    let mcpUrl = null
    if (config.mcpPort) {
      mcpUrl = endpoint(config)
      const server = httpOnly ? http.createServer() : https.createServer(tls)
      await listen(server, { host: config.host, port: config.mcpPort })
      const fingerprint = tls ? new X509Certificate(tls.cert).fingerprint256.replaceAll(':', '').toLowerCase() : ''
      clients = openClients({ dir, url: mcpUrl, fingerprint, active,
        profile: (readOnly, rotate) => prepareClient(dir, mcpUrl, readOnly, rotate) })
      server.on('request', handle(mcpHandler({ url: mcpUrl, clients, socket, sendSocket, allowed, rate, body })))
    }
    store.push.start()
    let previous = ''
    interval = setInterval(() => {
      for (const [key, entry] of limits) if (entry.until <= Date.now()) limits.delete(key)
      sessions.expire()
      flushClients(false)
      broadcast(true)
    }, 15000)
    notifyTimer = setInterval(async () => {
      try {
        await store.tick()
        const current = JSON.stringify([receiver.status(), store.notifyStatus()])
        if (current !== previous) broadcast()
        previous = current
      } catch (e) { console.error('提醒处理失败', e.code || e.name) }
    }, 30000)
    return { address, socket, sendSocket, mcpUrl, close, get ingest() {
      const r = receiver.transport()
      return r.httpEnabled ? { address: config.host, family: 'IPv4', port: r.httpPort } : null
    } }
  } catch (e) { await close(); throw e }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.umask(0o077)
  try {
    const config = readConfig()
    const app = await start(config, dataDir, configPath)
    console.log(`Simpost ${config.httpOnly ? 'http' : 'https'}://${app.address.address}:${app.address.port}/`)
    if (app.mcpUrl) console.log(`Simpost MCP ${app.mcpUrl}`)
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { void app.close() })
  } catch (e) { console.error('Simpost 启动失败', e.code || e.message); process.exitCode = 1 }
}
