import { createConnection, isIPv4 } from 'node:net';
import { MqttClient } from 'mqtt';
import { readMultipart } from './segments.js';

const MAX_BYTES = 64 * 1024;
const DEVICE_ID = /^[A-Za-z0-9_-]{1,48}$/;
const WEBHOOK = /^\/api\/webhook\/sms(?:\/([A-Za-z0-9_-]{1,48}))?\/?$/;
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const KEY_HEADERS = ['X-Device-Key', 'Device-Key', 'DeviceKey', 'Token', 'X-Token'];
const KEY_FIELDS = ['token', 'Token', 'deviceKey', 'device_key'];
const aliases = {
  sender: ['sender', 'from', 'number', 'phone', 'address', 'mobile', 'phoneNumber', 'phone_number', 'from_number', 'send_from', '发件人', '发送方', '来源号码'],
  content: ['content', 'message', 'text', 'body', 'msg', 'sms_body', 'smsBody', '短信内容', '内容'],
  sim: ['sim', 'sim_name', 'simName', 'simId', 'sim_id', 'simSlot', 'sim_slot', 'slot', 'simInfo', 'sim_info', '卡槽'],
  receivedAt: ['receivedAt', 'received_at', 'timestamp', 'time', 'date', 'receive_time', 'receiveTime', 'send_time', '接收时间'],
  externalId: ['externalId', 'external_id', 'messageId', 'message_id', 'msgId', 'msg_id', 'sms_id', 'smsId'],
};

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function safeKey(key) {
  if (key.split(/[.\[\]]/).some(part => FORBIDDEN.has(part))) fail('不安全的字段名');
}

export function validateMapping(mapping) {
  if (!mapping || typeof mapping !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(mapping))) {
    fail('字段映射必须是 JSON 对象');
  }
  const normalized = {};
  for (const [name, value] of Object.entries(mapping)) {
    if (name !== 'token' && !Object.hasOwn(aliases, name)) fail('未知的映射字段');
    if (typeof value !== 'string' || value.length > 256) fail('映射路径应为不超过 256 字符的字符串');
    const path = value.trim();
    if (!path) continue;
    safeKey(path);
    if (path.split('.').some(key => !key.trim()) || /[\x00-\x1f\[\]]/.test(path)) fail('请使用点号分隔字段路径');
    normalized[name] = path;
  }
  if (/^(?:(?:data|sms)\.)?(?:multipart(?:\..*)?|concat(?:Ref|Total|Seq|_ref|_total|_seq))$/.test(normalized.token)) {
    fail('密钥路径与长短信分段字段冲突');
  }
  for (const name of Object.keys(aliases)) {
    const secret = normalized.token;
    const path = normalized[name];
    if (path && (KEY_FIELDS.includes(path) || path.endsWith('.token') || path === secret)) fail('密钥不可作为短信字段');
    if (secret && aliases[name].includes(secret.replace(/^(?:data|sms)\./, ''))) fail('密钥路径与短信别名冲突');
  }
  return normalized;
}

