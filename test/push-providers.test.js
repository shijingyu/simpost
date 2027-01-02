import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { setImmediate as turn } from 'node:timers/promises'
import { openStore } from '../src/store.js'

const enable = { enabled: true, confirmContent: true }
const pushURL = 'https://www.pushplus.plus/send'
const hook = () => `https://open.feishu.cn/open-apis/bot/v2/hook/${randomUUID()}`
const plus = { ...enable, name: '群组', type: 'pushplus', token: randomUUID().replaceAll('-', ''), topic: 'team7' }
const bot = { ...enable, name: '机器人', type: 'feishu', url: hook(), secret: randomUUID().replaceAll('-', ''), keyword: '收件提醒' }
const wecom = { ...enable, name: '企业群', type: 'wecom', url: `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${randomUUID()}` }
const sms = { sim: 'sim37', sender: '10690123456', content: '【通知】请查收 📬' }

async function fixture(t, httpPush) {
  const base = join(realpathSync(tmpdir()), 'sp-providers-'), dir = mkdtempSync(base)
  const config = { timezone: 'Asia/Shanghai', httpPush }, hits = [], replies = new Map()
  const hidden = [plus.token, bot.secret, '/open-apis/bot/v2/hook/', bot.url.split('/').at(-1), wecom.url.split('=')[1], 'private-response', sms.content]
  let store
  t.after(async () => {
    await store?.close()
    assert.ok(dir.startsWith(base) && dir.length === base.length + 6 && realpathSync(dir) === dir)
    rmSync(dir, { recursive: true })
  })
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2024, 1, 1) })
  // Intercept before DNS or sockets. Deliver the response only after req.end().
  t.mock.method(https, 'request', (url, options, cb) => {
    const req = new EventEmitter()
    req.destroy = () => req.emit('close')
    req.end = body => {
      hits.push({ url: String(url), method: options.method, data: JSON.parse(body) })
      const { statusCode, raw } = replies.get(String(url)) ?? { statusCode: 404, raw: '' }
      process.nextTick(() => {
        const res = Readable.from([Buffer.from(raw)])
        res.statusCode = statusCode
        res.headers = { 'content-type': 'application/json' }
        cb(res)
      })
    }
    return req
  })
  function respond(url, payload, statusCode = 200) {
    const raw = typeof payload === 'string' ? payload : JSON.stringify({ msg: 'private-response', ...payload })
    replies.set(url, { statusCode, raw })
  }
  respond(pushURL, { code: 200 }); respond(bot.url, { code: 0 })
  async function restart() {
    await store?.close()
    store = openStore(join(dir, 'inbox.sqlite'), config, () => {}, patch => Object.assign(config, structuredClone(patch)))
    store.push.start()
  }
  await restart()
  const { token } = store.device('create', 'relay-box', { name: '测试设备', sims: [{ sim: 'sim1', phone: '+12025550101' }] })
  function publicResult(value) {
    const json = JSON.stringify(value)
    for (const text of hidden) assert.ok(!json.includes(text), '不应回显凭据、短信或平台响应')
    return value
  }
  const view = async () => publicResult(await store.push.api('/api/push', 'GET'))
  const summary = () => publicResult(store.summary().httpPush)
  async function request(method, data) {
    const { revision } = await view(), probe = method === 'TEST'
    if (data.url) hidden.push(data.url.split('/').at(-1))
    try {
      return publicResult(await store.push.api(probe ? '/api/push/test' : '/api/push', probe ? 'POST' : method, { revision, ...data }))
    } catch (error) {
      publicResult(error.message)
      throw error
    }
  }
  async function add(data) {
    const { channels } = await request('POST', data)
    return channels.find(c => c.name === data.name).id
  }
  return { hits, respond, restart, view, summary, request, add, probe: id => request('TEST', { id }),
    stat: id => summary().channels.find(c => c.id === id), accept: (data = sms) => store.accept('relay-box', token, data),
    advance: async ms => { t.mock.timers.tick(ms); await turn() } }
}

