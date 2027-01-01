// Keep both channels mounted. A summary refresh updates delivery data, never the draft.
export function mountPush(root, wechat, ui) {
  const {el, div, span, icon, btn, field, input, submit, panel, panelHead, muted, api,
    confirmAction, time, pill, demoMode} = ui;
  const wechatTab = btn('微信通知', 'bell', () => select(false), 'tab');
  const httpTab = btn('Webhook 推送', 'code', () => select(true), 'tab');
  const tabs = el('div', {class: 'tabs push-tabs', role: 'group', 'aria-label': '推送方式'}, wechatTab, httpTab);
  const http = div('stack');
  let saved, busy = false;

  const check = name => input(name, {type: 'checkbox'});
  const consent = (node, text) => el('label', {class: 'push-consent'}, node, span('', text));
  const enabled = input('enabled', {type: 'checkbox', role: 'switch'});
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
  const save = submit('保存设置');
  const test = btn('测试推送', 'send', () => {
    if (test.disabled || dirty()) return;
    const data = {revision: saved.revision};
    if (plain.checked) data.confirmPlain = true;
    request('push/test', 'POST', data);
  });
  const clear = btn('清除配置', 'trash', () => confirmAction('清除 Webhook 推送配置？',
    '将停用 Webhook 推送，删除已保存的地址、请求头、待推送任务和推送统计。微信通知不受影响。', '确认清除', () => {
      request('push', 'PUT', {revision: saved.revision, enabled: false, url: ''});
    }, true), 'link red');
  const feedback = el('p', {role: 'status', class: 'push-feedback'});
  const reload = btn('重新加载', 'refresh', () => {
    if (!saved || !dirty()) return request();
    confirmAction('重新加载配置？', '未保存的 Webhook 修改将丢失。', '重新加载', () => { request(); });
  }, 'link');
  const message = div('split push-message', feedback, reload);
  const address = div('field', el('label', {class: 'label', for: url.id}, 'Webhook URL'),
    div('input-wrap', url, reveal), el('small', {}, '可包含路径和查询参数。推荐 HTTPS，明文 HTTP 仅限本机或私有 IPv4 地址。'));
  const unsaved = el('small', {class: 'push-draft'}, '保存变更会取消待推送任务（含重试）并重置推送统计。');
  const form = el('form', {id: 'webhook-push', class: 'settings', autocomplete: 'off'},
    panel(el('label', {class: 'switch-row'}, div('', el('h3', {}, '启用 Webhook 推送'),
      el('small', {}, '每条新短信入库后，通过 POST 发送 JSON。不补发历史短信。')), enabled)),
    panel(panelHead('接收地址', clear), div('inset', address,
      div('field', div('form-grid push-header', field('请求头名称（可选）', headerName),
        field('请求头值 / 密钥', headerValue)), headerHint), removeHeader,
      div('warning', icon('risk'), '将推送设备信息、发件人、本机号码和所有新短信原文，包括验证码和银行短信。不受微信提醒规则和静默时段限制。'),
      approve, approvePlain, unsaved)),
    div('push-actions', test, save),
    el('small', {}, '保存地址后即可测试，无需启用。仅发送一条模拟短信，不重试、不计入统计。'));
  const status = el('aside', {id: 'push-status', class: 'panel inset'});
  const sample = {event: 'sms.received', id: '唯一字符串', device: '设备ID', sim_slot: 1,
    from: '10690000', to: '本机号码', content: '短信正文', received_at: '2027-01-02T00:05:00+08:00'};
  const guide = el('aside', {class: 'panel inset push-guide'}, el('h3', {}, '接收说明'),
    muted('请在 5 秒内返回 2xx 状态码。失败后依次间隔 10 秒、60 秒、300 秒重试，最多重试 3 次。请按 id 去重。'),
    el('details', {}, el('summary', {}, '查看 JSON 示例'), el('pre', {}, JSON.stringify(sample, null, 2))));
  const grid = div('settings-grid', form, div('stack', status, guide));
  grid.hidden = true;
  if (demoMode) http.append(div('help', '仅供预览，不会读取真实配置、保存设置或发送请求。'));
  http.append(grid, message);
  root.replaceChildren(tabs, wechat, http);

  function select(webhook) {
    wechat.hidden = webhook;
    http.hidden = !webhook;
    wechatTab.setAttribute('aria-pressed', !webhook);
    httpTab.setAttribute('aria-pressed', webhook);
    mask();
    if (webhook && !saved) request();
  }
  function update(stats) {
    if (!saved) return;
    const {sent = 0, failed = 0, pending = 0, lastAt, lastError, lastCode} = stats || {};
    status.replaceChildren(div('split', el('h3', {}, '推送状态'),
      pill(saved.enabled ? '已启用' : saved.configured ? '已停用' : '未配置', saved.enabled)),
      saved.configured ? div('push-origin', el('code', {}, saved.origin),
        el('small', {}, `已隐藏路径和查询参数 · ${saved.headerSet ? '已设置' : '未设置'}请求头`)) : muted('尚未保存 Webhook 地址。'),
      div('counts', `已发送 ${sent} · 待发送 ${pending} · 失败 ${failed}`),
      muted(`最近推送：${lastAt ? time(lastAt, true) : '暂无记录'}${lastCode && lastError !== `HTTP ${lastCode}` ? ` · HTTP ${lastCode}` : ''}`),
      lastError ? div('warning', icon('risk'), lastError) : '');
  }
  const renamed = () => headerName.value !== (saved.headerName || defaultName);
  function dirty() {
    return enabled.checked !== saved.enabled || !!url.value || !!headerValue.value || renamed() || clearHeader.checked;
  }
  function sync() {
    if (!saved) return;
    const changed = dirty(), active = enabled.checked;
    const insecure = /^http:/i.test(url.value.trim() || saved.origin);
    const locked = busy || demoMode;
    enabled.disabled = url.disabled = reveal.disabled = clearHeader.disabled = content.disabled = plain.disabled = locked;
    headerName.disabled = headerValue.disabled = locked || clearHeader.checked;
    headerName.required = !!headerValue.value && !clearHeader.checked;
    headerValue.required = renamed() && !!(headerName.value || saved.headerSet) && !clearHeader.checked;
    headerValue.placeholder = headerValue.required ? '请填写新值' : saved.headerSet && !url.value ? '留空沿用原值' : '不使用时留空';
    removeHeader.hidden = !saved.headerSet;
    clear.hidden = !saved.configured;
    clear.disabled = reload.disabled = locked;
    unsaved.hidden = !changed || !saved.configured;
    approve.hidden = !(active && changed);
    approvePlain.hidden = !(insecure && (active || !changed));
    test.disabled = locked || !saved.configured || changed || (insecure && !plain.checked);
    save.disabled = locked || !changed || (!saved.configured && !url.value.trim()) ||
      (active && (!content.checked || (insecure && !plain.checked)));
  }
  form.addEventListener('input', event => {
    if (event.target === url || event.target === enabled) content.checked = plain.checked = false;
    if (clearHeader.checked) headerValue.value = '';
    message.hidden = true;
    sync();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (save.disabled) return;
    const data = {revision: saved.revision, enabled: enabled.checked};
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
    request('push', 'PUT', data);
  });
  function reset() {
    mask();
    url.value = headerValue.value = '';
    headerName.value = saved?.headerName || defaultName;
    content.checked = plain.checked = clearHeader.checked = false;
    enabled.checked = !!saved?.enabled;
    sync();
  }
  async function request(path = 'push', method = 'GET', data) {
    if (busy || !http.isConnected || (demoMode && method !== 'GET')) return;
    busy = true;
    sync();
    mask();
    message.hidden = false;
    reload.hidden = true;
    feedback.classList.remove('error');
    feedback.textContent = {GET: '正在读取…', PUT: '正在保存…', POST: '正在测试…'}[method];
    try {
      const result = demoMode ? {enabled: false, configured: false} : await api(path, method, data);
      if (!http.isConnected) return;
      if (method === 'POST') {
        const code = result.statusCode ? `HTTP ${result.statusCode}` : '';
        const reason = result.error && result.error !== code ? result.error : '';
        feedback.classList.toggle('error', !result.ok);
        feedback.textContent = [result.ok ? '测试成功' : '测试失败', code, reason].filter(Boolean).join(' · ');
        return;
      }
      saved = result;
      grid.hidden = false;
      form.append(message);
      url.placeholder = saved.configured ? '留空沿用已保存的地址' : 'https://example.com/sms';
      headerHint.textContent = saved.headerSet ? '变更地址或请求头名称后不会沿用原值，需要时请重新填写。' :
        '可自定义一个请求头，如 x-relay-key 或 Authorization。值仅限可见 ASCII 字符。';
      reset();
      update(saved.status);
      message.hidden = method === 'GET';
      feedback.textContent = saved.configured ? 'Webhook 推送设置已保存。' : '已清除 Webhook 推送配置。';
    } catch (error) {
      if (!http.isConnected || error.name === 'AbortError') return;
      feedback.classList.add('error');
      feedback.textContent = error instanceof TypeError ? '连接失败，请检查网络后重试' : error.message;
      reload.hidden = false;
    } finally {
      busy = false;
      if (http.isConnected) sync();
    }
  }
  select(false);
  window.addEventListener('pagehide', reset);
  return {update, dispose() {
    window.removeEventListener('pagehide', reset);
    reset();
  }};
}
