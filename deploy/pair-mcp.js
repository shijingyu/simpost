// Standalone client: only Node.js builtins. No server files or login credentials needed.
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import { isIPv4 } from 'node:net'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { constants, closeSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync,
  renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'

const help = `简信 MCP 客户端配对（Node.js 22.16+，不需要 npm 安装）
node deploy/pair-mcp.js --url https://192.168.1.20:8090/mcp --workbuddy [--fingerprint SHA256]
使用 --config <私有 JSON 绝对路径> 替代 --workbuddy 可指定其他客户端；--type http（默认）或 streamable-http。
自签证书请核对并传入 64 位十六进制指纹。仅可信隔离内网的明文 HTTP 需明确加 --http-only。
启动后输入 8 位配对码（或从标准输入读取一行），核对 6 位核对码并在简信后台批准。请勿将密钥放入命令或聊天。`

class Failure extends Error {}
function check(ok, message) { if (!ok) throw new Failure(message) }
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const stat = path => lstatSync(path, { throwIfNoEntry: false })
const owned = s => process.platform === 'win32' || (s.uid === process.getuid() && !(s.mode & 0o022))
const same = (a, b) => a && b && a.ino === b.ino && a.dev === b.dev

// Preflight before claiming a code. Re-check on commit: a GUI may have saved while waiting for approval.
function destination(file, workbuddy) {
  check(isAbsolute(file) && resolve(file) === file && file.endsWith('.json'), '请选择客户端私有 JSON 的绝对路径。')
  const parent = dirname(file)
  if (workbuddy && !stat(parent)) mkdirSync(parent, { mode: 0o700 })
  const base = stat(parent)
  check(base?.isDirectory() && owned(base), '客户端配置目录应已存在、归本人所有，且不是符号链接。')
  const dir = realpathSync(parent), target = join(dir, basename(file))
  for (let path = dir; ; path = dirname(path)) {
    check(!stat(join(path, '.git')) && !stat(join(path, 'src', 'mcp-http.js')) &&
      !stat(join(path, 'mcp-http.json')) && !stat(join(path, 'reader.sock')) &&
      ![join(homedir(), '.config', 'simpost'), join(homedir(), '.local', 'state', 'simpost')].includes(path),
    '不能将令牌写入项目仓库或简信服务目录。')
    if (dirname(path) === path) break
  }
  const initial = stat(target)
  let config = {}
  if (initial) {
    check(initial.isFile() && owned(initial) && initial.nlink === 1 && initial.size <= 1048576, '请检查客户端配置文件类型、大小和权限。')
    const fd = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
    try {
      check(same(initial, fstatSync(fd)), '配置文件已发生变化。')
      config = JSON.parse(readFileSync(fd, 'utf8').replace(/^\uFEFF/, ''))
    } finally { closeSync(fd) }
    check(object(config) && (!Object.hasOwn(config, 'mcpServers') || object(config.mcpServers)), '不支持的客户端 JSON 格式。')
  }
  config.mcpServers ??= {}
  check(!Object.hasOwn(config.mcpServers, 'simpost'), '已有 simpost 连接，已保留。请先确认是否移除旧连接。')
  return profile => {
    config.mcpServers.simpost = profile
    const temp = join(dir, `.simpost-${randomUUID()}.tmp`)
    check(same(base, stat(dir)) && same(base, stat(parent)), '配对过程中配置目录已变更。')
    const fd = openSync(temp, 'wx', 0o600)
    try {
      try { writeFileSync(fd, JSON.stringify(config, null, 2) + '\n', { flush: true }) } finally { closeSync(fd) }
      if (!initial) linkSync(temp, target) // Do not replace even a newly created empty file.
      else {
        const current = stat(target)
        check(same(initial, current) && current.ctimeMs === initial.ctimeMs && current.size === initial.size,
          '配对期间客户端配置发生变化，未覆盖。')
        renameSync(temp, target)
      }
    } finally {
      try { unlinkSync(temp) } catch (e) { if (e.code !== 'ENOENT') throw e }
    }
  }
}

async function readCode() {
  const terminal = !!process.stdin.isTTY
  const lines = createInterface({ input: process.stdin, terminal, historySize: 0,
    output: new Writable({ write(_data, _encoding, done) { done() } }) })
  if (terminal) process.stderr.write('请输入 8 位配对码（输入不回显）：')
  try {
    const code = await new Promise((resolve, reject) => {
      lines.once('line', resolve)
      lines.once('SIGINT', () => reject(new Failure('已取消配对。')))
      lines.once('close', () => resolve(''))
    })
    check(/^\d{8}$/.test(code.trim()), '请通过标准输入提供 8 位数字配对码，保留前导零。')
    return code.trim()
  } finally {
    lines.close(); process.stdin.pause()
    if (terminal) process.stderr.write('\n')
  }
}

// Only the empty probe may connect before trust is established. Every HTTP request still
// requires an authenticated TLS socket, matching IP SAN and (if supplied) the exact pin.
async function trust(url, fingerprint) {
  if (!fingerprint) return { rejectUnauthorized: true }
  const matches = cert => cert.fingerprint256?.replaceAll(':', '').toLowerCase() === fingerprint.toLowerCase()
  const socket = tls.connect({ host: url.hostname, port: Number(url.port || 443), rejectUnauthorized: false })
  socket.setTimeout(6000, () => socket.destroy(new Error()))
  try {
    await once(socket, 'secureConnect')
    const cert = socket.getPeerCertificate()
    check(matches(cert) && !tls.checkServerIdentity(url.hostname, cert), '证书指纹或 IP 不匹配，未发送配对码。')
    return { rejectUnauthorized: true, ca: socket.getPeerX509Certificate().toString(), allowPartialTrustChain: true,
      checkServerIdentity: (host, peer) => matches(peer) ? tls.checkServerIdentity(host, peer) : new Error('Pin mismatch') }
  } finally { socket.destroy() }
}

async function transport(options) {
  const raw = options.url, plain = options['http-only'], pin = options.fingerprint
  const url = new URL(raw)
  check(/^https?:\/\/[\d.]+(?::\d+)?\/mcp$/.test(raw) && raw.split('/')[2].split(':')[0] === url.hostname &&
    isIPv4(url.hostname) && /^(127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(url.hostname) && url.port !== '0',
  '仅支持内网或本机 IPv4 地址，路径必须为 /mcp。')
  check(plain ? url.protocol === 'http:' && pin === undefined : url.protocol === 'https:' &&
    (pin === undefined || /^[0-9a-f]{64}$/i.test(pin)), '请核对协议和指纹；明文 HTTP 仅限可信隔离内网，必须指定 --http-only。')
  if (plain) console.error('警告：HTTP 将明文传输配对码、令牌和短信，仅在可信隔离内网继续。')
  const client = plain ? http : https, secure = plain ? {} : await trust(url, pin)
  return async (path, payload, extra = {}, notify = false) => {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...extra }
    const res = await new Promise((resolve, reject) => {
      const req = client.request(new URL(path, url), { ...secure, agent: false, method: 'POST', headers,
        signal: AbortSignal.timeout(6000) }, resolve)
      req.on('error', reject)
      req.end(JSON.stringify(payload))
    })
    if (res.statusCode !== (notify ? 202 : 200)) {
      res.destroy()
      throw new Failure(`请求失败（HTTP ${res.statusCode}），请核对地址、配对状态和有效期。`)
    }
    const parts = []
    let size = 0
    for await (const chunk of res) {
      size += chunk.length
      check(size <= 262144, '服务器响应过大。')
      parts.push(chunk)
    }
    if (!notify) return JSON.parse(Buffer.concat(parts).toString('utf8'))
  }
}

async function verify(post, headers, scope) {
  const rpc = async (id, method, params, version) => {
    const h = { ...headers }
    if (version) h['MCP-Protocol-Version'] = version
    const reply = await post('/mcp', { jsonrpc: '2.0', id, method, params }, h, id === undefined)
    if (id === undefined) return
    check(reply?.jsonrpc === '2.0' && reply.id === id && object(reply.result) && !reply.error, 'MCP 响应无效。')
    return reply.result
  }
  const init = await rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'simpost-pair', version: '1' } })
  check(init.serverInfo?.name === 'simpost' && /^\d{4}-\d\d-\d\d$/.test(init.protocolVersion), '简信 MCP 握手失败。')
  await rpc(undefined, 'notifications/initialized', {}, init.protocolVersion)
  const { tools, nextCursor } = await rpc(2, 'tools/list', {}, init.protocolVersion)
  const names = ['sms_balance', 'sms_devices', 'sms_list', 'sms_parcels', 'sms_read', 'sms_search', 'sms_statistics', 'sms_unread']
  if (scope === 'full') names.push('sms_send')
  check(!nextCursor && Array.isArray(tools) && names.length === tools.length && names.every(name =>
    tools.some(t => t?.name === name && t.annotations?.readOnlyHint === (name !== 'sms_send'))), '工具列表与授权权限不符。')
  return names.length
}

