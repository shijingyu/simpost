// Merge only into an explicitly designated, private mcpServers JSON file owned by this user.
import { constants, closeSync, fstatSync, linkSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { configDir, dataDir, privateDir, readConfig } from '../src/config.js'
import { endpoint, readClient } from '../src/mcp-http.js'

function merge(file) {
  const config = readConfig()
  privateDir(dataDir)
  const profile = readClient(dataDir)
  if (!config.mcpPort || profile.url !== endpoint(config)) throw new Error('not ready')
  if (!file || !isAbsolute(file) || !file.endsWith('.json') || resolve(file) !== file) throw new Error('invalid path')
  const parent = lstatSync(dirname(file))
  if (!parent.isDirectory() || parent.uid !== process.getuid() || parent.mode & 0o022) throw new Error('unsafe directory')
  // Never put a send-capable token in the source tree or overwrite Simpost's own state.
  const targetDir = realpathSync(dirname(file))
  for (const dir of [configDir, dataDir, resolve(import.meta.dirname, '..')]) {
    const root = realpathSync(dir)
    if (targetDir === root || targetDir.startsWith(root + sep)) throw new Error('protected directory')
  }
  let state, data = {}
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      state = fstatSync(fd)
      if (!state.isFile() || state.uid !== process.getuid() || state.nlink !== 1 || state.mode & 0o022 || state.size > 1048576)
        throw new Error('invalid target')
      data = JSON.parse(readFileSync(fd, 'utf8'))
    } finally { closeSync(fd) }
  } catch (e) { if (e.code !== 'ENOENT') throw e }
  const object = v => v && typeof v === 'object' && !Array.isArray(v)
  if (!object(data) || (Object.hasOwn(data, 'mcpServers') && !object(data.mcpServers))) throw new Error('invalid JSON')
  data.mcpServers ??= {}
  if (Object.hasOwn(data.mcpServers, 'simpost') && !isDeepStrictEqual(data.mcpServers.simpost, profile)) {
    console.error('已有不同的 simpost 连接，已保留。请先确认是否替换。')
    process.exitCode = 1
    return
  }
  data.mcpServers.simpost = profile
  const temp = `${file}.${randomUUID()}.tmp`
  writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx', flush: true })
  try {
    if (state) {
      const current = lstatSync(file)
      if (current.ino !== state.ino || current.dev !== state.dev || current.ctimeMs !== state.ctimeMs) throw new Error('changed')
      renameSync(temp, file)
    } else linkSync(temp, file)
  } finally {
    try { unlinkSync(temp) } catch (e) { if (e.code !== 'ENOENT') throw e }
  }
  console.log('已合并 simpost 完整连接（含短信发送工具）。请重新加载客户端并验证工具列表。')
}

try { merge(process.argv[2]) } catch {
  console.error('未能接入客户端，请检查服务状态、配置格式和目标 JSON 绝对路径及权限。')
  process.exitCode = 1
}
