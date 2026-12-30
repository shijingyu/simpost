import { execFile as spawnFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { isAbsolute } from 'node:path';

export const defaults = Object.freeze({
  enabled: false, parcel: true, telecom: true, risk: true,
  lowBalance: 10, lowDataMB: 500, keywords: Object.freeze([]),
  daily: '', quietStart: '', quietEnd: '',
});

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

export function validateSettings(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) ||
      Object.keys(obj).some(k => !Object.hasOwn(defaults, k))) invalid('通知设置格式或字段有误');
  const s = { ...defaults, ...obj };
  for (const k of ['enabled', 'parcel', 'telecom', 'risk']) {
    if (typeof s[k] !== 'boolean') invalid('通知开关必须是布尔值');
  }
  for (const k of ['lowBalance', 'lowDataMB']) {
    if (!Number.isFinite(s[k]) || s[k] < 0) invalid('话费和流量阈值必须是非负数');
  }
  for (const k of ['daily', 'quietStart', 'quietEnd']) {
    if (typeof s[k] !== 'string' || (s[k] && !/^([01]\d|2[0-3]):[0-5]\d$/.test(s[k]))) {
      invalid('通知时间必须为空或使用 24 小时制 HH:mm');
    }
  }
  if (!!s.quietStart !== !!s.quietEnd || (s.quietStart && s.quietStart === s.quietEnd)) {
    invalid('静默时段需同时填写开始和结束时间，且不能相同');
  }
  if (!Array.isArray(s.keywords) || s.keywords.length > 20) invalid('关键词必须是数组，最多 20 个');
  s.keywords = [...new Set(s.keywords.map(word => {
    if (typeof word !== 'string' || !word.trim() || word.trim().length > 32 || /[\x00-\x1f]/.test(word)) {
      invalid('关键词须为 1 至 32 个字符的单行文本');
    }
    return word.trim();
  }))];
  return s;
}

// Never interpolate any SMS field, even the matched keyword or an extracted code.
function reminder(m, s) {
  const content = m.content ?? '';
  switch (m.category) {
    case 'parcel': return s.parcel && '快递提醒：有新的物流消息，请在收件箱查看。';
    case 'risk': return s.risk && '风险提醒：收到可疑短信，请勿点击链接或转账。';
    case 'telecom': {
      if (!s.telecom) return false;
      if (m.balance < 0 || /已欠费|欠费停机|因欠费|账户欠费/.test(content)) {
        return '欠费提醒：请通过运营商官方渠道核实。';
      }
      const lowBalance = Number.isFinite(m.balance) && m.balance <= s.lowBalance;
      const lowData = Number.isFinite(m.dataMB) && m.dataMB <= s.lowDataMB;
      if (lowBalance && lowData) return '低话费、低流量提醒：余额和流量均已达到预警阈值。';
      if (lowBalance) return '低话费提醒：余额已达到预警阈值。';
      if (lowData) return '低流量提醒：剩余流量已达到预警阈值。';
      return '话费提醒：有新的运营商消息，请在收件箱查看。';
    }
    case 'other':
    case 'ad': return s.keywords.some(k => content.includes(k)) && '关键词命中：请在收件箱查看新消息。';
    default: return false; // Includes OTP and bank, with no keyword fallback.
  }
}

