import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../deploy/pair-mcp.js', import.meta.url))
const code = '00123456', ticket = 'x'.repeat(43), token = 'sp_client_' + 'z'.repeat(43)
const names = ['sms_unread', 'sms_devices', 'sms_list', 'sms_balance', 'sms_search', 'sms_read', 'sms_statistics', 'sms_parcels']

async function fixture(t, { secure = false, scope = 'read', pending = false, onClaim, badList, redirect } = {}) {
  const base = join(realpathSync(tmpdir()), 'sp-pair-'), home = mkdtempSync(base)
  const log = [], file = join(home, 'client.json'), dir = join(home, '.workbuddy')
  let server, pin
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve))
    assert.ok(home.startsWith(base) && home.length === base.length + 6 && realpathSync(home) === home)
    rmSync(home, { recursive: true })
  })
  async function handle(req, res) {
    const parts = []
    for await (const part of req) parts.push(part)
    const input = JSON.parse(Buffer.concat(parts))
    log.push({ path: req.url, input, auth: req.headers.authorization })
    const reply = data => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data)) }
    if (redirect) { res.writeHead(307, { Location: '/other' }); return res.end(token) }
    if (req.url === '/pair/claim') {
      onClaim?.(file)
      // The server clock is behind the client. Only the remaining duration is portable.
      return reply({ ticket, scope, verify: '000123', expiresAt: Date.now() - 60000, remainingMs: 240000 })
    }
    if (req.url === '/pair/poll') {
      if (pending) { pending = false; return reply({ status: 'pending' }) }
      return reply({ status: 'approved', token, scope })
    }
    if (input.method === 'notifications/initialized') { res.writeHead(202); return res.end() }
    const list = scope === 'full' || badList ? [...names, 'sms_send'] : names
    reply({ jsonrpc: '2.0', id: input.id, result: input.method === 'initialize'
      ? { protocolVersion: '2025-06-18', serverInfo: { name: 'simpost', version: '1' } }
      : { tools: list.map(name => ({ name, annotations: { readOnlyHint: name !== 'sms_send' } })) } })
  }
  if (secure) {
    const key = join(home, 'pair.key'), cert = join(home, 'pair.crt')
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '2', '-subj',
      '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-addext', 'basicConstraints=critical,CA:FALSE',
      '-keyout', key, '-out', cert], { stdio: 'pipe' })
    pin = new X509Certificate(readFileSync(cert)).fingerprint256.replaceAll(':', '')
    server = https.createServer({ cert: readFileSync(cert), key: readFileSync(key) }, handle)
  } else server = http.createServer(handle)
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const url = `http${secure ? 's' : ''}://127.0.0.1:${server.address().port}/mcp`
  const run = async (args, line = code) => {
    const proc = spawn(process.execPath, [cli, ...args], { cwd: home, timeout: 18000,
      env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH } })
    let output = ''
    for (const stream of [proc.stdout, proc.stderr]) stream.on('data', data => { output += data.toString() })
    proc.stdin.end(line + '\n')
    const [exit] = await once(proc, 'close')
    assert.ok(exit !== null && ![token, code, ticket, 'existing-secret'].some(secret => output.includes(secret)))
    return { output, exit }
  }
  const plain = ['--url', url, '--http-only', '--config', file]
  return { home, file, dir, pin, url, log, run, plain }
}

test('配对 CLI：WorkBuddy 用户级配置；保留前导零、等待批准、只握手和列出九个工具', async t => {
  const { dir, log, url, run } = await fixture(t, { scope: 'full', pending: true })
  const { output, exit } = await run(['--workbuddy', '--url', url, '--http-only'])
  assert.equal(exit, 0, output)
  assert.match(output, /核对码：000123/); assert.match(output, /9 个工具已验证/)
  assert.deepEqual(log.map(x => x.path), ['/pair/claim', '/pair/poll', '/pair/poll', '/mcp', '/mcp', '/mcp'])
  assert.deepEqual(log.slice(0, 3).map(x => x.input), [{ code }, { ticket }, { ticket }])
  assert.ok(log.slice(0, 3).every(x => !x.auth))
  assert.deepEqual(log.slice(3).map(x => x.input.method), ['initialize', 'notifications/initialized', 'tools/list'])
  const auth = 'Bearer ' + token
  assert.ok(log.slice(3).every(x => x.auth === auth))
  const target = join(dir, 'mcp.json')
  assert.equal(statSync(target).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(readFileSync(target)), { mcpServers: { simpost: { type: 'http', url, headers: { Authorization: auth } } } })
})

