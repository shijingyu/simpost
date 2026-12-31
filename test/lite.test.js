import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { newLogin } from '../src/config.js'
import { start } from '../src/server.js'

async function fixture(t) {
  const prefix = join(realpathSync(tmpdir()), 'sp-lite-'), dir = mkdtempSync(prefix)
  const { password, auth } = newLogin()
  const app = await start({ host: '127.0.0.1', prefix: 24, port: 0, timezone: 'Asia/Shanghai', httpOnly: true,
    httpIngestPort: 0, wechat: {}, auth }, dir)
  t.after(async () => {
    await app.close()
    assert.ok(dir.startsWith(prefix) && dir.length === prefix.length + 6 && realpathSync(dir) === dir)
    rmSync(dir, { recursive: true })
  })
  const origin = `http://127.0.0.1:${app.address.port}`
  let cookie = ''
  async function request(path, data, headers = {}) {
    const response = await fetch(origin + path, { redirect: 'manual', method: data ? 'POST' : 'GET',
      headers: { Cookie: cookie, ...(data ? { Origin: origin } : {}), ...headers },
      body: data ? new URLSearchParams(data) : undefined })
    return { status: response.status, html: await response.text(), headers: response.headers,
      location: response.headers.get('location') }
  }
  const login = async () => {
    const result = await request('/api/signin', { username: 'admin', password, lite: '1', rememberDays: '7', next: '//invalid' })
    assert.equal(result.status, 303)
    assert.equal(result.location, '/api/lite')
    cookie = result.headers.get('set-cookie').split(';')[0]
  }
  const lite = (data, headers) => request('/api/lite', data, headers)
  return { origin, dir, request, login, lite }
}

test('兼容入口：原生表单登录、同源限制、按设备查看密钥、旧密钥补录和退出', async t => {
  const { request, login, lite, origin, dir } = await fixture(t)
  assert.match((await request('/')).html, /href="\/lite"/)
  assert.equal((await request('/lite')).location, '/api/lite')
  const guest = await lite()
  assert.match(guest.html, /action="\/api\/signin"/)
  assert.doesNotMatch(guest.html, /<script/)
  assert.equal(guest.headers.get('cache-control'), 'no-store')
  assert.equal(guest.headers.get('referrer-policy'), 'same-origin')
  const wrong = await request('/api/signin', { username: 'admin', password: 'synthetic-error', lite: '1' })
  assert.equal(wrong.location, '/api/lite?signin=invalid')
  assert.match((await request(wrong.location)).html, /账号或密码不正确/)
  const guide = { op: 'guide', id: 'a' }
  assert.equal((await lite(guide)).location, '/api/lite')
  await login()
  for (const id of ['a', 'b']) {
    const data = { op: 'create', id, name: `手机 <${id}>`, slot0: 'sim1', phone0: '13800000000', slot1: 'sim2' }
    assert.equal((await lite(data, { Origin: 'http://example.invalid' })).status, 403)
    assert.equal((await lite(data)).location, '/api/lite?saved=1')
    assert.equal((await lite(data)).status, 409)
  }
  const list = await lite()
  assert.match(list.html, /手机 &lt;a&gt;/)
  assert.doesNotMatch(list.html, /<script|<textarea|name="password"/)
  const example = await lite(guide)
  assert.equal(example.status, 200)
  assert.equal(example.headers.get('cache-control'), 'no-store')
  assert.match(example.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.ok(example.html.includes(origin + '/api/webhook/sms/a</textarea>'))
  const getToken = html => /X-Device-Key: ([\w-]{43})/.exec(html)?.[1]
  const a = getToken(example.html), b = getToken((await lite({ ...guide, id: 'b' })).html)
  assert.ok(a && b && a !== b && !example.html.includes(b))
  assert.ok(!(await request('/api/lite?op=guide&id=a')).html.includes(a))
  assert.ok(!(await request('/api/summary')).html.includes(a))
  assert.equal((await lite(guide, { Cookie: '' })).location, '/api/lite')
  assert.equal((await lite(guide, { Origin: 'null' })).status, 403)
  assert.match((await lite({ ...guide, slot: '1' })).html, /&quot;sim&quot;: &quot;sim2&quot;/)
  const db = new DatabaseSync(join(dir, 'inbox.sqlite'))
  db.exec("UPDATE devices SET sealedToken=NULL WHERE id='a'"); db.close()
  assert.match((await lite(guide)).html, /校验并保存/)
  const restore = { ...guide, op: 'restore' }
  const rejected = await lite({ ...restore, token: b })
  assert.equal(rejected.status, 400); assert.ok(!rejected.html.includes(b))
  assert.ok(getToken((await lite({ ...restore, token: a })).html) === a)
  assert.ok(getToken((await lite(guide)).html) === a)
  assert.equal((await lite({ op: 'logout' }, { Origin: 'null' })).status, 403)
  assert.equal((await lite({ op: 'logout' })).location, '/api/lite')
  assert.equal((await request('/api/summary')).status, 401)
  assert.ok(!(await lite()).html.includes('13800000000'))
})

test('兼容版：SIM 修改保留密钥、冲突防护、短信转义与分页、独立用量', async t => {
  const { login, lite, request, origin } = await fixture(t)
  await login()
  const id = 'device'
  await lite({ op: 'create', id, name: '演示', slot0: 'sim1', phone0: '13800000000' })
  const token = /X-Device-Key: ([\w-]{43})/.exec((await lite({ op: 'guide', id })).html)[1]
  const editor = await request('/api/lite?view=edit&id=device')
  const simRevision = /name="simRevision" value="(\w+)"/.exec(editor.html)[1]
  const edit = { id, op: 'edit', name: '测试', enabled: '1', simRevision, slot0: 'sim1', phone0: '13900000001' }
  assert.equal((await lite({ ...edit, slot0: '' })).status, 400)
  assert.equal((await lite(edit)).status, 303)
  assert.equal((await lite(edit)).status, 409)
  for (let i = 0; i < 16; i++) {
    const content = i ? `消息 ${i} <script>alert(1)</script> 余额为32.80元，剩余流量15.6GB。` : '仅第二页'
    const res = await fetch(origin + '/api/webhook/sms/device', { method: 'POST',
      headers: { 'X-Device-Key': token, 'Content-Type': 'application/json' }, body: JSON.stringify({ sender: '<img>', content }) })
    assert.equal(res.status, 200)
  }
  const inbox = await request('/api/lite?view=inbox')
  assert.match(inbox.html, /&lt;script&gt;/); assert.match(inbox.html, /&lt;img&gt;/)
  assert.doesNotMatch(inbox.html, /<script|仅第二页|13800000000/)
  assert.match(inbox.html, /13900000001/)
  assert.match((await request('/api/lite?view=inbox&page=2')).html, /仅第二页/)
  const usage = await request('/api/lite?view=usage')
  assert.match(usage.html, /13900000001/); assert.match(usage.html, /15.6 GB/)
  assert.ok(!usage.html.includes(token) && !inbox.html.includes(token))
  assert.equal(JSON.parse((await request('/api/summary')).html).unread, 16)
})
