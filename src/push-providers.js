import { createHmac } from 'node:crypto'

// PushPlus credentials belong in the JSON body, never in a URL or header.
export function destination(channel) {
  return channel.type === 'pushplus' ? 'https://www.pushplus.plus/send' : channel.url
}

export function payload(channel, sms) {
  if (channel.type === 'webhook') return sms
  const text = [`发件人：${sms.from}`, `收件号码：${sms.to || '未登记'}`,
    `设备：${sms.device} · 卡槽 ${sms.sim_slot}`, `接收时间：${sms.received_at}`, '', sms.content].join('\n')
  const title = '简信 · 新短信'
  if (channel.type === 'pushplus') {
    const body = { token: channel.token, title, content: text, template: 'txt' }
    if (channel.topic) body.topic = channel.topic
    return body
  }
  // Feishu parses mention tags even in plain text. Do not let inbound SMS
  // trigger group notifications; the original inbox and raw Webhook stay intact.
  const message = [channel.keyword, title, text].filter(Boolean).join('\n').replace(/<(?=\s*\/?\s*at\b)/gi, '＜')
  const body = { msg_type: 'text', content: { text: message } }
  if (channel.secret) {
    body.timestamp = String(Math.floor(Date.now() / 1000))
    body.sign = createHmac('sha256', `${body.timestamp}\n${channel.secret}`).digest('base64')
  }
  return body
}

const reasons = {
  pushplus: { 900: '账号受限，请暂停推送并检查配额', 903: 'Token 无效', 905: '账号未实名认证', 999: '参数校验失败' },
  feishu: { 11232: '发送频率过高', 19021: '请检查签名密钥和服务器时间', 19022: '请检查 IP 白名单', 19024: '请检查机器人关键词' },
}

// Only consume bounded platform replies. Never persist or display free-form
// response fields: errors may include the token, hook path or original SMS.
export function readReceipt(type, res, finish) {
  const statusCode = res.statusCode, name = type === 'pushplus' ? 'PushPlus' : '飞书'
  const invalid = { ok: false, statusCode, error: `${name} 响应无效` }
  const chunks = []
  let size = 0
  res.on('error', () => finish(invalid))
  res.on('data', chunk => {
    size += chunk.length
    if (size > 16384) {
      finish(invalid)
      res.destroy()
    } else chunks.push(chunk)
  })
  res.on('end', () => {
    let data
    try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return finish(invalid) }
    const code = type === 'feishu' && data?.code === undefined ? data?.StatusCode : data?.code
    if (!Number.isSafeInteger(code) || Math.abs(code) > 99999999) return finish(invalid)
    if (code === (type === 'pushplus' ? 200 : 0)) return finish({ ok: true, statusCode, error: null })
    const error = `${name} ${code} · ${reasons[type][code] || '平台拒绝请求'}`
    finish({ ok: false, statusCode, error, permanent: type === 'pushplus' && code === 900 })
  })
}
