import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { check } from './store.js'
import { classify } from './classify.js'
import { builtins } from '../public/fields.js'
import { httpIngest, previewIngest, startMqtt, testMqtt, validateMqtt } from './ingest.js'

// Never replace credentials, paths or other settings changed by a concurrent administrator.
export function configWriter(path, initial) {
  let expected = initial
  return patch => {
    const stat = lstatSync(path)
    check(stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077), '请检查配置文件权限', 409)
    const current = JSON.parse(readFileSync(path, 'utf8'))
    check(isDeepStrictEqual(current, expected), '服务器配置已变更，请重启简信后重试', 409)
    const next = { ...current, ...patch }
    const target = resolve(path), temp = target + '.' + randomUUID() + '.tmp'
    writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { flag: 'wx', mode: 0o600, flush: true })
    try { renameSync(temp, target) } catch (e) { unlinkSync(temp); throw e }
    expected = next
  }
}

function broker(input, previous) {
  check(input && typeof input.enabled === 'boolean', '请检查 MQTT 设置')
  const { enabled, host, port, username, topicPrefix } = input
  check(typeof host === 'string' && typeof username === 'string' && typeof topicPrefix === 'string' && Number.isInteger(port), 'MQTT 参数不完整')
  if (previous.password && input.password === undefined) {
    check(host === previous.host && port === previous.port && username === previous.username,
      '更换 MQTT 地址、端口或账号时，请重新输入密码或明确清除原密码')
  }
  const value = { enabled, host, port, username, topicPrefix,
    password: input.password === undefined ? previous.password : input.password }
  validateMqtt(value)
  return value
}

function validate(value, adminPort, httpOnly) {
  const { httpsEnabled, httpsPort, httpEnabled, httpPort, allowGet, allowPost } = value
  check([httpsEnabled, httpEnabled, allowGet, allowPost].every(v => typeof v === 'boolean'), '请检查接收开关')
  const port = n => Number.isInteger(n) && n >= 1024 && n <= 65535
  if (httpOnly) {
    check(!httpsEnabled && httpsPort === adminPort, '纯 HTTP 模式不支持 HTTPS 接收')
    check(httpPort === adminPort || port(httpPort), '独立接收端口须在 1024–65535 之间')
  } else {
    check((httpsPort === adminPort || port(httpsPort)) && port(httpPort), '独立接收端口须在 1024–65535 之间')
    check(!httpEnabled || (httpPort !== adminPort && (!httpsEnabled || httpsPort !== httpPort)), 'HTTP 端口不能与管理端口或 HTTPS 接收端口相同')
  }
  check(allowGet || allowPost || !(httpsEnabled || httpEnabled), '请至少选择一种请求方式')
  return { httpsEnabled, httpsPort, httpEnabled, httpPort, allowGet, allowPost }
}

// Logs have a fixed shape. No URLs, headers, raw payloads, unknown IDs or broker diagnostics.
function eventLog(store, demo) {
  const logs = []
  function record({ channel, method, format, deviceId, result, error, fields, authSources, at = Date.now() }) {
    const known = deviceId && store.getDevice(deviceId)
    logs.unshift({ at, channel, method, format, authSources, deviceId: known ? deviceId : null,
      result: error ? 'error' : result.duplicate ? 'duplicate' : 'ok',
      detail: error || (result.pending ? '已暂存长短信分段，等待拼接' : result.duplicate ? '重复短信，未重复写入' : '已保存到收件箱'),
      fields: fields || (result ? ['sender', 'content', 'sim', 'receivedAt'] : []), messageId: result?.id ?? null })
    if (logs.length > 100) logs.pop()
  }
  if (demo) {
    const now = Date.now()
    record({ channel: 'HTTP', method: 'GET', format: '查询参数', deviceId: 'demo-phone', result: { duplicate: true, id: 45 }, at: now - 420000 })
    record({ channel: 'HTTPS', method: 'POST', format: '表单', deviceId: 'demo-lte', error: '缺少短信内容', at: now - 300000 })
    record({ channel: 'MQTT', method: 'PUBLISH', format: 'JSON', deviceId: 'demo-phone', result: { id: 44 }, at: now - 150000 })
    record({ channel: 'HTTPS', method: 'POST', format: 'JSON', deviceId: 'demo-lte', result: { id: 48 }, at: now })
  }
  return { logs, record }
}