function jsonObject(text) {
  let data;
  try { data = JSON.parse(text); } catch { fail('JSON 格式错误'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('需要单条 JSON 对象');
  // Walk iteratively: even a deeply nested untrusted document cannot overflow the stack.
  const stack = [data];
  while (stack.length) {
    for (const [key, value] of Object.entries(stack.pop())) {
      safeKey(key);
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return data;
}

function params(entries) {
  const data = Object.create(null);
  for (const [key, value] of entries) {
    safeKey(key);
    if (Object.hasOwn(data, key)) fail('不允许重复参数');
    data[key] = value;
  }
  return data;
}

function utf8(buffer) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { fail('请使用 UTF-8 编码'); }
}

async function readBody(req) {
  if (Number(req.headers['content-length']) > MAX_BYTES) fail('请求体过大', 413);
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') fail('不支持压缩请求', 415);
  const chunks = [];
  let size = 0;
  // Don't destroy the socket on an early exit: the server still needs to send 413.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_BYTES) fail('请求体过大', 413);
    chunks.push(bytes);
  }
  if (!size) return { body: {} };
  const text = utf8(Buffer.concat(chunks));
  const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  return parseBody(text, type);
}

function parseBody(text, type) {
  if (type === 'application/json' || type.endsWith('+json') || (!type && text.trimStart().startsWith('{'))) return { body: jsonObject(text) };
  if (type === 'application/x-www-form-urlencoded') return { body: params(new URLSearchParams(text)) };
  if (type === 'text/plain' || !type) return { body: { content: text }, plain: true };
  fail('仅支持 JSON、表单或纯文本', 415);
}

function field(obj, path) {
  if (typeof path !== 'string' || !path) fail('字段映射无效');
  safeKey(path);
  for (const key of path.split('.')) {
    if (!key || !obj || typeof obj !== 'object' || !Object.hasOwn(obj, key)) return undefined;
    obj = obj[key];
  }
  return obj;
}

function single(values, message, status = 400) {
  const present = values.filter(v => v !== undefined);
  if (present.some(v => typeof v !== 'string' || v !== present[0])) fail(message, status);
  return present[0];
}

function scalar(value, name, max, fallback, preserve = false, allowWhitespace = false) {
  if (value === undefined || value === null || value === '') {
    if (fallback !== undefined) return fallback;
    fail(`缺少${name}`);
  }
  if (Number.isSafeInteger(value)) value = String(value);
  if (typeof value !== 'string' || (!allowWhitespace && !value.trim()) || value.length > max || value.includes('\0') || !value.isWellFormed()) fail(`${name}格式或长度错误`);
  return preserve ? value : value.trim();
}

function timestamp(value) {
  if (value === undefined || value === null || value === '') return Date.now();
  let ms;
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) {
    ms = Number(value);
    if (ms < 1e11) ms *= 1000;
  } else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(value)) {
    const day = value.slice(0, 10);
    const date = Date.parse(day);
    if (Number.isFinite(date) && new Date(date).toISOString().startsWith(day)) ms = Date.parse(value.replace(' ', 'T'));
  }
  if (!Number.isSafeInteger(ms) || ms < Date.UTC(2000, 0, 1) || ms > Date.now() + 86400000) fail('接收时间无效或超出范围');
  return ms;
}

function resolveDeviceId(body, query, id, headerId) {
  const deviceId = single([id, headerId, body.device_id, body.deviceId, query.device_id, query.deviceId], '设备编号冲突或无效');
  if (!deviceId || !DEVICE_ID.test(deviceId)) fail('请提供有效设备编号');
  return deviceId;
}

function normalizeMessage(body, query, mapping, sender) {
  const sources = [body, body.data, body.sms, query].filter(source => source && typeof source === 'object');
  const multipart = readMultipart(sources);
  function get(name) {
    if (Object.hasOwn(mapping, name)) return field(body, mapping[name]) ?? field(query, mapping[name]);
    // Some apps put the recipient's own phone number outside the nested SMS.
    if (name === 'sender') {
      for (const source of sources) if (Object.hasOwn(source, 'sender')) return source.sender;
    }
    for (const source of sources) {
      for (const alias of aliases[name]) if (Object.hasOwn(source, alias)) return source[alias];
    }
  }
  return {
    sender: scalar(get('sender') ?? sender, '发件人', 96),
    content: scalar(get('content'), '短信内容', 8192, undefined, true, !!multipart),
    ...(multipart ? { multipart } : {}),
    sim: scalar(get('sim'), 'SIM', 64, 'sim1'),
    receivedAt: timestamp(get('receivedAt')),
    externalId: scalar(get('externalId'), '外部编号', 128, ''),
  };
}

// Only fixed labels may reach the admin log, never arbitrary headers or field paths.
function headerKeys(req) {
  const keys = [];
  for (const label of KEY_HEADERS) {
    const name = label.toLowerCase();
    if (req.headersDistinct?.[name]?.length > 1) keys.push([`${label}（重复）`, null]);
    else if (req.headers[name] !== undefined) keys.push([label, req.headers[name]]);
  }
  const auth = req.headers.authorization;
  if (auth !== undefined) {
    const match = /^(Bearer|Token) +([^\s,]+)$/i.exec(auth);
    if (req.headersDistinct?.authorization?.length > 1) keys.push(['Authorization（重复）', null]);
    else if (match) keys.push([match[1].toLowerCase() === 'bearer' ? 'Bearer' : 'Authorization: Token', match[2]]);
    else if (/^[\w-]+$/.test(auth)) keys.push(['Authorization（无前缀）', auth]);
    else keys.push(['Authorization（格式错误）', null]);
  }
  return keys;
}