function checkBot(data) {
  const { timestamp, content } = data
  assert.equal(String(timestamp), String(Math.floor(Date.now() / 1000)))
  const sign = createHmac('sha256', `${timestamp}\n${bot.secret}`).digest('base64')
  assert.deepEqual(data, { msg_type: 'text', content: { text: content.text }, timestamp, sign })
  assert.ok(content.text.includes(bot.keyword))
}

test('平台配置：拒绝漏填、重复和切换类型；改名重启保留凭据，机器人换址清除旧签名', async t => {
  const f = await fixture(t)
  for (const data of [{ ...plus, token: '' }, { ...bot, url: 'https://example.invalid/not-a-hook' }, { ...plus, confirmContent: false }]) {
    await assert.rejects(f.add(data), { status: 400 })
  }
  const a = await f.add(plus), b = await f.add(bot)
  for (const data of [plus, bot]) await assert.rejects(f.add({ ...data, name: '重复' }), { status: 409 })
  await assert.rejects(f.request('PUT', { ...bot, id: a, name: plus.name, url: hook() }), { status: 400 })
  const personal = await f.add({ ...plus, topic: '', name: '个人', enabled: false })
  await f.request('PUT', { ...enable, id: a, name: '新群名' })
  await f.request('PUT', { ...enable, id: b, name: '新机器人' })
  await f.restart()
  const saved = await f.view(), group = saved.channels.find(c => c.id === a), robot = saved.channels.find(c => c.id === b)
  assert.deepEqual([group.type, group.name, group.tokenSet, group.topic], ['pushplus', '新群名', true, plus.topic])
  assert.deepEqual([robot.type, robot.name, robot.secretSet, robot.keyword], ['feishu', '新机器人', true, bot.keyword])
  for (const id of [personal, b, a]) assert.equal((await f.probe(id)).ok, true)
  assert.deepEqual(f.hits.map(h => [h.method, h.url]), [['POST', pushURL], ['POST', bot.url], ['POST', pushURL]])
  const [direct, signed, team] = f.hits.map(h => h.data)
  assert.deepEqual(direct, { token: plus.token, title: direct.title, content: direct.content, template: 'txt' })
  assert.ok(direct.title && direct.content.includes('simpost-test'))
  checkBot(signed)
  assert.equal(team.token, plus.token); assert.equal(team.topic, plus.topic)
  assert.deepEqual(await f.view(), saved)
  const url = hook()
  f.respond(url, { StatusCode: 0 })
  const moved = await f.request('PUT', { ...enable, id: b, url })
  assert.equal(moved.channels.find(c => c.id === b).secretSet, false)
  assert.equal((await f.probe(b)).ok, true)
  const last = f.hits.at(-1)
  assert.equal(last.url, url)
  assert.deepEqual(last.data, { msg_type: 'text', content: { text: last.data.content.text } })
  await f.request('DELETE', { id: personal })
  assert.equal(f.stat(personal), undefined)
})

test('平台响应：同时验证 HTTP 和业务码，拒绝无效及过大响应；测试不改变投递状态', async t => {
  const f = await fixture(t)
  for (const [config, url, code, failure] of [[plus, pushURL, 200, 0], [bot, bot.url, 0, 200]]) {
    const id = await f.add(config), before = await f.view()
    const cases = [[201, { code }, true], [503, { code }, false], [200, { code: failure }, false],
      [200, {}, false], [200, 'private-response{', false], [200, { code, data: 'x'.repeat(1024 * 1024) }, false]]
    if (config === bot) cases.push([200, { StatusCode: 0 }, true], [200, { code: 1, StatusCode: 0 }, false])
    for (const [status, body, ok] of cases) {
      f.respond(url, body, status)
      assert.equal((await f.probe(id)).ok, ok, `${config.type} HTTP ${status}, code=${body.code}`)
    }
    assert.deepEqual(await f.view(), before)
  }
})

