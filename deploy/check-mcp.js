// Installer health check. Never put a credential in process arguments, output or an HTTP URL.
import http from 'node:http'
import https from 'node:https'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { dataDir, privateDir, readConfig } from '../src/config.js'
import { clientPath, endpoint, readClient } from '../src/mcp-http.js'

async function verify(config, readOnly) {
  const { url, headers } = readClient(dataDir, readOnly)
  if (url !== endpoint(config)) throw new Error('配置与当前监听地址不一致')
  const client = config.httpOnly ? http : https
  const ca = config.httpOnly ? undefined : readFileSync(config.tls.cert)
  async function rpc(id, method, params, version) {
    const h = { ...headers, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' }
    if (version) h['MCP-Protocol-Version'] = version
    const response = await new Promise((resolve, reject) => {
      const req = client.request(url, { ca, method: 'POST', headers: h, agent: false, signal: AbortSignal.timeout(4000) }, resolve)
      req.on('error', reject)
      req.end(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    })
    if (response.statusCode !== (id ? 200 : 202)) { response.destroy(); throw new Error('MCP 状态异常') }
    let data = ''
    response.setEncoding('utf8')
    for await (const chunk of response) {
      data += chunk
      if (data.length > 262144) throw new Error('响应过大')
    }
    if (id) return JSON.parse(data).result
  }
  const init = await rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'simpost-install', version: '1' } })
  if (init.serverInfo.name !== 'simpost' || !init.protocolVersion) throw new Error('MCP 服务不匹配')
  await rpc(undefined, 'notifications/initialized', {}, init.protocolVersion)
  const { tools } = await rpc(2, 'tools/list', {}, init.protocolVersion)
  const expected = ['sms_balance', 'sms_devices', 'sms_list', 'sms_parcels', 'sms_read', 'sms_search', 'sms_statistics', 'sms_unread']
  if (!readOnly) expected.push('sms_send')
  if (tools.map(t => t.name).sort().join(',') !== expected.sort().join(',') ||
      !tools.every(t => t.annotations?.readOnlyHint === (t.name !== 'sms_send')))
    throw new Error('工具列表不匹配')
}

async function run() {
  const config = readConfig()
  if (!config.mcpPort) { console.log('当前配置未启用 HTTP MCP。'); return }
  privateDir(dataDir)
  const until = Date.now() + (process.argv[2] === '--wait' ? 15000 : 0)
  for (;;) {
    try {
      await verify(config, true)
      await verify(config, false)
      console.log(`MCP Streamable HTTP：${endpoint(config)}（9 个工具已验证，未发送短信）`)
      console.log('在其他电脑接入 WorkBuddy 等客户端：登录简信 → 系统与备份 → MCP 客户端接入 → 添加客户端。使用一次性配对码，不要向 AI 发送长期令牌。')
      console.log(`完整配置：${clientPath(dataDir)}\n只读配置（8 个工具）：${clientPath(dataDir, true)}\n均含私有令牌，请勿公开。实际发送须有已启用的网关线路和直发授权。`)
      return
    } catch (e) {
      if (Date.now() >= until || !['ENOENT', 'ECONNREFUSED', 'ECONNRESET'].includes(e.code)) throw e
      await delay(300)
    }
  }
}

try { await run() } catch {
  console.error('MCP 验证未通过，请检查简信服务、独立端口、证书和私有配置权限。')
  process.exitCode = 1
}