test('配对 CLI：HTTPS 指纹验证在发送请求前完成；只读连接安全合并', async t => {
  const { file, pin, log, url, run } = await fixture(t, { secure: true })
  const base = ['--url', url, '--config', file, '--type', 'streamable-http']
  const existing = { settings: { theme: 'dark' }, mcpServers: { other: { command: 'existing-secret' } } }
  writeFileSync(file, JSON.stringify(existing))
  assert.equal((await run(base)).exit, 1)
  assert.equal((await run([...base, '--fingerprint', '0'.repeat(64)])).exit, 1)
  assert.equal(log.length, 0)
  const { exit, output } = await run([...base, '--fingerprint', pin])
  assert.equal(exit, 0, output); assert.match(output, /8 个工具已验证/)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const profile = { type: 'streamable-http', url, headers: { Authorization: 'Bearer ' + token } }
  assert.deepEqual(JSON.parse(readFileSync(file)), { ...existing, mcpServers: { ...existing.mcpServers, simpost: profile } })
})

test('配对 CLI：拒绝明文降级、非法地址、配对码参数、配置冲突、符号链接和仓库', async t => {
  const { home, file, log, url, run, plain } = await fixture(t)
  assert.equal((await run(['--url', url, '--config', file])).exit, 1)
  assert.equal((await run([...plain, '--code', code])).exit, 1)
  assert.equal((await run([...plain, '--fingerprint', '0'.repeat(64)])).exit, 1)
  for (const override of ['http://127.1/mcp', 'http://user@127.0.0.1/mcp', url + '?code=' + code, 'http://localhost/mcp', 'http://203.0.113.1/mcp']) {
    const result = await run(['--url', override, '--http-only', '--config', file], 'invalid')
    assert.equal(result.exit, 1); assert.match(result.output, /IPv4/)
  }
  assert.equal((await run(plain, '1234')).exit, 1)
  for (const invalid of ['{', '[]', '{"mcpServers":[]}', '{"mcpServers":{"simpost":{"command":"existing-secret"}}}']) {
    writeFileSync(file, invalid)
    assert.equal((await run(plain)).exit, 1)
    assert.equal(readFileSync(file, 'utf8'), invalid)
  }
  writeFileSync(file, '{}')
  const link = join(home, 'link.json')
  symlinkSync(file, link)
  assert.equal((await run([...plain.slice(0, -1), link])).exit, 1)
  mkdirSync(join(home, '.git'))
  assert.equal((await run(plain)).exit, 1)
  assert.equal(log.length, 0)
})

test('配对 CLI：不跟随重定向，不输出服务端错误正文', async t => {
  const { log, run, plain } = await fixture(t, { redirect: true })
  const { exit, output } = await run(plain)
  assert.equal(exit, 1); assert.match(output, /307/); assert.equal(log.length, 1)
})

test('配对 CLI：拒绝覆盖并发修改或接受错误权限；已批准后提示撤销', async t => {
  await Promise.all([true, false].map(async badList => {
    const { file, run, plain } = await fixture(t, { badList,
      onClaim: badList ? undefined : file => writeFileSync(file, '{"edited":true}') })
    writeFileSync(file, '{}')
    const { exit, output } = await run(plain)
    assert.equal(exit, 1); assert.match(output, /撤销/); assert.match(output, badList ? /工具列表/ : /配置发生变化/)
    assert.equal(readFileSync(file, 'utf8'), badList ? '{}' : '{"edited":true}')
  }))
})
