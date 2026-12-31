import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { join } from 'node:path'
import { check } from './store.js'

const digest = value => createHash('sha256').update(value).digest('hex')
const matches = (value, hash) => timingSafeEqual(Buffer.from(digest(value), 'hex'), Buffer.from(hash, 'hex'))
const secret = () => randomBytes(32).toString('base64url')
const digits = n => String(randomInt(10 ** n)).padStart(n, '0')
const validName = name => typeof name === 'string' && !!name.trim() && name.length <= 40 && name.isWellFormed() &&
  !/[\p{Cc}\p{Cf}]/u.test(name)
const validScope = value => value === 'read' || value === 'full'
const maxClients = 64

function prompt(url, fingerprint, code, scope) {
  const transport = fingerprint ? `--fingerprint ${fingerprint}` : '--http-only'
  const scriptHash = digest(readFileSync(new URL('../deploy/pair-mcp.js', import.meta.url)))
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  return `请将当前 AI 客户端接入已部署的简信 Simpost，${scope === 'full' ? '完整权限（8 个查询工具和 sms_send）' : '只读权限（8 个查询工具）'}。无需安装 Linux 服务端、登录 SSH 或索要长期令牌。
使用 https://github.com/shijingyu/simpost 的 v${version} 版 deploy/pair-mcp.js。先核对脚本文件的 SHA-256 为 ${scriptHash}，不一致就停止。在客户端本机使用 Node.js 22.16+，无需安装依赖。WorkBuddy 执行：
node deploy/pair-mcp.js --url ${url} ${transport} --workbuddy
其他兼容 mcpServers 的客户端请把 --workbuddy 改为 --config 加已获授权的私有 JSON 绝对路径；不支持此格式时先说明，不要猜测或覆盖配置。
一次性配对码：${code}（生成后 5 分钟内有效）。仅通过标准输入交给脚本，不要写入命令行参数或文件。请保持进程运行，显示脚本返回的 6 位核对码，等我在简信后台核对来源并批准，不要替我确认。
不要回显凭据、输出完整配置、读取短信或试发。保留原连接，重新加载客户端后仅用工具列表验收。${fingerprint ? '客户端也须信任已核验的证书，禁止跳过 TLS 校验。' : '仅限可信隔离内网，当前 HTTP 会明文传输凭据与短信。'}`
}

