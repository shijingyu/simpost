import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createNotifier, defaults, validateSettings } from '../src/notify.js';

const enabled = { ...defaults, enabled: true, keywords: ['特殊词'] };
const privateText = '特殊词 取件码 721999，卡号 900000000000，链接 https://private.invalid';

// Never resolve or launch an installed wx. Only synthetic data and a dummy token.
function fixture(t, timezone = 'Asia/Shanghai') {
  const dir = mkdtempSync(join(tmpdir(), 'simpost-notify-'));
  const config = { command: join(dir, 'fake wx'), recipient: 'wxid_fake', account: 'fake-account',
    tokenFile: join(dir, 'dummy.token') };
  writeFileSync(config.tokenFile, 'NOT-A-REAL-TOKEN', { mode: 0o600 });
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE devices(id TEXT, name TEXT, enabled INTEGER);
    INSERT INTO devices VALUES ('dev', 'private-device', 1), ('stopped', 'disabled', 0);
    CREATE TABLE messages(id INTEGER PRIMARY KEY, deviceId TEXT, category TEXT, content TEXT,
      receivedAt INTEGER, balance REAL, dataMB REAL, pickupCode TEXT, sender TEXT, risk TEXT);`);
  const calls = [], replies = [];
  let time = Date.parse('2026-06-01T14:00:00Z');
  const set = iso => { time = Date.parse(iso); };
  function execFile(file, args, options, cb) {
    calls.push({ file, args, options, text: args[args.indexOf('--text') + 1],
      key: args[args.indexOf('--idempotency-key') + 1] });
    if (replies.length) return replies.shift()(cb);
    cb(null, '{"ok":true,"data":{"status":"sent"}}');
  }
  function open(patch) {
    const notifier = createNotifier({ db, timezone, config: { ...config, ...patch }, now: () => time, execFile });
    t.after(() => notifier.close());
    return notifier;
  }
  function add(category, props = {}) {
    const m = { category, content: privateText, receivedAt: time, balance: null, dataMB: null,
      pickupCode: '721999', deviceId: 'dev', sender: 'private-sender', risk: 'private-risk', ...props };
    m.id = db.prepare(`INSERT INTO messages(category,content,receivedAt,balance,dataMB,pickupCode,deviceId,sender,risk)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(...Object.values(m)).lastInsertRowid;
    return m;
  }
  t.after(() => { db.close(); rmSync(dir, { recursive: true }); });
  return { db, config, calls, replies, open, add, set, advance(ms) { time += ms; } };
}

test('设置默认关闭，规范关键词，对非法输入给出不含原文的 400 错误', () => {
  assert.deepEqual(validateSettings({}), defaults);
  assert.equal(defaults.enabled, false);
  assert.deepEqual(validateSettings({ keywords: [' 甲 ', '甲', '乙'] }).keywords, ['甲', '乙']);
  for (const value of [null, [], { enabled: 'false' }, { parcel: 1 }, { lowBalance: NaN },
    { lowDataMB: -1 }, { daily: '24:00' }, { quietStart: '23:00' }, { daily: '8:30' },
    { quietStart: '22:00', quietEnd: '22:00' }, { keywords: '特殊词' }, { keywords: [' '] },
    { keywords: [privateText] }, { keywords: Array(21).fill('x') }, { recipient: 'wxid_fake' }]) {
    assert.throws(() => validateSettings(value), e => e.status === 400 && !/特殊词|wxid_fake/.test(e.message));
  }
});

test('只接受显式本地私聊配置和私有令牌文件；缺失配置不会积压待发消息', async t => {
  const f = fixture(t);
  const m = f.add('parcel');
  for (const patch of [{ account: '' }, { account: '*' }, { recipient: '123@chatroom' },
    { recipient: 'gh_fake' }, { recipient: '--mention-all' }, { recipient: 'wxid_x; echo' },
    { recipient: 'filehelper' }, { command: 'wx --server external' }, { tokenFile: 'relative' },
    { tokenFile: join(f.config.tokenFile, 'missing') }]) {
    const n = f.open(patch);
    n.enqueue(m, enabled);
    await n.tick(enabled);
    assert.equal(n.status().configured, false);
    assert.equal(n.status().pending, 0);
  }
  const personal = f.open({ recipient: 'legacy_user-1' });
  assert.equal(personal.status().configured, true);
  if (process.platform !== 'win32') {
    chmodSync(f.config.tokenFile, 0o644);
    assert.equal(personal.status().configured, false);
  }
  assert.equal(f.calls.length, 0);
});

