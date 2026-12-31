import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Only the browser holds a bearer token. This index is private and separate
// from inbox.sqlite so Web backups never export login sessions.
const key = token => createHash('sha256').update(token || '').digest('hex')
const limit = 64
export function openSessions(dir, salt) {
  const path = join(dir, 'sessions.json')
  let rows = new Map()
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat) {
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077) throw new Error('会话文件应为当前用户私有文件')
    const saved = JSON.parse(readFileSync(path, 'utf8'))
    // A CLI password reset also generates a fresh salt.
    if (saved.salt === salt) {
      for (const [hash, until] of saved.entries) {
        if (/^[0-9a-f]{64}$/.test(hash) && Number.isSafeInteger(until) && until > Date.now() && rows.size < limit) {
          rows.set(hash, { until, remember: true })
        }
      }
    }
  }
  function replace(next) {
    const entries = []
    for (const [hash, row] of next) if (row.remember) entries.push([hash, row.until])
    if (entries.length || [...rows.values()].some(row => row.remember)) {
      const temp = `${path}.${randomUUID()}.tmp`
      writeFileSync(temp, JSON.stringify({ salt, entries }), { mode: 0o600, flag: 'wx', flush: true })
      try { renameSync(temp, path) } catch (error) { unlinkSync(temp); throw error }
    }
    rows = next
  }
  function expire() {
    for (const [hash, row] of rows) if (row.until <= Date.now()) rows.delete(hash)
  }
  return {
    expire,
    active: token => rows.get(key(token))?.until > Date.now(),
    issue(previous, days) {
      expire()
      const next = new Map(rows), token = randomBytes(32).toString('hex')
      const age = days ? days * 86400 : 12 * 3600
      next.delete(key(previous))
      if (next.size >= limit) next.delete(next.keys().next().value)
      next.set(key(token), { until: Date.now() + age * 1000, remember: !!days })
      replace(next)
      return { token, age }
    },
    revoke(token) {
      const next = new Map(rows)
      next.delete(key(token))
      replace(next)
    },
    reset(newSalt) {
      // Password change already committed. Never keep an active session even
      // if cleanup fails: stale disk entries cannot match the new salt.
      salt = newSalt
      try { replace(new Map()) } catch { rows.clear(); console.error('清理过期会话文件失败') }
    },
  }
}