// Pairing challenges and poll tickets never survive a restart. Only token digests
// and management metadata are persisted, outside the downloadable inbox backup.
export function openClients({ dir, url, fingerprint, profile, active, now = Date.now }) {
  const file = join(dir, 'mcp-http-clients.json')
  const stat = lstatSync(file, { throwIfNoEntry: false })
  let clients = [], pending, dirty = false, flushed = now()
  if (stat) {
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600 || stat.size > 131072)
      throw new Error('请检查 MCP 授权文件权限（600）')
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'))
      if (saved.version !== 1 || typeof saved.url !== 'string' || !Array.isArray(saved.clients) || saved.clients.length > maxClients + 2)
        throw new Error()
      const ids = new Set(), hashes = new Set()
      for (const row of saved.clients) {
        if (typeof row.id !== 'string' || !/^[a-f0-9-]{36}$/.test(row.id) || ids.has(row.id) || !validScope(row.scope) ||
            !validName(row.name) || typeof row.legacy !== 'boolean' || typeof row.hash !== 'string' || !/^[0-9a-f]{64}$/.test(row.hash) ||
            hashes.has(row.hash) || !Number.isSafeInteger(row.createdAt) || !Number.isSafeInteger(row.lastSeen) ||
            !(row.ip === '' || isIPv4(row.ip))) throw new Error()
        ids.add(row.id); hashes.add(row.hash)
      }
      if (saved.url === url) clients = saved.clients
    } catch { throw new Error('MCP 授权文件无效，请检查私有数据目录') }
  }
  function save(next) {
    const tmp = `${file}.${randomUUID()}.tmp`
    writeFileSync(tmp, JSON.stringify({ version: 1, url, clients: next }), { mode: 0o600, flag: 'wx', flush: true })
    try { renameSync(tmp, file) } catch (e) { unlinkSync(tmp); throw e }
    clients = next; dirty = false; flushed = now()
  }
  function shared(scope, rotate = false) {
    const hash = digest(profile(scope === 'read', rotate))
    return { id: randomUUID(), scope, hash, name: scope === 'read' ? '内置只读配置' : '内置完整配置',
      legacy: true, createdAt: now(), lastSeen: 0, ip: '' }
  }
  // The original 0.8 profiles, not their cached metadata, determine shared access.
  const rows = clients.filter(row => !row.legacy)
  for (const scope of ['full', 'read']) {
    const entry = shared(scope)
    rows.push(clients.find(row => row.legacy && row.scope === scope && row.hash === entry.hash) || entry)
  }
  if (rows.length !== clients.length || rows.some(row => !clients.includes(row))) save(rows)
  function expire() {
    if (pending && (pending.expiresAt <= now() || !active(pending.sid))) pending = undefined
  }
  function pairInfo() {
    if (!pending) return null
    const { id, name, scope, status, expiresAt, ip, verify } = pending
    return { id, name, scope, status, expiresAt, ip, verify }
  }
  function admin(action, data, sid) {
    expire()
    if (action === 'list') return { enabled: true, url, fingerprint, httpOnly: !fingerprint, now: now(), pair: pairInfo(),
      clients: clients.map(({ id, name, scope, legacy, createdAt, lastSeen, ip }) => ({ id, name, scope, legacy, createdAt, lastSeen, ip })) }
    if (action === 'pair') {
      check(!pending, '已有配对进行中，请先取消或等待过期', 409)
      check(clients.length < maxClients + 2, '最多授权 64 个独立客户端', 409)
      check(validName(data.name) && validScope(data.scope), '请输入 1–40 字的客户端名称并选择权限')
      check(fingerprint || data.confirmPlain === true, '请先确认明文 HTTP 风险')
      const name = data.name.trim(), scope = data.scope, code = digits(8)
      check(!clients.some(c => c.name === name), '客户端名称已存在，请更换名称或先撤销旧授权', 409)
      const instruction = prompt(url, fingerprint, code, scope)
      pending = { sid, id: randomUUID(), name, scope, expiresAt: now() + 300000, status: 'waiting', ip: '', verify: '',
        codeHash: digest(code), attempts: 0 }
      return { pair: pairInfo(), code, prompt: instruction }
    }
    if (action === 'cancel' || action === 'approve') {
      check(pending && pending.id === data.id, '配对已失效，请刷新', 409)
      if (action === 'cancel') pending = undefined
      else {
        check(pending.status === 'pending' && pending.verify === data.verify, '请核对当前配对请求', 409)
        pending.status = 'approved'
      }
      return { ok: true }
    }
    check(action === 'revoke' || action === 'rotate', '未找到接口', 404)
    const row = clients.find(c => c.id === data.id)
    check(row && row.legacy === (action === 'rotate'), '客户端不存在或已更新，请刷新', 409)
    if (!row.legacy) save(clients.filter(c => c !== row))
    else {
      const replacement = shared(row.scope, true)
      // The profile has already been replaced. Never allow the old credential
      // again, even if the subsequent metadata write fails.
      clients = clients.map(c => c === row ? replacement : c); dirty = true
      save(clients)
    }
    return { ok: true }
  }
  function claim({ code }, ip) {
    expire()
    const invalid = '配对码无效、已使用或已过期'
    check(pending?.status === 'waiting', invalid, 403)
    if (typeof code !== 'string' || !/^\d{8}$/.test(code) || !matches(code, pending.codeHash)) {
      if (++pending.attempts >= 5) pending = undefined
      check(false, invalid, 403)
    }
    const ticket = secret(), verify = digits(6)
    delete pending.codeHash
    Object.assign(pending, { ip, status: 'pending', verify, ticketHash: digest(ticket) })
    return { ticket, verify, scope: pending.scope, expiresAt: pending.expiresAt, remainingMs: Math.max(0, pending.expiresAt - now()) }
  }
  function poll({ ticket }, ip) {
    expire()
    check(pending?.ticketHash && ip === pending.ip && typeof ticket === 'string' && matches(ticket, pending.ticketHash),
      '配对请求已失效', 403)
    if (pending.status !== 'approved') return { status: 'pending' }
    const { name, scope, id } = pending, token = 'sp_client_' + secret()
    save([{ id, name, scope, ip, hash: digest('Bearer ' + token), legacy: false, createdAt: now(), lastSeen: 0 }, ...clients])
    pending = undefined
    return { status: 'approved', scope, token }
  }
  function authorize(auth) {
    if (!auth || auth.length > 96) return
    const hash = Buffer.from(digest(auth), 'hex')
    return clients.find(c => timingSafeEqual(hash, Buffer.from(c.hash, 'hex')))
  }
  function seen(client, ip) {
    check(clients.includes(client), '授权已撤销', 401)
    client.lastSeen = now(); client.ip = ip; dirty = true
  }
  function flush(force = false) {
    expire()
    if (dirty && (force || now() - flushed >= 60000)) save(clients)
  }
  return { admin, claim, poll, authorize, seen, flush, expire }
}