test('平台投递：模拟收件独立入队，业务失败只重试该平台，测试不消耗积压', async t => {
  const f = await fixture(t)
  const a = await f.add(plus), b = await f.add(bot)
  const disabled = await f.add({ ...plus, topic: 'team8', name: '停用组' })
  await f.request('PUT', { id: disabled, enabled: false })
  f.respond(bot.url, { code: 19001 })
  assert.equal(f.accept().duplicate, false); assert.equal(f.accept().duplicate, true)
  assert.equal(f.summary().pending, 2)
  await f.advance(1)
  assert.equal(f.hits.length, 2)
  assert.equal(f.stat(a).sent, 1); assert.equal(f.stat(b).pending, 1); assert.ok(f.stat(b).lastError)
  assert.equal(f.stat(disabled).pending, 0)
  const group = f.hits.find(h => h.url === pushURL).data, robot = f.hits.find(h => h.url === bot.url).data
  assert.deepEqual(group, { token: plus.token, title: group.title, content: group.content, template: 'txt', topic: plus.topic })
  assert.ok(group.title); checkBot(robot)
  for (const text of [group.content, robot.content.text]) {
    for (const field of [sms.content, sms.sender, 'relay-box', '37']) assert.ok(text.includes(field), `缺少 ${field}`)
  }
  const pending = f.summary()
  f.respond(bot.url, { code: 0 })
  assert.equal((await f.probe(b)).ok, true)
  assert.ok(f.hits.at(-1).data.content.text.includes('simpost-test'))
  assert.deepEqual(f.summary(), pending)
  await f.restart()
  await f.advance(10000)
  assert.equal(f.summary().pending, 0); assert.equal(f.summary().sent, 2)
  assert.equal(f.hits.length, 4); assert.equal(f.hits.at(-1).url, bot.url)
  checkBot(f.hits.at(-1).data)
  assert.deepEqual(f.hits.at(-1).data.content, robot.content)
})

test('群通知：短信不能触发飞书 @所有人；平台限额与超长消息不反复发送', async t => {
  const f = await fixture(t)
  const a = await f.add(plus), b = await f.add(bot)
  f.respond(pushURL, { code: 900 })
  const content = '<at user_id="all">全体</at> 提醒\n请核对 123456'
  f.accept({ ...sms, content }); await f.advance(1)
  assert.equal(f.stat(a).failed, 1); assert.match(f.stat(a).lastError, /900/)
  assert.equal(f.stat(b).sent, 1)
  const text = f.hits.find(h => h.url === bot.url).data.content.text
  assert.doesNotMatch(text, /<at/i); assert.match(text, /请核对 123456/)
  assert.ok(f.hits.find(h => h.url === pushURL).data.content.endsWith(content))
  f.respond(pushURL, { code: 200 })
  const long = '字'.repeat(7000)
  f.accept({ ...sms, content: long }); await f.advance(1)
  assert.equal(f.stat(b).failed, 1); assert.match(f.stat(b).lastError, /20 KB/)
  assert.equal(f.stat(a).sent, 1); assert.ok(f.hits.at(-1).data.content.endsWith(long))
  await f.advance(600000)
  assert.equal(f.hits.length, 3); assert.equal(f.summary().pending, 0)
})

