import { randomBytes, scryptSync, timingSafeEqual, scrypt } from 'node:crypto'
import { promisify } from 'node:util'
import { homedir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { isIPv4 } from 'node:net'
import { lstatSync, mkdirSync, readFileSync } from 'node:fs'

export const configDir = process.env.SIMPOST_CONFIG_DIR || join(homedir(), '.config/simpost')
export const configPath = join(configDir, 'config.json')
export const dataDir = process.env.SIMPOST_DATA_DIR || join(homedir(), '.local/state/simpost')

export function privateDir(dir) {
  if (!isAbsolute(dir)) throw new Error('请使用绝对目录')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dir)
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077) throw new Error(`目录需归当前用户所有，权限 700：${dir}`)
}
export function newLogin() {
  const password = randomBytes(21).toString('base64url'), salt = randomBytes(16).toString('hex')
  const digest = scryptSync(password, salt, 32).toString('hex')
  return { password, auth: { salt, digest } }
}
const derive = promisify(scrypt)
export async function passwordAuth(password) {
  const salt = randomBytes(16).toString('hex')
  return { salt, digest: (await derive(password, salt, 32)).toString('hex') }
}
export async function authenticate(password, { salt, digest }) {
  if (typeof password !== 'string' || !password.length || password.length > 256) return false
  return timingSafeEqual(await derive(password, salt, 32), Buffer.from(digest, 'hex'))
}

function local(ip) {
  return typeof ip === 'string' && isIPv4(ip) && /^(?:127\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip)
}
const numberOf = ip => ip.split('.').reduce((a, v) => (a << 8) | Number(v), 0)
export function network(host, prefix) {
  if (!local(host) || !Number.isInteger(prefix) || prefix < 8 || prefix > 32) throw new Error('只允许回环或私有 IPv4，子网前缀 8–32')
  const mask = -1 << (32 - prefix)
  return ip => local(ip) && (ip.startsWith('127.') || !host.startsWith('127.') && ((numberOf(ip) ^ numberOf(host)) & mask) === 0)
}

export function readConfig() {
  privateDir(configDir)
  const stat = lstatSync(configPath)
  if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077) throw new Error('配置文件需要 600 权限并归当前用户所有')
  let c
  try { c = JSON.parse(readFileSync(configPath, 'utf8')) } catch { throw new Error('配置 JSON 格式错误') }
  network(c.host, c.prefix)
  const port = v => Number.isInteger(v) && v > 0 && v < 65536
  if (!port(c.port) || (c.httpIngestPort !== 0 && (!port(c.httpIngestPort) || c.port === c.httpIngestPort))) throw new Error('监听端口无效')
  if (c.mcpPort !== undefined && c.mcpPort !== 0 && (!port(c.mcpPort) || c.mcpPort < 1024 ||
      [c.port, c.httpIngestPort, c.reception?.httpsEnabled && c.reception.httpsPort].includes(c.mcpPort)))
    throw new Error('MCP 需要独立端口（1024–65535），不能与管理端口或接收端口冲突')
  if (!/^[a-f0-9]{32}$/.test(c.auth?.salt) || !/^[a-f0-9]{64}$/.test(c.auth?.digest)) throw new Error('请重置管理员密码')
  if (c.httpOnly !== undefined && typeof c.httpOnly !== 'boolean') throw new Error('httpOnly 必须为布尔值')
  if (!c.timezone || (!c.httpOnly && (!isAbsolute(c.tls?.cert || '') || !isAbsolute(c.tls?.key || '')))) throw new Error('缺少时区或 TLS 绝对路径')
  new Intl.DateTimeFormat('zh-CN', { timeZone: c.timezone })
  return c
}