test('与入库同事务，不在事务内发送；重启、重复入队、并发 tick 都不重复投递', async t => {
  const f = fixture(t);
  let n = f.open();
  f.db.exec('BEGIN');
  n.enqueue(f.add('parcel'), enabled);
  await n.tick(enabled);
  f.db.exec('ROLLBACK');
  assert.equal(n.status().pending, 0);
  assert.equal(f.calls.length, 0);
  const m = f.add('parcel');
  n.enqueue(m, defaults);
  assert.equal(n.status().pending, 0);
  n.enqueue(m, enabled);
  n.enqueue(m, enabled);
  assert.equal(n.status().pending, 1);
  n.close();
  n = f.open();
  await Promise.all([n.tick(enabled), n.tick(enabled)]);
  n.enqueue(m, enabled);
  await n.tick(enabled);
  assert.deepEqual(n.status(), { configured: true, pending: 0, failed: 0, sent: 1, lastError: null });
  assert.equal(f.calls.length, 1);
  const { file, args, options, text, key } = f.calls[0];
  assert.equal(file, f.config.command);
  assert.deepEqual(args, ['--json', '--server', 'http://127.0.0.1:6174', '--account', f.config.account,
    '--token-file', f.config.tokenFile, 'messages', 'send', f.config.recipient, '--text', text,
    '--idempotency-key', key, '--wait', '10']);
  assert.ok(key && !key.includes('wxid'));
  assert.equal(options.shell, false);
  assert.equal(options.env.AGENT_WECHAT_TOKEN, undefined);
  assert.equal(options.env.HTTP_PROXY, undefined);
  assert.ok(options.timeout > 0);
});

test('execFile 实际调用临时假 CLI，含空格的路径和模板都作为单个参数', { skip: process.platform === 'win32' }, async t => {
  const f = fixture(t);
  const program = `#!/usr/bin/env node
    const args = process.argv.slice(2);
    const flag = name => args[args.indexOf(name) + 1];
    const ok = flag('--server') === 'http://127.0.0.1:6174' &&
      flag('--account') === 'fake-account' && flag('--token-file').endsWith('/dummy.token') &&
      flag('send') === 'wxid_fake' && flag('--text') === '【SimPost】快递提醒：有新的物流消息，请在收件箱查看。' &&
      !Object.keys(process.env).some(k => /^(AGENT_WECHAT_|HTTPS?_PROXY)/i.test(k));
    process.stdout.write(JSON.stringify({ ok }));
  `;
  writeFileSync(f.config.command, program, { mode: 0o700, flag: 'wx' });
  const n = createNotifier({ db: f.db, config: f.config });
  n.enqueue(f.add('parcel'), enabled);
  await n.tick(enabled);
  assert.equal(n.status().sent, 1);
  await n.close();
});

test('固定模板覆盖快递、运营商、风险、关键词，OTP/银行即使命中也不投递', async t => {
  const f = fixture(t), n = f.open();
  const examples = [
    ['parcel', {}, '快递提醒'], ['risk', {}, '风险提醒'], ['telecom', { balance: -10 }, '欠费提醒'],
    ['telecom', { content: '您已欠费' }, '欠费提醒'], ['telecom', { balance: 10 }, '低话费提醒'],
    ['telecom', { dataMB: 500 }, '低流量提醒'], ['telecom', { balance: 20 }, '话费提醒'],
    ['telecom', { balance: 0, dataMB: 0 }, '低话费、低流量提醒'], ['other', {}, '关键词命中'],
  ];
  for (const [category, props, title] of examples) {
    n.enqueue(f.add(category, props), enabled);
    await n.tick(enabled);
    assert.ok(f.calls.at(-1).text.startsWith(`【SimPost】${title}：`));
  }
  for (const category of ['otp', 'bank', 'unknown']) n.enqueue(f.add(category), enabled);
  for (const category of ['risk', 'parcel', 'telecom']) n.enqueue(f.add(category), { ...enabled, [category]: false });
  await n.tick(enabled);
  assert.equal(f.calls.length, examples.length);
  const events = f.db.prepare('SELECT * FROM notify_queue').all();
  assert.doesNotMatch(JSON.stringify(events), /wxid_fake|fake-account|特殊词|private-|721999|900000000000/);
  assert.doesNotMatch(JSON.stringify(f.calls.map(c => c.args)), /特殊词|private-|721999|900000000000|NOT-A-REAL-TOKEN/);
});

