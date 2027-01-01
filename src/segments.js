import { createHash } from 'node:crypto'

const ttl = 24 * 60 * 60 * 1000
const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex')

function requirePart(ok, message = '长短信分组标识、分段总数或序号无效', status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status })
}

function validate(part) {
  const number = n => (typeof n === 'string' || typeof n === 'number') && /^[1-9]\d{0,2}$/.test(n)
  requirePart(part && (typeof part.id === 'string' || Number.isSafeInteger(part.id)) &&
    String(part.id).trim() && String(part.id).length <= 128 && String(part.id).isWellFormed() &&
    !/[\x00-\x1f\x7f]/.test(part.id) && number(part.total) && number(part.index) &&
    +part.total >= 2 && +part.total <= 255 && +part.index <= +part.total)
  return { id: String(part.id), total: +part.total, index: +part.index }
}

// Never guess from timestamps or content. Partial or ambiguous metadata is an
// error: treating such fragments as ordinary messages would deliver them early.
export function readMultipart(sources) {
  const parts = []
  for (const source of sources) {
    if (Object.hasOwn(source, 'multipart')) parts.push(source.multipart)
    for (const keys of [['concatRef', 'concatTotal', 'concatSeq'], ['concat_ref', 'concat_total', 'concat_seq']]) {
      if (keys.some(key => Object.hasOwn(source, key))) {
        const [id, total, index] = keys.map(key => source[key])
        parts.push({ id, total, index })
      }
    }
  }
  if (!parts.length) return null
  requirePart(parts.length === 1, '请只提供一组长短信分段信息')
  return validate(parts[0])
}

export function createAssembler(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS sms_segments (
    groupId TEXT PRIMARY KEY, deviceId TEXT NOT NULL, expiresAt INTEGER NOT NULL, parts TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS segments_expire ON sms_segments(expiresAt)`)
  const prune = db.prepare('DELETE FROM sms_segments WHERE expiresAt<=?')
  const expire = () => prune.run(Date.now())
  expire()

  // Called inside the inbox transaction, after device authentication. Consuming
  // the final fragment and enqueuing the complete message commit together.
  function append({ deviceId, sim, sender, content, receivedAt, multipart }) {
    const { id, total, index } = validate(multipart)
    const groupId = digest([deviceId, sim, sender, id])
    expire()
    const row = db.prepare('SELECT parts FROM sms_segments WHERE groupId=?').get(groupId)
    if (!row) {
      const { local, count } = db.prepare('SELECT count(*) FILTER(WHERE deviceId=?) local, count(*) count FROM sms_segments').get(deviceId)
      requirePart(local < 64 && count < 256, '待拼接的长短信过多，请稍后重试', 429)
    }
    const parts = row ? JSON.parse(row.parts) : Array(total).fill(null)
    const previous = parts[index - 1]
    requirePart(parts.length === total && (!previous || previous.content === content), '同组长短信分段冲突', 409)
    if (previous) return { pending: true, duplicate: true }
    parts[index - 1] = { content, receivedAt }
    const joined = parts.map(part => part?.content).join('')
    requirePart(joined.length <= 8192, '长短信拼接后超过长度限制')
    if (parts.includes(null)) {
      db.prepare(`INSERT INTO sms_segments VALUES(?,?,?,?) ON CONFLICT(groupId) DO UPDATE SET parts=excluded.parts`)
        .run(groupId, deviceId, Date.now() + ttl, JSON.stringify(parts))
      return { pending: true, duplicate: false }
    }
    requirePart(joined.trim(), '长短信正文不能为空')
    db.prepare('DELETE FROM sms_segments WHERE groupId=?').run(groupId)
    // Segment IDs may differ, and arrival order may change on replay.
    return { content: joined, receivedAt: parts[0].receivedAt, externalId: 'mp:' + digest([groupId, joined]) }
  }
  return { append, expire }
}