test('企业微信：停用也可单独测试，HTTP 成功仍须数字 errcode=0，不回显平台原文', async t => {
  const f = await fixture(t), id = await f.add({ ...wecom, enabled: false })
  await f.add(bot)
  await f.restart()
  const before = await f.view()
  for (const [status, data, ok] of [[200, { errcode: 0 }, true], [503, { errcode: 0 }, false],
    [200, { code: 0 }, false], [200, { errcode: '0' }, false], [200, { errcode: -1, code: 0 }, false],
    [200, { errcode: 93000, errmsg: wecom.url }, false], [200, 'not-json', false],
    [200, { errcode: 0, errmsg: 'a'.repeat(17000) }, false]]) {
    f.respond(wecom.url, data, status)
    const result = await f.probe(id)
    assert.equal(result.ok, ok); assert.equal(result.statusCode, status)
    if (data.errcode === 93000) assert.match(result.error, /企业微信 93000/)
  }
  assert.equal(f.hits.length, 8)
  for (const { method, url, data } of f.hits) {
    assert.equal(method, 'POST'); assert.equal(url, wecom.url)
    assert.deepEqual(data, { msgtype: 'text', text: { content: data.text.content } })
    assert.match(data.text.content, /simpost-test/); assert.match(data.text.content, /测试短信/)
    assert.ok(!data.text.content.includes(wecom.url))
  }
  assert.deepEqual(await f.view(), before)
})

test('企业微信：保护群成员免受 @，匹配卡槽号码，重启后只重试失败的群', async t => {
  const f = await fixture(t), id = await f.add(wecom)
  const other = wecom.url + 'b', second = await f.add({ ...wecom, name: '第二群', url: other })
  f.respond(wecom.url, { errcode: 45009 }); f.respond(other, { errcode: 0 })
  f.accept({ ...sms, sim: '1', content: '<@all> 测试\n<@member> 你好 📬' }); await f.advance(1)
  assert.equal(f.stat(second).sent, 1); assert.equal(f.stat(id).pending, 1); assert.match(f.stat(id).lastError, /45009/)
  const { content } = f.hits[0].data.text
  for (const part of [sms.sender, '+12025550101', 'relay-box', '卡槽 1', '接收时间', '你好 📬']) assert.ok(content.includes(part))
  assert.doesNotMatch(content, /<@/)
  await f.request('PUT', { ...enable, id, name: '群改名' }); await f.restart()
  f.respond(wecom.url, { errcode: 0 }); await f.advance(10000)
  assert.equal(f.hits.length, 3); assert.equal(f.hits[2].url, wecom.url); assert.equal(f.hits[2].data.text.content, content)
  assert.equal(f.summary().sent, 2)
})

test('企业微信：按文本 UTF-8 字节检查上限，超长和无效机器人不反复发送', async t => {
  const f = await fixture(t), id = await f.add(wecom)
  // Fix the timestamp so the optional millisecond suffix has constant length.
  const sample = { ...sms, receivedAt: Date.now() }
  f.respond(wecom.url, { errcode: 0 }); f.accept(sample); await f.advance(1)
  const size = Buffer.byteLength(f.hits[0].data.text.content)
  const content = sms.content + 'a'.repeat(2048 - size)
  f.accept({ ...sample, content }); await f.advance(1)
  assert.equal(Buffer.byteLength(f.hits[1].data.text.content), 2048)
  f.accept({ ...sample, content: content.slice(0, -2) + '字' }); await f.advance(1)
  assert.equal(f.stat(id).failed, 1); assert.match(f.stat(id).lastError, /2048/)
  f.respond(wecom.url, { errcode: 93000 }); f.accept({ ...sms, content: '下一条' }); await f.advance(1)
  await f.advance(600000); assert.equal(f.hits.length, 3); assert.equal(f.stat(id).failed, 2); assert.equal(f.stat(id).pending, 0)
})

test('企业微信：旧通用通道不会被自动启用或转换，重复地址提示先核对旧通道', async t => {
  const f = await fixture(t, { url: wecom.url, enabled: false, revision: randomUUID() })
  const before = await f.view()
  assert.equal(before.channels[0].type, 'webhook')
  await assert.rejects(f.add(wecom), { status: 409, message: /Webhook 推送/ })
  assert.deepEqual(await f.view(), before)
  await f.request('DELETE', { id: before.channels[0].id })
  await assert.rejects(f.add({ ...wecom, type: 'webhook' }), { status: 400, message: /企业微信群机器人/ })
  await f.add({ ...wecom, enabled: false }); await f.restart(); f.accept(); await f.advance(1)
  assert.equal(f.hits.length, 0)
})
