import { randomBytes, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { createMcpServer } from '../mcp/server.js'
import { check } from './store.js'

export const clientPath = (dir, readOnly = false) => join(dir, readOnly ? 'mcp-http-readonly.json' : 'mcp-http.json')
export const endpoint = ({ httpOnly, host, mcpPort }) => `${httpOnly ? 'http' : 'https'}://${host}:${mcpPort}/mcp`

// The private client profile is also the persistent credential. Never expose it via the web server.
export function readClient(dir, readOnly = false) {
  const fd = openSync(clientPath(dir, readOnly), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = fstatSync(fd)
    if (!st.isFile() || st.uid !== process.getuid() || (st.mode & 0o777) !== 0o600 || st.size > 4096 || st.nlink !== 1)
      throw new Error('请检查 MCP 客户端配置所有者和权限（600）')
    let data
    try { data = JSON.parse(readFileSync(fd, 'utf8')) } catch { /* Do not log JSON fragments. */ }
    const item = data?.mcpServers?.simpost
    const auth = item?.headers?.Authorization
    const pattern = readOnly ? /^Bearer sp_ro_[A-Za-z0-9_-]{43}$/ : /^Bearer sp_rw_[A-Za-z0-9_-]{43}$/
    if (typeof auth !== 'string' || !pattern.test(auth) || item.type !== 'http' || typeof item.url !== 'string')
      throw new Error('MCP 客户端配置无效，拒绝使用')
    return { type: 'http', url: item.url, headers: { Authorization: auth } }
  } finally { closeSync(fd) }
}

export function prepareClient(dir, url, readOnly = false, rotate = false) {
  let existing
  try { existing = readClient(dir, readOnly) } catch (e) { if (e.code !== 'ENOENT') throw e }
  if (!rotate && existing?.url === url) return existing.headers.Authorization
  // Rotate rather than carry credentials across protocol, address or port changes.
  const Authorization = `Bearer sp_${readOnly ? 'ro' : 'rw'}_${randomBytes(32).toString('base64url')}`
  const data = { mcpServers: { simpost: { type: 'http', url, headers: { Authorization } } } }
  const file = clientPath(dir, readOnly), temp = `${file}.${randomUUID()}.tmp`
  writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx', flush: true })
  try { renameSync(temp, file) } catch (e) { unlinkSync(temp); throw e }
  return Authorization
}

export function mcpHandler({ url, clients, socket, sendSocket, allowed, rate, body }) {
  const target = new URL(url)
  return async (req, res) => {
    const { headers, headersDistinct, socket: connection } = req
    const ip = connection.remoteAddress
    check(allowed(ip) && headersDistinct.host?.length === 1 && headers.host === target.host, '地址不允许', 403)
    check(!headersDistinct.origin || (headersDistinct.origin.length === 1 && headers.origin === target.origin), '拒绝跨源请求', 403)
    if (req.url === '/pair/claim' || req.url === '/pair/poll') {
      check(req.method === 'POST', '仅支持 POST', 405)
      const claim = req.url === '/pair/claim'
      rate((claim ? 'pair:' : 'poll:') + ip, claim ? 10 : 90)
      const data = await body(req, 1024)
      return claim ? clients.claim(data, ip) : clients.poll(data, ip)
    }
    check(req.url === '/mcp', '未找到接口', 404)
    rate('mcp:' + ip, 180)
    const client = headersDistinct.authorization?.length === 1 && clients.authorize(headers.authorization)
    if (!client) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="simpost"')
      check(false, '需要有效的 MCP 令牌', 401)
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      check(false, '仅支持 POST', 405)
    }
    const parsedBody = await body(req, 65536)
    clients.seen(client, ip) // Recheck authorization after waiting for the body.
    // A notification cannot acknowledge a dispatch. Require a request ID before any tool runs.
    if (parsedBody.method === 'tools/call') check(parsedBody.id != null, '工具调用需要请求 ID', 400)
    // One stateless server per request: no shared client capabilities, request IDs or session tokens.
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    const server = createMcpServer(socket, client.scope === 'full' ? sendSocket : undefined)
    const forwarded = new Headers()
    for (const name of ['accept', 'content-type', 'mcp-protocol-version']) {
      if (headers[name]) forwarded.set(name, headers[name])
    }
    const request = new Request(url, { method: 'POST', headers: forwarded })
    try {
      await server.connect(transport)
      const response = await transport.handleRequest(request, { parsedBody })
      const type = response.headers.get('content-type')
      if (type) res.setHeader('Content-Type', type)
      res.statusCode = response.status
      res.end(Buffer.from(await response.arrayBuffer()))
    } finally { await server.close() }
  }
}
