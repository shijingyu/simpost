import { sample } from '../public/receive.js'
import { check, integer } from './store.js'

// All text from devices, SMS, forms and query strings is untrusted. No dynamic HTML in scripts.
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const esc = text => String(text).replace(/[&<>"']/g, c => entities[c])
const hidden = (name, value) => `<input type="hidden" name="${name}" value="${esc(value)}">`
const post = (op, id = '') => `<form method="post" action="/api/lite">${hidden('op', op)}${id ? hidden('id', id) : ''}`
const time = ms => new Date(ms).toLocaleString('sv-SE').slice(0, 16)

function login(result, plain) {
  const error = result === 'busy' ? '登录尝试过多，请稍后再试。' : result === 'invalid' ? '账号或密码不正确，请重试。' : ''
  return `<section class="login"><h1>登录简信</h1><p>使用原管理员账号，登录后可配置转发设备。</p>
    <form method="post" action="/api/signin" autocomplete="on">${hidden('lite', 1)}
      <label>账号<input name="username" value="admin" autocomplete="username" required></label>
      <label>管理员密码<input type="password" name="password" autocomplete="current-password" maxlength="256" required></label>
      <label>保持登录<select name="rememberDays"><option value="0">12 小时</option><option value="7">7 天</option><option value="30">30 天</option></select></label>
      ${error ? `<p class="warn" role="alert">${error}</p>` : ''}<button class="primary wide">登录</button>
    </form><p>仅在个人手机上选择长期登录。${plain ? 'HTTP 明文连接，仅限可信内网。' : ''}</p></section>`
}

function devices(list, saved) {
  return `<div class="row"><h1>设备接入</h1><a class="primary" href="/api/lite?view=new">＋ 添加设备</a></div>
    ${saved ? '<p class="success">已保存。打开接入示例即可复制网址和密钥。</p>' : ''}
    ${list.map(d => `<section><div class="row"><h2>${esc(d.name)}</h2><small>${d.enabled ? '已启用' : '已停用'}</small></div>
      <p>设备 ID：${esc(d.id)}</p>
      ${d.sims.map(s => `<div class="slot">${esc(s.sim)}　${esc(s.phone || '未填手机号')}</div>`).join('')}
      <div class="actions">${post('guide', d.id)}<button class="primary">Webhook 接入示例</button></form>
        <a class="button" href="/api/lite?view=edit&amp;id=${encodeURIComponent(d.id)}">编辑设备与 SIM</a></div></section>`).join('') ||
      '<section>还没有设备。先添加手机或网关，再复制 Webhook 地址和密钥。</section>'}`
}

function editor(d) {
  const sims = d ? d.sims : [{ sim: 'sim1', phone: '' }]
  const rows = Array.from({ length: Math.min(32, sims.length + 2) }, (_, i) => {
    const s = sims[i]
    return `<div class="sim"><label>卡槽标识<input name="slot${i}" maxlength="64" value="${esc(s?.sim || '')}" placeholder="如 sim${i + 1}"></label>
      <label>本机手机号<input type="tel" name="phone${i}" maxlength="32" value="${esc(s?.phone || '')}" placeholder="可留空"></label>
      ${d && s ? `<label><input type="checkbox" name="remove${i}" value="1"> 移除此卡登记</label>` : ''}</div>`
  })
  return `<h1>${d ? '编辑设备与 SIM' : '添加设备'}</h1><section>${post(d ? 'edit' : 'create')}
    <label>设备名称<input name="name" required maxlength="64" value="${esc(d?.name || '')}" placeholder="如 红米1"></label>
    <label>设备 ID<input name="id" required maxlength="48" value="${esc(d?.id || '')}" ${d ? 'readonly' : ''} placeholder="如 phone-01"></label>
    ${d ? `${hidden('simRevision', d.simRevision)}<label>接收状态<select name="enabled"><option value="1" ${d.enabled ? 'selected' : ''}>启用</option><option value="0" ${d.enabled ? '' : 'selected'}>停用</option></select></label>` : '<p>仅限英文、数字、下划线和短横线，创建后不可修改。</p>'}
    <h2>SIM 卡</h2><p>只登记 sim1 时，1、SIM 1、slot1 都会匹配它。同一编号登记多次时只认完全一致的卡名。空行不保存；多张卡共用同一密钥。</p>
    ${rows.join('')}<div class="actions"><button class="primary">${d ? '保存更改' : '创建并生成密钥'}</button><a href="/api/lite">取消</a></div></form></section>`
}

function saveDevice(store, form, d) {
  const input = { name: form.name, sims: [] }
  if (d) {
    check(form.simRevision === d.simRevision, 'SIM 卡设置已变更，请刷新后重新编辑', 409)
    check(['0', '1'].includes(form.enabled), '请检查接收状态')
    input.simRevision = d.simRevision
    input.enabled = form.enabled === '1'
  }
  for (let i = 0; i < 32; i++) {
    if (form[`remove${i}`] === '1') continue
    const sim = form[`slot${i}`]?.trim(), phone = form[`phone${i}`]?.trim()
    if (d?.sims[i]) check(sim && phone !== undefined, '请填写原卡槽信息或勾选移除此卡登记')
    if (sim || phone) input.sims.push({ sim, phone })
  }
  store.device(d ? 'update' : 'create', form.id, input)
}

function copy(label, value, rows = 2) {
  return `<div class="copy"><div class="row"><b>${label}</b><button type="button" hidden>复制${label}</button></div>
    <textarea aria-label="${label}" readonly rows="${rows}" spellcheck="false" dir="ltr">${esc(value)}</textarea></div>`
}

function guide(d, token, host, r, index) {
  const slot = d.sims[index]?.sim || d.sims[0]?.sim || 'sim1'
  const get = !r.allowPost && r.allowGet
  const body = sample(get ? 'get' : 'json', d.mapping, slot)
  const addresses = []
  for (const protocol of ['https', 'http']) {
    if (!r[protocol + 'Enabled']) continue
    const url = `${protocol}://${host}:${r[protocol + 'Port']}/api/webhook/sms/${encodeURIComponent(d.id)}`
    addresses.push(copy(`${protocol.toUpperCase()} ${get ? 'GET' : 'POST'} 地址`, get && body ? `${url}?${body}` : url))
  }
  return `<h1>Webhook 接入示例</h1><section><h2>${esc(d.name)}</h2><p>设备 ID：${esc(d.id)} · ${get ? 'GET' : 'POST + JSON'}</p>
    ${d.enabled ? '' : '<p class="warn">设备已停用，请在编辑设备中启用。</p>'}
    <p>转发器只有「Token / Device Key」输入框时，只复制设备密钥，不加前缀。复制按钮不可用时，长按文本 → 全选 → 复制。请勿分享密钥截图。</p>
    ${addresses.join('') || '<p class="warn">尚未开启 Webhook，请在完整版的接收设置中启用。</p>'}
    ${token ? copy('设备密钥', token) + copy('请求头', `X-Device-Key: ${token}${get ? '' : '\nContent-Type: application/json'}`, 4) :
      `<p class="warn">没有可显示的密钥副本。可从转发器补录原密钥，不会重置或中断收件。</p>
      ${post('restore', d.id)}<label>原设备密钥<input name="token" type="password" maxlength="256" autocomplete="new-password" required></label><button class="button">校验并保存</button></form>`}
    ${d.sims.length > 1 ? `${post('guide', d.id)}<label>示例卡槽<select name="slot">${d.sims.map((s, i) => `<option value="${i}" ${s.sim === slot ? 'selected' : ''}>${esc(s.sim)} ${esc(s.phone)}</option>`).join('')}</select></label><button class="button">切换卡槽</button></form>` : ''}
    ${body === null ? '<p class="warn">当前映射不支持该格式，请在完整版调整字段映射。</p>' : get ? '' : copy('请求体', body, 7)}
    <p>把示例值替换为转发器变量。${r.httpEnabled ? 'HTTP 会明文传输短信和密钥，仅限可信内网。' : ''}</p>
    <a class="button" href="/api/lite">返回设备列表</a></section><script src="/lite-copy.js"></script>`
}

function readOnly(store, view, page) {
  const usage = view === 'usage', limit = 15
  const summary = usage ? store.summary() : null
  const devices = new Map((summary?.devices || store.devices()).map(d => [d.id, d]))
  const info = item => {
    const device = devices.get(item.deviceId), phone = device?.sims.find(s => s.sim === item.sim)?.phone
    return esc(`${device?.name || item.deviceId} / ${item.sim}${phone ? ' · ' + phone : ''}`)
  }
  if (usage) return `<h1>话费与流量</h1><p>来自最近识别的运营商短信，并非实时查询。</p>${summary.cards.map(c =>
    `<section><h2>${info(c)}</h2><p>话费余额　${c.balance == null ? '暂无记录' : c.balance.toFixed(2) + ' 元 · ' + time(c.balanceAt)}</p>
    <p>剩余流量　${c.dataMB == null ? '暂无记录' : (c.dataMB >= 1024 ? +(c.dataMB / 1024).toFixed(2) + ' GB' : c.dataMB + ' MB') + ' · ' + time(c.dataAt)}</p></section>`).join('') || '<section>暂无 SIM 卡记录</section>'}`
  const n = integer(page ?? 1, 100000000), { total, items } = store.list({ limit, offset: (n - 1) * limit })
  return `<div class="row"><h1>收件箱 · ${total}</h1><a class="button" href="/api/lite?view=inbox">刷新</a></div>
    ${items.map(m => `<section><div class="row"><h2>${esc(m.sender)}</h2><small>${time(m.receivedAt)}</small></div>
      <div class="sms">${esc(m.content)}</div><p>${info(m)}</p></section>`).join('') || '<section>本页暂无短信</section>'}
    <div class="row">${n > 1 ? `<a class="button" href="/api/lite?view=inbox&amp;page=${n - 1}">上一页</a>` : ''}第 ${n} 页
    ${n * limit < total ? `<a class="button" href="/api/lite?view=inbox&amp;page=${n + 1}">下一页</a>` : ''}</div>`
}

export function litePage(store, query, form, host, plain, reception) {
  const tab = !form && ['inbox', 'usage'].includes(query.view) ? query.view : 'devices'
  function content() {
    if (!store) return login(query.signin, plain)
    if (tab !== 'devices') return readOnly(store, tab, query.page)
    if (!form && query.view === 'new') return editor()
    if (form?.op === 'create') return saveDevice(store, form)
    const list = store.devices()
    if (!form && query.view !== 'edit') return devices(list, query.saved === '1')
    const d = list.find(row => row.id === (form ? form.id : query.id))
    check(d, '未找到设备，请返回设备列表重试', 404)
    if (!form) return editor(d)
    if (form.op === 'edit') return saveDevice(store, form, d)
    check(form.op === 'guide' || form.op === 'restore', '不支持的操作')
    check(reception, '服务正在启动，请稍后再试', 409)
    const key = store.webhookKey(d.id, form.op === 'restore' ? (form.token || '').trim() : undefined)
    return guide(d, key.token, host, reception, form.slot)
  }
  let body, status = 200
  try { body = content() } catch (err) {
    if (!(err.status >= 400 && err.status < 500)) throw err
    status = err.status
    body = `<section><h1>未完成操作</h1><p class="warn">${esc(err.message)}</p><a class="button" href="/api/lite">返回设备列表</a></section>`
  }
  if (body === undefined) return null // Redirect after saving, never repeat writes on reload.
  const tabs = [['devices', '设备接入'], ['inbox', '收件箱'], ['usage', '话费流量']]
  return { status, html: `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><meta name="format-detection" content="telephone=no">
    <title>简信 · 兼容版</title><link rel="stylesheet" href="/lite.css"></head><body>
    <header class="row"><strong><img src="/mark.svg" width="32" height="32" alt=""> 简信 <small>兼容版</small></strong>
    ${store ? `${post('logout')}<button>退出登录</button></form>` : ''}</header>
    ${store ? `<nav>${tabs.map(([key, label]) => `<a href="/api/lite?view=${key}"${tab === key ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>` : ''}
    <main>${body}</main><footer><a href="/">返回完整版</a></footer></body></html>` }
}
