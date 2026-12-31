import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// The SQLite download contains sealed copies, never their wrapping key. Demo stores stay in memory.
export function deviceKeys(filename) {
  const memoryKey = filename === ':memory:' ? randomBytes(32) : null
  const path = join(dirname(filename), 'device-keys.secret')
  function key(create) {
    if (memoryKey) return memoryKey
    let fd
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    } catch (e) {
      if (!create || e.code !== 'ENOENT') throw e
      writeFileSync(path, randomBytes(32), { flag: 'wx', mode: 0o600, flush: true })
      return key(false)
    }
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size !== 32) {
        throw new Error('请检查设备密钥保护文件及权限')
      }
      return readFileSync(fd)
    } finally { closeSync(fd) }
  }
  function seal(id, token) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key(true), iv)
    cipher.setAAD(Buffer.from(id))
    return Buffer.concat([iv, cipher.update(token, 'utf8'), cipher.final(), cipher.getAuthTag()])
  }
  function reveal(id, sealed) {
    if (!sealed) return null
    try {
      const cipher = createDecipheriv('aes-256-gcm', key(false), sealed.subarray(0, 12), { authTagLength: 16 })
      cipher.setAAD(Buffer.from(id))
      cipher.setAuthTag(sealed.subarray(-16))
      return Buffer.concat([cipher.update(sealed.subarray(12, -16)), cipher.final()]).toString('utf8')
    } catch { return null } // Lost key or damaged copy must not prevent normal ingestion.
  }
  return { seal, reveal }
}