export function createReceiver({ store, config = {}, adminPort, bind, persist, demo = false, changed = () => {} }) {
  const { record, logs } = eventLog(store, demo)
  const options = config.reception || {}
  const httpOnly = config.httpOnly === true
  const channels = httpOnly ? { httpsEnabled: false, httpsPort: adminPort, httpEnabled: options.httpEnabled ?? true,
    httpPort: config.httpIngestPort || (options.httpEnabled === false && options.httpPort) || adminPort }
    : { httpsEnabled: options.httpsEnabled ?? true, httpsPort: options.httpsPort ?? adminPort,
      httpEnabled: !!config.httpIngestPort, httpPort: config.httpIngestPort || options.httpPort || (adminPort === 8089 ? 8090 : 8089) }
  let settings = validate({ ...channels, allowGet: options.allowGet ?? true, allowPost: options.allowPost ?? true }, adminPort, httpOnly)
  let mqtt = { enabled: false, host: '127.0.0.1', port: 1883, username: '', password: '', topicPrefix: 'simpost/sms', ...config.mqtt }
  let client, revision = randomUUID(), stopped = false, saving = false, testing = false
  let listeners = new Map()
  const status = () => client?.status() ?? { enabled: mqtt.enabled, connected: false, error: null }
  const transport = () => ({ ...settings, adminPort, httpOnly })
  function snapshot() {
    const { enabled, host, port, username, topicPrefix } = mqtt
    return { ...transport(), revision, status: status(), logs,
      mqtt: { enabled, host, port, username, topicPrefix, passwordSet: !!mqtt.password } }
  }
  // Bind before committing. Failed port changes leave every old listener in service.
  async function apply(next, nextBroker, initial = false) {
    check(!saving && !stopped, '正在更新接收设置，请稍后再试', 409)
    saving = true
    const pending = new Map(), added = []
    try {
      if (!demo) {
        for (const [secure, port] of [[true, next.httpsEnabled && next.httpsPort], [false, next.httpEnabled && next.httpPort]]) {
          if (!port || port === adminPort) continue
          const key = `${secure}:${port}`
          let server = listeners.get(key)
          if (!server) {
            try { server = await bind(secure, port) } catch {
              check(false, `无法监听端口 ${port}，请检查端口占用；切换协议请先关闭旧端口`, 409)
            }
            added.push(server)
          }
          pending.set(key, server)
        }
        check(!stopped, '服务正在关闭', 409)
        if (!initial) {
          const { httpsEnabled, httpsPort, httpEnabled, httpPort, allowGet, allowPost } = next
          const independent = httpPort === adminPort ? 0 : httpPort
          persist({ httpIngestPort: httpEnabled ? independent : 0, mqtt: nextBroker,
            reception: httpOnly ? { httpEnabled, httpPort: independent, allowGet, allowPost }
              : { httpsEnabled, httpsPort, httpPort, allowGet, allowPost } })
        }
      }
    } catch (error) {
      for (const server of added) server.close()
      saving = false
      throw error
    }
    const old = listeners
    listeners = pending
    const updateBroker = initial || !isDeepStrictEqual(mqtt, nextBroker)
    settings = next
    mqtt = nextBroker
    revision = randomUUID()
    for (const [key, server] of old) if (!pending.has(key)) server.close()
    try {
      if (!demo && updateBroker) {
        const prior = client
        client = startMqtt(mqtt, store, result => record({ ...result, channel: 'MQTT', method: 'PUBLISH', format: 'JSON' }))
        await prior?.close()
      }
      if (!initial) changed()
      return snapshot()
    } finally { saving = false }
  }
  async function api(path, method, data) {
    if (path === '/api/receive' && method === 'GET') return snapshot()
    if (path === '/api/receive' && method === 'PUT') {
      check(data.revision === revision, '接收设置已变更，请刷新后重试', 409)
      const next = validate(data, adminPort, httpOnly)
      const nextBroker = broker(data.mqtt, mqtt)
      check(!(next.httpEnabled || nextBroker.enabled) || data.confirmPlain === true, '请确认明文传输风险')
      return apply(next, nextBroker)
    }
    if (path === '/api/receive/test' && method === 'POST') {
      const candidate = broker(data.mqtt, mqtt)
      check(!testing, '正在测试连接', 409)
      testing = true
      try {
        if (!demo) await testMqtt(candidate)
        return { ok: true, simulated: demo }
      } finally { testing = false }
    }
    if (path === '/api/receive/preview' && method === 'POST') {
      const message = previewIngest(data)
      const info = classify(message.content, message.sender)
      return { message, category: info.category, fields: builtins({ ...message, ...info }) }
    }
    if (path === '/api/receive/mapping' && method === 'PUT') {
      check(data.mapping && typeof data.mapping === 'object', '请提交字段映射')
      store.device('update', data.deviceId, { mapping: data.mapping })
      return { ok: true }
    }
    check(false, '未找到接口', 404)
  }
  async function ingest(req, url) {
    const secure = !!req.socket.encrypted, type = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
    const format = req.method === 'GET' ? '查询参数' : type.endsWith('+json') || type === 'application/json' ? 'JSON'
      : type === 'text/plain' ? '纯文本' : type === 'application/x-www-form-urlencoded' ? '表单' : '未知'
    const item = { channel: secure ? 'HTTPS' : 'HTTP', method: ['GET', 'POST'].includes(req.method) ? req.method : '其他', format,
      deviceId: /^\/api\/webhook\/sms\/([\w-]{1,48})\/?$/.exec(url.pathname)?.[1] }
    try {
      check(!demo && !stopped && (secure ? settings.httpsEnabled && req.socket.localPort === settings.httpsPort
        : settings.httpEnabled && req.socket.localPort === settings.httpPort), '该地址未开启短信接收', 404)
      check(req.method === 'GET' ? settings.allowGet : req.method === 'POST' && settings.allowPost, '未启用此请求方式', 405)
      const result = await httpIngest(req, url, {
        getDevice: store.getDevice,
        onAuth(labels) { item.authSources = labels },
        accept(id, token, message) {
          item.deviceId = id
          item.fields = Object.keys(message).filter(k => message[k] !== '')
          return store.accept(id, token, message)
        }
      })
      record({ ...item, result })
      return result
    } catch (e) {
      record({ ...item, error: e.status >= 400 && e.status < 500 ? e.message : '接收失败，请检查服务状态' })
      throw e
    }
  }
  return { api, ingest, status, transport, start: () => apply(settings, mqtt, true),
    async close() {
      stopped = true
      for (const server of listeners.values()) server.close()
      await client?.close()
    } }
}