function localClock(timezone) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  return ms => {
    const p = Object.fromEntries(fmt.formatToParts(ms).map(x => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  };
}

// Locate local date boundaries instead of assuming every day has 24 hours.
function midnight(date, clock) {
  const utc = Date.parse(`${date}T00:00:00Z`);
  let lo = utc - 86400000, hi = utc + 86400000;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (clock(mid).date < date) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function quiet(time, { quietStart: start, quietEnd: end }) {
  if (!start) return false;
  return start < end ? time >= start && time < end : time >= start || time < end;
}

function validTarget({ command, account, recipient, tokenFile }) {
  const path = value => typeof value === 'string' && isAbsolute(value) && !/[\0\r\n]/.test(value);
  return (command === 'wx' || path(command)) && path(tokenFile) &&
    typeof account === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(account) &&
    typeof recipient === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{2,63}$/.test(recipient) &&
    !/^(?:gh_|weixin$|filehelper$|fmessage$|notifymessage$|medianote$|newsapp$|wxteam$|.*chatroom$)/i.test(recipient);
}

function privateToken(path) {
  try {
    const file = lstatSync(path);
    return file.isFile() && file.size > 0 && (process.platform === 'win32' ||
      (file.uid === process.getuid() && [0o400, 0o600].includes(file.mode & 0o777)));
  } catch { return false; }
}

const uncertain = '微信投递结果不确定，已停止重试，请人工核实';
const notStarted = '微信命令无法启动，请检查安装与执行权限';
const retryDelay = [30_000, 120_000];

function deliver(execFile, target, deliveryId, text) {
  const args = ['--json', '--server', 'http://127.0.0.1:6174', '--account', target.account,
    '--token-file', target.tokenFile, 'messages', 'send', target.recipient,
    '--text', `【SimPost】${text}`, '--idempotency-key', deliveryId, '--wait', '10'];
  // Do not inherit AGENT_WECHAT_*, proxies, debug flags or unrelated credentials.
  const { PATH, HOME, SystemRoot, USERPROFILE } = process.env;
  const options = { shell: false, timeout: 15_000, maxBuffer: 65536, windowsHide: true,
    env: { PATH, HOME, SystemRoot, USERPROFILE } };
  return new Promise(resolve => {
    try {
      execFile(target.command, args, options, (error, stdout) => {
        if (error) {
          const beforeStart = error.syscall?.startsWith('spawn ') &&
            ['ENOENT', 'EACCES', 'EAGAIN', 'EMFILE', 'ENFILE', 'ETXTBSY'].includes(error.code);
          return resolve(beforeStart ? notStarted : uncertain);
        }
        try {
          const result = JSON.parse(stdout);
          const send = result.send ?? result.data?.send ?? result.data ?? result;
          const state = send.state ?? send.status;
          const success = state ? /^(sent|success|succeeded|delivered|completed)$/i.test(state) :
            result.ok === true || result.success === true;
          resolve(success && result.ok !== false && !result.error && !send.error ? null : uncertain);
        } catch { resolve(uncertain); }
      });
    } catch { resolve(uncertain); }
  });
}

export function createNotifier({ db, config, timezone = 'Asia/Shanghai', now = Date.now, execFile = spawnFile }) {
  const clock = localClock(timezone);
  const target = { command: 'wx', ...config };
  const valid = validTarget(target);
  const configured = () => valid && privateToken(target.tokenFile);
  const audience = valid ? createHash('sha256').update(`${target.account}\0${target.recipient}`).digest('hex') : '';
  let firstTick = true, inFlight = null, closed = false;

  db.exec(`CREATE TABLE IF NOT EXISTS notify_queue (
    event TEXT PRIMARY KEY, messageId INTEGER, audience TEXT NOT NULL, deliveryId TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
    nextAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, error TEXT
  ); CREATE INDEX IF NOT EXISTS notify_due ON notify_queue(state, nextAt)`);
  const insert = db.prepare(`INSERT INTO notify_queue(event,messageId,audience,deliveryId,nextAt,updatedAt)
    VALUES (?,?,?,?,?,?) ON CONFLICT(event) DO NOTHING`);
  const claim = db.prepare(`UPDATE notify_queue SET state='sending', attempts=attempts+1, updatedAt=?
    WHERE rowid=(SELECT rowid FROM notify_queue WHERE state='pending' AND nextAt<=?
      ORDER BY nextAt, rowid LIMIT 1) RETURNING *`);
  const finish = db.prepare(`UPDATE notify_queue SET state=?, error=?, nextAt=?, updatedAt=?
    WHERE event=? AND state='sending'`);
  const lookup = db.prepare(`SELECT m.id, m.receivedAt, m.category, m.content, m.balance, m.dataMB
    FROM messages m JOIN devices d ON m.deviceId=d.id WHERE m.id=? AND d.enabled=1`);
  const counts = db.prepare(`SELECT m.category, count(*) AS n FROM messages m JOIN devices d ON m.deviceId=d.id
    WHERE d.enabled=1 AND m.receivedAt>=? AND m.receivedAt<? AND m.category IN ('parcel','telecom','risk')
    GROUP BY m.category`);

  function enqueue(message, settings) {
    if (closed || settings.enabled !== true || !configured() || !reminder(message, settings)) return;
    const at = now();
    insert.run(`sms:${message.id}:${message.receivedAt}`, message.id, audience, randomUUID(), at, at);
  }

  function render(job, settings) {
    if (job.messageId != null) {
      const m = lookup.get(job.messageId);
      return m && job.event === `sms:${m.id}:${m.receivedAt}` && reminder(m, settings);
    }
    if (!settings.daily) return false;
    const date = job.event.slice('daily:'.length);
    const yesterday = new Date(Date.parse(date) - 86400000).toISOString().slice(0, 10);
    const rows = counts.all(midnight(yesterday, clock), midnight(date, clock));
    const values = rows.map(({ category, n }) => settings[category] &&
      `${{ parcel: '快递', telecom: '运营商', risk: '风险' }[category]} ${n} 条`).filter(Boolean);
    return `每日汇总（${yesterday}）：${values.join('，') || '无相关消息'}。`;
  }

  async function tick(settings) {
    if (closed || db.isTransaction) return;
    const at = now();
    // Only the dispatch worker recovers interrupted sends, not other store readers.
    if (firstTick) {
      db.prepare("UPDATE notify_queue SET state='failed', error=?, updatedAt=? WHERE state='sending'").run(uncertain, at);
      firstTick = false;
    }
    if (settings.enabled !== true || !configured()) {
      db.prepare("UPDATE notify_queue SET state='cancelled', error=NULL WHERE state='pending'").run();
      return;
    }
    if (inFlight) return;
    const { date, time } = clock(at);
    if (settings.daily && time >= settings.daily) {
      insert.run(`daily:${date}`, null, audience, randomUUID(), at, at);
    }
    if (quiet(time, settings)) return;
    const job = claim.get(at, at);
    if (!job) return;
    try {
      const text = job.audience === audience && render(job, settings);
      if (!text) return void finish.run('cancelled', null, at, at, job.event);
      inFlight = deliver(execFile, target, job.deliveryId, text);
      const error = await inFlight;
      if (!db.isOpen) return;
      const delay = error === notStarted && retryDelay[job.attempts - 1];
      const state = !error ? 'sent' : delay ? 'pending' : 'failed';
      const end = now();
      finish.run(state, error, end + (delay || 0), end, job.event);
    } finally { inFlight = null; }
  }

  function status() {
    const totals = Object.fromEntries(db.prepare('SELECT state, count(*) n FROM notify_queue GROUP BY state')
      .all().map(({ state, n }) => [state, n]));
    const last = db.prepare('SELECT error FROM notify_queue WHERE error IS NOT NULL ORDER BY updatedAt DESC, rowid DESC LIMIT 1').get();
    return { configured: configured(), pending: (totals.pending ?? 0) + (totals.sending ?? 0),
      failed: totals.failed ?? 0, sent: totals.sent ?? 0, lastError: last?.error ?? null };
  }

  async function close() { closed = true; await inFlight; }
  return { enqueue, tick, status, close };
}
