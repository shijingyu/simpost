// Keep the WeChat form and any Webhook draft mounted across tab switches and SSE updates.
export function mountPush(root, wechat, ui) {
  const {el, div, span, icon, btn, field, input, submit, panel, panelHead, muted, api,
    confirmAction, time, pill, demoMode} = ui;
  const wechatTab = btn('微信通知', 'bell', () => select(false), 'tab');
  const httpTab = btn('Webhook 推送', 'code', () => select(true), 'tab');
  const tabs = el('div', {class: 'tabs push-tabs', role: 'group', 'aria-label': '推送方式'}, wechatTab, httpTab);
  const http = div('stack');
  let saved, editing, busy = false;
  const tests = new Map(), rows = new Map();
  const plainRisk = 'HTTP 会明文传输地址、短信和密钥，仅限可信内网。';
  const risk = '将推送设备信息、发件人、本机号码和所有新短信原文，包括验证码和银行短信。';
  const resetNotice = '将取消本通道待推送任务（含重试）并重置统计，其他通道不受影响。';
  const reason = error => error instanceof TypeError ? '连接失败，请检查网络后重试' : error.message;
  const insecure = ch => /^http:/i.test(ch.origin);
  const check = name => input(name, {type: 'checkbox'});
  const consent = (node, text) => el('label', {class: 'push-consent'}, node, span('', text));
  const enabled = input('enabled', {type: 'checkbox', role: 'switch'});
  const name = input('name', {maxlength: 40, required: true, placeholder: '例如：家庭提醒'});
  const secret = (name, attrs) => input(name, {type: 'password', autocomplete: 'new-password',
    autocapitalize: 'none', spellcheck: 'false', ...attrs});
  const url = secret('url', {id: 'push-url', inputmode: 'url', maxlength: 2048});
  const headerName = input('headerName', {maxlength: 64, autocapitalize: 'none', spellcheck: 'false',
    pattern: '[a-zA-Z][a-zA-Z0-9_\\-]*', title: '以字母开头，只能包含字母、数字、下划线和短横线'});
  const headerValue = secret('headerValue', {maxlength: 1024});
  const defaultName = 'x-relay-key';
  const reveal = btn('', 'eye', () => mask(url.type !== 'password'), 'icon-btn');
  function mask(hide = true) {
    url.type = hide ? 'password' : 'text';
    reveal.title = hide ? '显示地址' : '隐藏地址';
    reveal.setAttribute('aria-label', reveal.title);
    reveal.replaceChildren(icon(hide ? 'eye' : 'hidden'));
  }
  const clearHeader = check('clearHeader'), content = check('confirmContent'), plain = check('confirmPlain');
  const removeHeader = consent(clearHeader, '清除已保存的请求头');
  const approve = consent(content, '我信任此接收方，同意推送所有新短信的原文。');
  const approvePlain = consent(plain, '我确认这是可信内网，接受 HTTP 明文传输地址、短信和密钥的风险。');
  const headerHint = el('small');
  const save = submit('保存通道');
  const cancel = btn('取消', null, () => showList());
  const add = btn('添加通道', 'plus', () => edit({}), 'btn primary');
  const feedback = el('p', {role: 'status', class: 'push-feedback'});
  const reload = btn('重新加载', 'refresh', () => {
    if (!editing) return request();
    confirmAction('重新加载配置？', '未保存的 Webhook 修改将丢失。', '重新加载', () => { request(); });
  }, 'link');
  const message = div('split push-message', feedback, reload);
  const address = div('field', el('label', {class: 'label', for: url.id}, 'Webhook URL'),
    div('input-wrap', url, reveal), el('small', {}, '可包含路径和查询参数。推荐 HTTPS，明文 HTTP 仅限本机或私有 IPv4 地址。'));
  const unsaved = el('small', {class: 'push-draft'}, `更改地址、请求头或启用状态${resetNotice}仅改名保留任务与统计。`);
  const title = el('h2');
  const form = el('form', {id: 'webhook-push', class: 'settings', autocomplete: 'off'},
    panel(div('panel-head', title), div('inset', field('通道名称', name, '1–40 个字符。通道名称和 Webhook URL 均不可重复。'), address,
      div('field', div('form-grid push-header', field('请求头名称（可选）', headerName),
        field('请求头值 / 密钥', headerValue)), headerHint), removeHeader),
      el('label', {class: 'switch-row'}, div('', el('h3', {}, '启用此通道'),
        el('small', {}, '可先保存为停用状态，再从列表测试推送。')), enabled),
      div('inset', div('warning', icon('risk'), risk), approve, approvePlain, unsaved)),
    div('push-actions', cancel, save));
  const channels = div('push-rows');
  const list = el('section', {id: 'push-channels', class: 'panel'}, panelHead('Webhook 通道', add), channels);
  const body = div('stack', list, form, message);
  const status = el('aside', {id: 'push-status', class: 'panel inset'});
  const sample = {event: 'sms.received', id: '唯一字符串', device: '设备ID', sim_slot: 1,
    from: '10690000', to: '本机号码', content: '短信正文', received_at: '2027-01-02T00:05:00+08:00'};
  const guide = el('aside', {class: 'panel inset push-guide'}, el('h3', {}, '接收说明'),
    muted('新短信通过 POST 分别发送到所有已启用的通道，不补发历史短信。各通道独立重试，不受微信规则和静默时段限制。'),
    muted('请在 5 秒内返回 2xx 状态码。失败后依次间隔 10 秒、60 秒、300 秒重试，最多重试 3 次。请按 id 去重。'),
    el('details', {}, el('summary', {}, '查看 JSON 示例'), el('pre', {}, JSON.stringify(sample, null, 2))));
  const grid = div('settings-grid', body, div('stack', status, guide));
  if (demoMode) http.append(div('help', '仅供预览，不会读取真实配置、保存设置或发送请求。'));
  list.hidden = form.hidden = status.hidden = true;
  http.append(grid);
  root.replaceChildren(tabs, wechat, http);

  function select(webhook) {
    wechat.hidden = webhook;
    http.hidden = !webhook;
    wechatTab.setAttribute('aria-pressed', !webhook);
    httpTab.setAttribute('aria-pressed', webhook);
    mask();
    if (webhook && !saved) request();
  }
  function delivery(node, stats = {}) {
    const {sent = 0, failed = 0, pending = 0, lastAt, lastError, lastCode} = stats;
    const code = lastCode && lastError !== `HTTP ${lastCode}` ? ` · HTTP ${lastCode}` : '';
    node.replaceChildren(div('counts', `已发送 ${sent} · 待发送 ${pending} · 失败 ${failed}`),
      el('small', {}, `最近推送：${lastAt ? time(lastAt, true) : '暂无记录'}${code}`),
      lastError ? div('warning', icon('risk'), lastError) : '');
  }
  function update(stats) {
    if (!saved || demoMode || !stats?.channels) return;
    for (const ch of saved.channels) {
      const value = stats.channels.find(item => item.id === ch.id);
      if (value) {
        ch.status = value;
        delivery(rows.get(ch.id).stats, value);
      }
    }
    if (editing?.id) renderOverview();
  }
  function renderOverview() {
    status.hidden = false;
    if (editing?.id) {
      const stats = div('push-status');
      delivery(stats, editing.status);
      status.replaceChildren(div('split', el('h3', {}, editing.name), badge(editing)), origin(editing), stats);
      return;
    }
    const total = saved.channels.length, active = saved.channels.filter(ch => ch.enabled).length;
    status.replaceChildren(div('split', el('h3', {}, '推送概览'), pill(`已启用 ${active} 个`, !!active)),
      muted(`已配置 ${total} / ${saved.maxChannels} 个通道。保存后可单独测试，测试仅向该通道发送一条模拟短信，不重试、不计入统计。`),
      el('small', {}, '为保护密钥，仅显示地址的协议、主机和端口。'));
  }
  const badge = ch => pill(ch.enabled ? '已启用' : '已停用', ch.enabled);
  const origin = ch => div('push-origin', el('code', {}, ch.origin),
    el('small', {}, ch.headerSet ? `请求头：${ch.headerName}（值已隐藏）` : '未设置请求头'));
  function card(ch) {
    const toggle = btn(ch.enabled ? '停用' : '启用', 'power', () => {
      const next = !ch.enabled;
      const text = next ? `${risk}${insecure(ch) ? plainRisk : ''}确认信任此接收方并启用？` : resetNotice;
      confirmAction(`${next ? '启用' : '停用'}「${ch.name}」？`, `${ch.origin}。${text}`, next ? '确认启用' : '确认停用', () => {
        request('PUT', {id: ch.id, enabled: next, confirmContent: next, confirmPlain: next && insecure(ch)});
      });
    }, 'link');
    const test = btn('测试推送', 'send', () => {
      if (insecure(ch)) confirmAction(`测试「${ch.name}」？`, `${ch.origin}。${plainRisk}确认向该地址发送一条模拟短信？`,
        '确认测试', () => { probe(ch); });
      else probe(ch);
    }, 'link');
    const remove = btn('删除', 'trash', () => confirmAction(`删除「${ch.name}」？`,
      `将删除本通道的地址和请求头，${resetNotice}`, '确认删除', () => { request('DELETE', {id: ch.id}); }, true), 'link red');
    const stats = div('push-status'), result = el('p', {role: 'status', class: 'push-feedback'});
    const buttons = [test, btn('编辑', 'edit', () => edit(ch), 'link'), toggle, remove];
    rows.set(ch.id, {stats, result, buttons});
    delivery(stats, ch.status);
    return el('article', {class: 'push-channel inset'},
      div('split', div('identity', span('tile', icon('code')), el('h3', {}, ch.name)), badge(ch)),
      origin(ch), stats, div('push-controls', buttons), result);
  }
  async function probe(ch) {
    if (demoMode || busy || tests.get(ch.id)?.pending || !http.isConnected) return;
    const result = {pending: true, message: '正在测试…'};
    tests.set(ch.id, result);
    sync();
    try {
      const response = await api('push/test', 'POST', {revision: saved.revision, id: ch.id, confirmPlain: insecure(ch)});
      const code = response.statusCode ? `HTTP ${response.statusCode}` : '';
      const detail = response.error && response.error !== code ? response.error : '';
      result.error = !response.ok;
      result.message = [response.ok ? '测试成功' : '测试失败', code, detail].filter(Boolean).join(' · ');
    } catch (error) {
      if (error.name !== 'AbortError') {
        result.error = true;
        result.message = reason(error);
        result.reload = true;
      }
    } finally {
      result.pending = false;
      if (http.isConnected && tests.get(ch.id) === result) sync();
    }
  }
  function showList() {
    editing = null;
    mask();
    url.value = headerValue.value = '';
    rows.clear();
    channels.replaceChildren(...saved.channels.map(card));
    if (!saved.channels.length) channels.append(div('empty', span('empty-art', icon('code', 36)),
      el('h3', {}, '还没有 Webhook 通道'), muted('添加接收地址，先测试，再启用推送。')));
    form.hidden = message.hidden = true;
    list.hidden = false;
    renderOverview();
    sync();
  }
  function edit(ch) {
    editing = ch;
    title.textContent = ch.id ? '编辑通道' : '添加通道';
    name.value = ch.name || '';
    url.required = !ch.id;
    url.placeholder = ch.id ? '留空沿用已保存的地址' : 'https://example.com/sms';
    headerHint.textContent = ch.headerSet ? '变更地址或请求头名称后不会沿用原值，需要时请重新填写。' :
      '可自定义一个请求头，如 x-relay-key 或 Authorization。值仅限可见 ASCII 字符。';
    url.value = headerValue.value = '';
    headerName.value = ch.headerName || defaultName;
    enabled.checked = !!ch.enabled;
    content.checked = plain.checked = clearHeader.checked = false;
    removeHeader.hidden = !ch.headerSet;
    unsaved.hidden = !ch.id;
    mask();
    list.hidden = message.hidden = true;
    form.hidden = false;
    renderOverview();
    sync();
    name.focus();
  }
  function sync() {
    if (!saved) return;
    const locked = busy || demoMode;
    add.disabled = locked || saved.channels.length >= saved.maxChannels;
    reload.disabled = locked;
    for (const [id, row] of rows) {
      const test = tests.get(id);
      row.buttons.forEach(button => { button.disabled = locked || !!test?.pending; });
      row.result.classList.toggle('error', !!test?.error);
      row.result.textContent = test?.message || '';
      if (test?.reload) row.result.append(btn('重新加载', 'refresh', () => request(), 'link'));
    }
    if (!editing) return;
    const renamed = headerName.value !== (editing.headerName || defaultName);
    const changed = name.value.trim() !== editing.name || enabled.checked !== editing.enabled || url.value ||
      headerValue.value || renamed || clearHeader.checked;
    const active = enabled.checked, isPlain = /^http:/i.test(url.value.trim() || editing.origin);
    name.disabled = enabled.disabled = url.disabled = reveal.disabled = clearHeader.disabled = locked;
    content.disabled = plain.disabled = cancel.disabled = locked;
    headerName.disabled = headerValue.disabled = locked || clearHeader.checked;
    headerName.required = !!headerValue.value && !clearHeader.checked;
    headerValue.required = renamed && !!(headerName.value || editing.headerSet) && !clearHeader.checked;
    headerValue.placeholder = headerValue.required ? '请填写新值' : editing.headerSet && !url.value ? '留空沿用原值' : '不使用时留空';
    approve.hidden = !active;
    approvePlain.hidden = !active || !isPlain;
    save.disabled = locked || !changed || !name.value.trim() || (!editing.id && !url.value.trim()) ||
      (active && (!content.checked || (isPlain && !plain.checked)));
  }
  form.addEventListener('input', event => {
    if (event.target === url || event.target === enabled) content.checked = plain.checked = false;
    if (clearHeader.checked) headerValue.value = '';
    message.hidden = true;
    sync();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!editing || save.disabled) return;
    const data = {name: name.value.trim(), enabled: enabled.checked};
    if (editing.id) data.id = editing.id;
    if (url.value.trim()) data.url = url.value.trim();
    if (clearHeader.checked) data.headerValue = '';
    else if (headerValue.value) {
      data.headerName = headerName.value;
      data.headerValue = headerValue.value;
    }
    if (data.enabled) {
      data.confirmContent = content.checked;
      if (!approvePlain.hidden) data.confirmPlain = plain.checked;
    }
    request(editing.id ? 'PUT' : 'POST', data);
  });
  async function request(method = 'GET', data) {
    if (busy || !http.isConnected || (demoMode && method !== 'GET')) return;
    busy = true;
    sync();
    mask();
    message.hidden = false;
    reload.hidden = true;
    feedback.classList.remove('error');
    feedback.textContent = method === 'GET' ? '正在读取…' : '正在保存…';
    try {
      const result = demoMode ? {maxChannels: 16, channels: [
        {id: 'a', name: '家庭提醒', origin: 'https://example.com', enabled: true, headerSet: true, headerName: defaultName},
        {id: 'b', name: '备用服务', origin: 'https://example.org', enabled: false},
      ]} : await api('push', method, data && {revision: saved.revision, ...data});
      if (!http.isConnected) return;
      saved = result;
      if (method === 'GET') tests.clear();
      else tests.delete(data.id);
      showList();
      message.hidden = method === 'GET';
      feedback.textContent = method === 'DELETE' ? '已删除通道。' : '通道已保存。';
    } catch (error) {
      if (!http.isConnected || error.name === 'AbortError') return;
      feedback.classList.add('error');
      feedback.textContent = reason(error);
      reload.hidden = false;
      if (!http.hidden) message.scrollIntoView({block: 'center'});
    } finally {
      busy = false;
      if (http.isConnected) sync();
    }
  }
  function clearDraft() {
    mask();
    url.value = headerValue.value = '';
    if (editing && saved) showList();
  }
  select(false);
  window.addEventListener('pagehide', clearDraft);
  return {update, dispose() {
    window.removeEventListener('pagehide', clearDraft);
    clearDraft();
  }};
}
