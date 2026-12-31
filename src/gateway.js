import http from 'node:http'
import https from 'node:https'
import { isIPv4 } from 'node:net'

const maxBytes = 64 * 1024
const variables = /\{\{(from|to|text|slot|requestId)\}\}/g
const unsafe = new Set(['__proto__', 'prototype', 'constructor'])

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 })
}

function endpoint(value) {
  // Validate the original authority before URL parsing can normalize shorthand,
  // hexadecimal, octal, credentials, backslashes or whitespace into an IP.
  const match = typeof value === 'string' && value.length <= 2048 &&
    /^(https?):\/\/([0-9.]+)(?::([1-9]\d{0,4}))?(?:\/(?!\/)[^?#]*)?$/i.exec(value)
  if (!match || /[\x00-\x20\x7f\\]|%(?:00|0a|0d|5c)/i.test(value) || Number(match[3]) > 65535) {
    fail('请填写有效的 HTTP(S) 网关地址，不含凭据、查询参数或片段')
  }
  const host = match[2]
  if (!isIPv4(host) || !(host === '127.0.0.1' || /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host))) {
    fail('网关地址只允许局域网私有 IPv4 或 127.0.0.1')
  }
  const url = URL.parse(value)
  if (!url || url.hostname !== host) fail('网关地址无效')
  return url
}

function render(template, values) {
  if (typeof template !== 'string' || template.length > 4096) fail('网关模板应为最多 4096 字符的 JSON 对象')
  let body
  try { body = JSON.parse(template) } catch { fail('网关模板 JSON 格式有误') }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('网关模板需要一个 JSON 对象')
  const seen = new Set()
  function walk(node, depth) {
    if (depth > 12) fail('网关模板嵌套不能超过 12 层')
    for (const [key, value] of Object.entries(node)) {
      if (/\{\{|\}\}/.test(key) || key.split(/[.\[\]]/).some(part => unsafe.has(part))) fail('网关模板字段名无效')
      if (value && typeof value === 'object') walk(value, depth + 1)
      if (typeof value === 'number' && !Number.isFinite(value)) fail('网关模板数值无效')
      if (typeof value !== 'string') continue
      if (/\{\{\{|\}\}\}/.test(value) || /\{\{|\}\}/.test(value.replace(variables, ''))) fail('网关模板包含未知变量或括号不匹配')
      // Substitute only the original string leaves, never raw JSON or previously
      // substituted values. Characters including quotes and $& stay literal.
      node[key] = value.replace(variables, (_, name) => {
        seen.add(name)
        if (!values) return ''
        if (typeof values[name] !== 'string' && !Number.isSafeInteger(values[name])) fail('缺少网关模板所需的参数')
        return String(values[name])
      })
    }
  }
  walk(body, 1)
  if (!seen.has('to') || !seen.has('text')) fail('网关模板必须包含 {{to}} 和 {{text}}')
  if (Buffer.byteLength(JSON.stringify(body)) > maxBytes) fail('网关请求过大，请精简模板或短信')
  return body
}

function prepare(route, message) {
  const url = endpoint(route?.url)
  if (!['none', 'bearer', 'x-api-key'].includes(route.auth)) fail('网关鉴权方式无效')
  if (!['http', 'ok', 'code0'].includes(route.success)) fail('网关成功条件无效')
  const body = render(route.template, message && { ...message, slot: route.slot })
  return { url, body }
}

export function validateGateway(route) {
  prepare(route)
}

function headers(auth, key) {
  const result = { 'Content-Type': 'application/json; charset=utf-8' }
  if (auth === 'bearer') result.Authorization = `Bearer ${key}`
  if (auth === 'x-api-key') result['X-API-Key'] = key
  return result
}

export function previewGateway(route, message) {
  const { body } = prepare(route, message)
  return { url: route.url, headers: headers(route.auth, '[已隐藏]'), body }
}

const accepted = { status: 'accepted', detail: '网关已受理，不代表短信已送达' }
const rejected = { status: 'rejected', detail: '网关拒绝请求，请检查设备和配置' }
const unknown = { status: 'unknown', detail: '无法确认发送结果，请核对设备记录，勿重复发送' }

function classify(status, success, bytes) {
  if (status >= 400 && status < 500 && ![408, 409].includes(status)) return rejected
  if (status < 200 || status >= 300) return unknown
  if (success === 'http') return accepted
  try {
    const result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (success === 'ok' && typeof result?.ok === 'boolean') return result.ok ? accepted : rejected
    if (success === 'code0' && Number.isSafeInteger(result?.code)) return result.code === 0 ? accepted : rejected
  } catch { /* Never expose a remote error, raw response or credentials. */ }
  return unknown
}

// One direct POST. Do not follow redirects, use proxy settings or retry even on
// ambiguous errors: the gateway may have sent an SMS before losing the reply.
function post(url, options, payload, success) {
  return new Promise(resolve => {
    const client = url.protocol === 'https:' ? https : http
    const req = client.request(url, { method: 'POST', headers: options, agent: false, rejectUnauthorized: true })
    const timer = setTimeout(() => finish(unknown), 5000)
    function finish(result) {
      clearTimeout(timer)
      resolve({ ...result })
      req.destroy()
    }
    req.on('error', () => finish(unknown))
    req.on('response', res => {
      const chunks = []
      let size = 0
      res.on('error', () => finish(unknown))
      res.on('data', chunk => {
        size += chunk.length
        if (size > maxBytes) return finish(unknown)
        chunks.push(chunk)
      })
      res.on('end', () => finish(res.complete ? classify(res.statusCode, success, Buffer.concat(chunks)) : unknown))
    })
    req.end(payload)
  })
}

export async function deliverGateway(route, message) {
  let request
  try {
    if (!message) fail('缺少短信参数')
    request = prepare(route, message)
    if (route.auth !== 'none' && (typeof route.key !== 'string' || !/^[!-~]{1,512}$/.test(route.key))) fail('网关密钥无效')
  } catch { return { status: 'rejected', detail: '网关配置或请求无效，未发送' } }
  const payload = Buffer.from(JSON.stringify(request.body))
  const options = { ...headers(route.auth, route.key), 'Content-Length': payload.length }
  try { return await post(request.url, options, payload, route.success) } catch { return { ...unknown } }
}