function ingest(ctx, body, { id, headerId, req, query = {}, sender }) {
  const deviceId = resolveDeviceId(body, query, id, headerId);
  const device = ctx.getDevice(deviceId);
  if (device?.id !== deviceId) fail('设备或密钥无效', 401);
  const mapping = validateMapping(device.mapping ?? {});
  const keys = req ? headerKeys(req) : [];
  const fields = req ? KEY_FIELDS : ['token'];
  for (const name of fields) if (Object.hasOwn(body, name)) keys.push([`正文 ${name}`, body[name]]);
  if (query.token !== undefined) keys.push(['网址参数 token', query.token]);
  if (Object.hasOwn(mapping, 'token') && !fields.includes(mapping.token)) {
    const mapped = field(body, mapping.token);
    if (mapped !== undefined) keys.push(['自定义密钥字段', mapped]);
  }
  ctx.onAuth?.(keys.map(([label]) => label));
  const token = single(keys.map(([, value]) => value), '设备或密钥无效', 401);
  if (!token || token.length > 256 || /[\s,]/.test(token)) fail('设备或密钥无效', 401);
  return ctx.accept(deviceId, token, normalizeMessage(body, query, mapping, sender));
}

export function previewIngest(input) {
  const { deviceId, format, payload, mapping = {} } = input ?? {};
  if (typeof deviceId !== 'string' || !DEVICE_ID.test(deviceId)) fail('请提供有效设备编号');
  if (typeof payload !== 'string' || !payload.isWellFormed()) fail('预览内容必须是有效字符串');
  if (Buffer.byteLength(payload) > MAX_BYTES) fail('预览内容过大', 413);
  const fields = validateMapping(mapping);
  if (format === 'get') {
    if (Buffer.byteLength(payload) > 8192) fail('请求地址过长', 414);
    let query, pathId;
    if (/^https?:\/\//i.test(payload) || payload.startsWith('/')) {
      const url = URL.parse(payload, 'http://localhost');
      if (!url) fail('接收地址无效');
      if (Buffer.byteLength(url.href) > 8192) fail('请求地址过长', 414);
      pathId = WEBHOOK.exec(url.pathname)?.[1];
      query = params(url.searchParams);
    } else query = params(new URLSearchParams(payload));
    resolveDeviceId({}, query, deviceId, pathId);
    return normalizeMessage({}, query, fields);
  }
  const types = { json: 'application/json', mqtt: 'application/json', form: 'application/x-www-form-urlencoded', text: 'text/plain' };
  if (typeof format !== 'string' || !Object.hasOwn(types, format)) fail('不支持的预览格式');
  const { body, plain } = parseBody(payload, types[format]);
  resolveDeviceId(body, {}, deviceId);
  return normalizeMessage(body, {}, fields, plain ? '未知发件人' : undefined);
}

export async function httpIngest(req, url, ctx) {
  if (!['GET', 'POST'].includes(req.method)) fail('仅支持 GET 和 POST', 405);
  if (Buffer.byteLength(url.href) > 8192) fail('请求地址过长', 414);
  const match = WEBHOOK.exec(url.pathname);
  if (!match) fail('接收地址无效', 404);
  const headers = req.headers;
  const query = params(url.searchParams);
  let input = { body: {} };
  if (req.method === 'POST') {
    try { input = await readBody(req); }
    finally { if (!req.readableEnded) req.resume(); }
  } else if (Number(headers['content-length']) > 0 || headers['transfer-encoding']) fail('GET 只接受查询参数');
  return ingest(ctx, input.body, {
    id: match[1], headerId: headers['x-device-id'], req, query,
    sender: headers['x-sender'] ?? (input.plain ? '未知发件人' : undefined),
  });
}

function localIPv4(host) {
  if (typeof host !== 'string' || !isIPv4(host)) return false;
  const [a, b] = host.split('.').map(Number);
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

function limiter() {
  const devices = new Map();
  let next = 0;
  let count = 0;
  return id => {
    const now = performance.now();
    if (now >= next) {
      next = now + 60000;
      count = 0;
      devices.clear();
    }
    if (++count > 600) return false;
    const n = (devices.get(id) ?? 0) + 1;
    devices.set(id, n);
    return n <= 60;
  };
}

const MQTT_CONNECT_ERROR = 'MQTT 连接出错，请检查网络、凭据及 MQTT 5 支持';
const MQTT_SUBSCRIBE_ERROR = 'MQTT 订阅失败，请检查权限和 QoS 1 支持';

function mqttSettings(config) {
  if (!config || typeof config !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(config)) ||
      (config.enabled !== undefined && typeof config.enabled !== 'boolean')) fail('MQTT 配置无效');
  const { host = '127.0.0.1', port = 1883, username = '', password = '', topicPrefix = 'simpost/sms' } = config;
  const ip = host === 'localhost' ? '127.0.0.1' : host;
  if (!localIPv4(ip)) fail('MQTT 只允许私有 IPv4 地址或本机回环地址');
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail('MQTT 端口无效');
  if (typeof topicPrefix !== 'string' || topicPrefix.length > 128 || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(topicPrefix)) fail('MQTT 主题前缀无效');
  if ([username, password].some(v => typeof v !== 'string' || v.includes('\0') || v.length > 1024) || (password && !username)) fail('MQTT 账号配置无效');
  return { ip, port, username, password, prefix: `${topicPrefix}/` };
}