test('静默起点包含、终点排除；停用、删除及更换收件人不补发旧提醒', async t => {
  const f = fixture(t), n = f.open();
  const s = { ...enabled, quietStart: '22:00', quietEnd: '07:00' };
  n.enqueue(f.add('risk'), s);
  await n.tick(s);
  f.set('2026-06-01T22:59:00Z');
  await n.tick(s);
  assert.equal(f.calls.length, 0);
  f.advance(60_000);
  await n.tick(s);
  assert.equal(f.calls.length, 1);
  n.enqueue(f.add('parcel'), s);
  await n.tick({ ...s, parcel: false });
  n.enqueue(f.add('risk', { deviceId: 'stopped' }), s);
  await n.tick(s);
  const m = f.add('parcel');
  n.enqueue(m, s);
  f.db.prepare('DELETE FROM messages WHERE id=?').run(m.id);
  await n.tick(s);
  n.enqueue(f.add('telecom'), s);
  await n.tick(defaults);
  f.advance(1000);
  n.enqueue(f.add('parcel'), s);
  n.close();
  const next = f.open({ recipient: 'wxid_another' });
  await next.tick(s);
  assert.equal(next.status().pending, 0);
  assert.equal(f.calls.length, 1);
});

test('每日汇总按本地自然日统计：夏令时 23 小时、静默延后、重启去重', async t => {
  const f = fixture(t, 'America/New_York'), n = f.open();
  const s = { ...enabled, daily: '08:00', quietStart: '07:30', quietEnd: '08:15' };
  for (const [category, stamp] of [['parcel', '2026-03-08T04:59:59Z'], ['parcel', '2026-03-08T05:00:00Z'],
    ['telecom', '2026-03-09T03:59:59Z'], ['risk', '2026-03-09T04:00:00Z'], ['bank', '2026-03-08T12:00:00Z']]) {
    f.add(category, { receivedAt: Date.parse(stamp) });
  }
  f.add('risk', { receivedAt: Date.parse('2026-03-08T12:00:00Z'), deviceId: 'stopped' });
  f.set('2026-03-09T11:59:00Z');
  await n.tick(s);
  assert.equal(n.status().pending, 0);
  f.advance(60_000);
  await n.tick(s);
  assert.equal(n.status().pending, 1);
  f.advance(15 * 60_000);
  await n.tick(s);
  n.close();
  await f.open().tick(s);
  assert.deepEqual(f.calls.map(c => c.text), ['【SimPost】每日汇总（2026-03-08）：快递 1 条，运营商 1 条。']);
});

test('仅未启动的命令有限退避，重试沿用同一个幂等键', async t => {
  const f = fixture(t), n = f.open();
  for (let i = 0; i < 3; i++) f.replies.push(cb => cb({ code: 'ENOENT', syscall: 'spawn fake', message: privateText }));
  n.enqueue(f.add('parcel'), enabled);
  for (const [delay, count] of [[0, 1], [29_999, 1], [1, 2], [119_999, 2], [1, 3], [300_000, 3]]) {
    f.advance(delay);
    await n.tick(enabled);
    assert.equal(f.calls.length, count);
  }
  assert.equal(new Set(f.calls.map(c => c.key)).size, 1);
  assert.equal(n.status().failed, 1);
  assert.doesNotMatch(n.status().lastError, /wxid_fake|特殊词|721999/);
});

test('关闭等待已提交的调用完成，不接受新任务；仅打开数据库不干扰在途结果', async t => {
  const f = fixture(t), n = f.open();
  let finish;
  f.replies.push(cb => { finish = () => cb(null, '{"state":"sent"}'); });
  n.enqueue(f.add('parcel'), enabled);
  const sending = n.tick(enabled);
  const reader = f.open();
  assert.equal(reader.status().pending, 1);
  const closing = n.close();
  n.enqueue(f.add('risk'), enabled);
  finish();
  await closing;
  assert.equal(reader.status().sent, 1);
  assert.equal(reader.status().pending, 0);
  await sending;
});

test('超时、异常输出、未确认状态及重启中断一律不重投，不保存命令错误或身份', async t => {
  const f = fixture(t), n = f.open();
  f.replies.push(cb => cb(new Error(`${privateText} wxid_fake`)), cb => cb(null, 'invalid'),
    cb => cb(null, '{"ok":true,"status":"pending"}'), cb => cb({ killed: true, signal: 'SIGTERM' }));
  for (let i = 0; i < 4; i++) {
    n.enqueue(f.add('telecom'), enabled);
    await n.tick(enabled);
  }
  n.enqueue(f.add('risk'), enabled);
  f.db.exec("UPDATE notify_queue SET state='sending' WHERE state='pending'");
  n.close();
  const next = f.open();
  f.advance(600_000);
  await next.tick(enabled);
  assert.equal(f.calls.length, 4);
  assert.equal(next.status().failed, 5);
  assert.match(next.status().lastError, /不确定/);
  assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM notify_queue').all()), /wxid_fake|特殊词|721999/);
});