async function run() {
  const { values: opts } = parseArgs({ options: { url: { type: 'string' }, fingerprint: { type: 'string' },
    'http-only': { type: 'boolean' }, workbuddy: { type: 'boolean' }, config: { type: 'string' },
    type: { type: 'string', default: 'http' }, help: { type: 'boolean', short: 'h' } } })
  if (opts.help) return console.log(help)
  check(opts.url && !!opts.workbuddy !== (opts.config !== undefined) && ['http', 'streamable-http'].includes(opts.type), help)
  const file = opts.workbuddy ? join(homedir(), '.workbuddy', 'mcp.json') : opts.config
  const save = destination(file, opts.workbuddy)
  const post = await transport(opts)
  const { ticket, verify: number, scope, remainingMs } = await post('/pair/claim', { code: await readCode() })
  check(typeof ticket === 'string' && /^[\w-]{43}$/.test(ticket) && typeof number === 'string' && /^\d{6}$/.test(number) &&
    ['read', 'full'].includes(scope) && Number.isSafeInteger(remainingMs) && remainingMs >= 0, '配对响应无效。')
  // The Linux host and the client do not necessarily share a synchronized clock.
  const until = performance.now() + Math.min(300000, remainingMs)
  console.log(`核对码：${number}，权限：${scope === 'full' ? '查询和发送' : '仅查询'}。请在简信后台核对，完全一致后再批准。`)
  try {
    while (performance.now() < until) {
      await delay(2000)
      if (performance.now() >= until) break
      const reply = await post('/pair/poll', { ticket })
      if (reply.status === 'pending') continue
      check(reply.status === 'approved' && reply.scope === scope && typeof reply.token === 'string' &&
        /^sp_client_[\w-]{43}$/.test(reply.token), '未获得匹配的授权。')
      const headers = { Authorization: `Bearer ${reply.token}` }
      const count = await verify(post, headers, scope)
      save({ type: opts.type, url: opts.url, headers })
      console.log(`已写入 simpost 连接，服务端 ${count} 个工具已验证。请重新加载客户端并核对连接状态。未查询或发送短信。`)
      if (opts.fingerprint) console.log('配对指纹仅用于本程序。客户端仍需信任已核验的服务证书。')
      return
    }
    throw new Failure('配对已超时。')
  } catch (error) {
    console.error('若后台已批准，请在已授权客户端中撤销本次授权后重新配对。')
    throw error
  }
}

try { await run() } catch (error) {
  // Never print caller-provided arguments, JSON parse excerpts, network bodies or headers.
  console.error(error instanceof Failure ? error.message : '配对失败，请检查参数（--help）、网络、证书及私有 JSON 配置。')
  process.exitCode = 1
}