export function validateMqtt(config) {
  mqttSettings(config);
}

function mqttClient({ ip, port, username, password }, reconnectPeriod) {
  // Pin every reconnect to the validated address. No URL, proxy or redirect handling.
  return new MqttClient(() => createConnection({ host: ip, port }), {
    protocolVersion: 5,
    username: username || undefined, password: password || undefined,
    clean: true, resubscribe: false, reconnectPeriod, connectTimeout: 8000,
    properties: { maximumPacketSize: MAX_BYTES + 1024, receiveMaximum: 16 },
  });
}

function subscribe(client, prefix, done) {
  // RAP preserves RETAIN on live publishes; RH=2 also suppresses retained replays.
  client.subscribe(`${prefix}+`, { qos: 1, rap: true, rh: 2 }, (err, grants) => {
    done(err || grants?.[0]?.qos !== 1 ? MQTT_SUBSCRIBE_ERROR : null);
  });
}

export async function testMqtt(config) {
  const settings = mqttSettings(config);
  let client, timer, error;
  try {
    // One isolated session: no reconnect, message handler or store, even if a publish races SUBACK.
    client = mqttClient(settings, 0);
    error = await new Promise(resolve => {
      timer = setTimeout(() => resolve('MQTT 连接或订阅超时'), 5000);
      client.on('error', () => resolve(MQTT_CONNECT_ERROR));
      client.once('close', () => resolve(MQTT_CONNECT_ERROR));
      client.once('connect', () => subscribe(client, settings.prefix, resolve));
    });
  } catch {
    error = MQTT_CONNECT_ERROR;
  } finally {
    clearTimeout(timer);
    try { await client?.endAsync(true); }
    catch { error = MQTT_CONNECT_ERROR; }
  }
  if (error) fail(error);
}

export function startMqtt(config, ctx, onResult) {
  const state = { enabled: config?.enabled === true, connected: false, error: null };
  let client;
  let stopped = false;
  const control = {
    status: () => ({ ...state }),
    async close() {
      if (stopped) return;
      stopped = true;
      state.connected = false;
      await client?.endAsync(true);
    },
  };
  if (!state.enabled) return control;
  let settings;
  try { settings = mqttSettings(config); }
  catch (err) { state.error = err.message; return control; }
  const { prefix } = settings;
  const allow = limiter();
  client = mqttClient(settings, 3000);
  client.on('connect', () => {
    if (stopped) return;
    subscribe(client, prefix, error => {
      if (stopped) return;
      if (error) {
        state.error = error;
        client.stream.destroy();
        return;
      }
      state.connected = true;
      state.error = null;
    });
  });
  client.on('error', () => {
    if (!stopped) state.error = MQTT_CONNECT_ERROR;
  });
  client.on('close', () => {
    state.connected = false;
    if (!stopped) state.error ??= 'MQTT 已断开，正在重连';
  });
  client.on('message', (topic, payload, packet) => {
    if (stopped) return;
    const suffix = topic.slice(prefix.length);
    const deviceId = topic.startsWith(prefix) && DEVICE_ID.test(suffix) ? suffix : null;
    let result = null;
    if (!deviceId || packet.retain || packet.qos > 1 || payload.length > MAX_BYTES) {
      state.error = 'MQTT 消息已拒绝：保留标记、主题、QoS 或长度无效';
    } else if (!allow(deviceId)) {
      state.error = 'MQTT 消息过于频繁，已限流';
    } else {
      try {
        result = ingest(ctx, jsonObject(utf8(payload)), { id: deviceId });
        state.error = null;
      } catch (err) {
        // Never forward broker errors, payloads or exception text to the UI or log.
        if (err?.status === 400) state.error = 'MQTT 消息格式或设备编号无效';
        else if (err?.status === 401) state.error = 'MQTT 消息已拒绝：设备或密钥无效';
        else state.error = 'MQTT 消息入库失败';
      }
    }
    try { onResult?.({ deviceId, result, error: state.error }); }
    catch { /* A logging failure must not interrupt message delivery. */ }
  });
  return control;
}
