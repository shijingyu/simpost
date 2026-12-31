import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join, isAbsolute } from 'node:path'
import { X509Certificate, createPrivateKey } from 'node:crypto'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { configDir, configPath, dataDir, network, newLogin, privateDir, readConfig } from './config.js'

process.umask(0o077)
function certificate(host) {
  const { SIMPOST_CERT: customCert, SIMPOST_KEY: customKey } = process.env
  if (customCert || customKey) {
    if (!customCert || !customKey || !isAbsolute(customCert) || !isAbsolute(customKey)) throw new Error('请同时提供证书和私钥的绝对路径')
    const cert = new X509Certificate(readFileSync(customCert))
    if (!cert.checkIP(host) || !cert.checkPrivateKey(createPrivateKey(readFileSync(customKey)))) throw new Error('证书不匹配 IP 或私钥')
    return { key: customKey, cert: customCert }
  }
  const key = join(configDir, 'server.key'), cert = join(configDir, 'server.crt')
  if (existsSync(key) || existsSync(cert)) throw new Error('证书或密钥已存在，不覆盖；请备份后再初始化')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '365',
    '-subj', `/CN=${host}`, '-addext', `subjectAltName=IP:${host}`, '-addext', 'basicConstraints=critical,CA:FALSE',
    '-keyout', key, '-out', cert], { stdio: 'pipe' })
  return { key, cert }
}

// Pick once at installation, not at every restart: remote clients need a stable URL.
async function choosePort(config) {
  for (let port = 8090; port <= 8099; port++) {
    if ([config.port, config.httpIngestPort, config.reception?.httpsPort, config.reception?.httpPort].includes(port)) continue
    const probe = createServer(socket => socket.destroy())
    try {
      probe.listen(port, config.host)
      await once(probe, 'listening')
      await new Promise(resolve => probe.close(resolve))
      return port
    } catch (err) { if (err.code !== 'EADDRINUSE') throw err }
  }
  throw new Error('没有可用的独立 MCP 端口（8090–8099）')
}

async function run() {
  const args = process.argv.slice(2)
  const httpOnly = args[0] === 'init' && args.at(-1) === '--http-only'
  if (httpOnly) args.pop()
  const [action, host = '127.0.0.1', prefix = '24'] = args
  privateDir(configDir)
  privateDir(dataDir)
  if (action === 'enable-mcp') {
    const current = readConfig()
    if (current.mcpPort !== undefined) {
      console.log(current.mcpPort ? `保留原 MCP 端口 ${current.mcpPort}` : '保留已关闭的 HTTP MCP 设置')
      return
    }
    const mcpPort = await choosePort(current)
    const { configWriter } = await import('./receive.js')
    configWriter(configPath, current)({ mcpPort })
    console.log(`已配置 MCP 端口 ${mcpPort}，启动服务后生效。`)
    return
  }
  const { password, auth } = newLogin()
  let config
  if (action === 'init') {
    if (existsSync(configPath)) throw new Error('已初始化，拒绝覆盖配置；重置密码请用 reset-password')
    network(host, Number(prefix))
    config = { host, prefix: Number(prefix), port: 8088, httpIngestPort: 0, timezone: 'Asia/Shanghai',
      mcpPort: await choosePort({ host, port: 8088 }),
      ...(httpOnly ? { httpOnly: true } : { tls: certificate(host) }), auth,
      mqtt: { enabled: false, host: '127.0.0.1', port: 1883, username: '', password: '', topicPrefix: 'simpost/sms' },
      wechat: { command: 'wx', account: '', recipient: '', tokenFile: '' } }
    writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', { flag: 'wx' })
  } else if (action === 'reset-password') {
    config = { ...readConfig(), auth }
    writeFileSync(configPath + '.new', JSON.stringify(config, null, 2) + '\n', { flag: 'wx' })
    renameSync(configPath + '.new', configPath)
  } else throw new Error('用法：node src/admin.js init [局域网 IPv4] [前缀位数] [--http-only] | enable-mcp | reset-password')
  if (config.httpOnly) console.warn('注意：HTTP 会明文传输登录密码、短信与密钥，仅限可信隔离内网。')
  console.log(`配置：${configPath}\n入口：${config.httpOnly ? 'http' : 'https'}://${config.host}:${config.port}/\n管理员密码（只显示一次，妥善保存）：${password}`)
  if (action === 'reset-password') console.log('请重启服务以应用新密码并清除所有现有登录会话。')
}
try { await run() } catch (err) { console.error(err.message); process.exitCode = 1 }
