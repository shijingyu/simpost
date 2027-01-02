// One shared list revision and delivery feed, with a separate draft per provider.
export function mountPush(root, wechat, ui) {
  const {el, div, span, icon, btn, field, input, submit, panel, muted, api,
    confirmAction, time, pill, demoMode} = ui;
  const providers = {wechat: '微信通知', webhook: 'Webhook 推送', wecom: '企业微信群机器人', pushplus: 'PushPlus', feishu: '飞书机器人'};
  const symbols = {wechat: 'bell', webhook: 'code', wecom: 'wecom', pushplus: 'pushplus', feishu: 'send'};
  const compact = {wechat: '微信通知', webhook: 'Webhook', wecom: '企业微信', pushplus: 'PushPlus', feishu: '飞书'};
  const buttons = Object.entries(providers).map(([key, label]) => {
    const button = btn([span('push-full', label), span('push-short', compact[key])], symbols[key], () => select(key), 'tab');
    button.setAttribute('aria-label', label);
    button.dataset.provider = key;
    return button;
  });
  const tabs = el('div', {class: 'tabs push-tabs', role: 'group', 'aria-label': '推送方式'}, buttons);
  const http = div('stack');
  let saved, editing, provider, busy = false;
  const tests = new Map(), rows = new Map(), drafts = new Map();
  const currentChannels = () => saved.channels.filter(ch => (ch.type || 'webhook') === provider);
  const plainRisk = 'HTTP 会明文传输地址、短信和密钥，仅限可信内网。';
  const risk = '将推送设备信息、发件人、本机号码和所有新短信原文，包括验证码和银行短信。';
  const groupRisk = '群内所有成员都能看到短信和验证码。';
  const riskFor = (type, topic) => risk + (type === 'wecom' || type === 'feishu' || (type === 'pushplus' && topic) ? groupRisk : '');
  const wecomPrefix = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=';
  const feishuPrefix = 'https://open.feishu.cn/open-apis/bot/v2/hook/';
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
  const token = secret('token', {maxlength: 512});
  const topic = input('topic', {maxlength: 64, autocapitalize: 'none', spellcheck: 'false', placeholder: '留空发给自己'});
  const signingKey = secret('secret', {maxlength: 512});
  const keyword = input('keyword', {maxlength: 64, placeholder: '例如：简信'});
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
  const clearSecret = check('clearSecret');
  const removeSecret = consent(clearSecret, '清除已保存的签名密钥');
  const approve = consent(content, '我信任此接收方，同意推送所有新短信的原文。');
  const approvePlain = consent(plain, '我确认这是可信内网，接受 HTTP 明文传输地址、短信和密钥的风险。');
  const headerHint = el('small');
  const save = submit('保存通道');
  const cancel = btn('取消', null, () => showList());
  const add = btn('添加通道', 'plus', () => edit({}), 'btn primary');
  const feedback = el('p', {role: 'status', class: 'push-feedback'});
  function refreshList() {
    if (!editing && !drafts.size) return request();
    confirmAction('重新加载配置？', '各推送通道未保存的修改将丢失。', '重新加载', () => { request(); });
  }
  const reload = btn('重新加载', 'refresh', refreshList, 'link');
  const message = div('split push-message', feedback, reload);
  const addressHint = el('small');
  const address = div('field', el('label', {class: 'label', for: url.id}, 'Webhook URL'),
    div('input-wrap', url, reveal), addressHint);
  const headers = div('field', div('form-grid push-header', field('请求头名称（可选）', headerName),
    field('请求头值 / 密钥', headerValue)), headerHint);
  const pushplusFields = div('push-fields', field('PushPlus Token', token, '填写 PushPlus 的个人令牌，请勿分享。'),
    field('群组编码（可选）', topic, '留空只发给自己，填写后会发给该群组的所有成员。'));
  const feishuFields = div('push-fields', field('签名密钥（可选）', signingKey,
    '机器人开启签名校验时请填写。更换地址后不会沿用原密钥。'), removeSecret,
    field('关键词（可选）', keyword, '将加在每条消息开头。若机器人启用了关键词校验，请填写匹配的关键词。'));
  const warning = span('', risk);
  const unsaved = el('small', {class: 'push-draft'});
  const title = el('h2');
  const form = el('form', {id: 'webhook-push', class: 'settings', autocomplete: 'off'},
    panel(div('panel-head', title), div('inset', field('通道名称', name, '1–40 个字符，所有通道的名称不能重复。'),
      address, headers, removeHeader, pushplusFields, feishuFields),
      el('label', {class: 'switch-row'}, div('', el('h3', {}, '启用此通道'),
        el('small', {}, '可先保存为停用状态，再从列表测试推送。')), enabled),
      div('inset', div('warning', icon('risk'), warning), approve, approvePlain, unsaved)),
    div('push-actions', cancel, save));
  const channels = div('push-rows');
  const listTitle = el('h2');
  const list = el('section', {id: 'push-channels', class: 'panel'}, div('panel-head', listTitle, add), channels);
  const body = div('stack', list, form, message);
  const status = el('aside', {id: 'push-status', class: 'panel inset'});
  const sample = {event: 'sms.received', id: '唯一字符串', device: '设备ID', sim_slot: 1,
    from: '10690000', to: '本机号码', content: '短信正文', received_at: '2027-01-02T00:05:00+08:00'};
  const guides = {
    webhook: [muted('请在 5 秒内返回 HTTP 2xx，并按 id 去重。'),
      el('details', {}, el('summary', {}, '查看 JSON 示例'), el('pre', {}, JSON.stringify(sample, null, 2)))],
    wecom: [muted('从企业微信群机器人设置中复制完整 Webhook 地址，保留末尾的 key。先保存为停用，测试并在群里确认后再启用。'),
      muted('只有企业微信返回 errcode=0 才算成功。正文和发件人等信息合计超过 2048 字节时不发送，也不截断。'),
      muted('同一地址不能重复添加。如果已填入「Webhook 推送」，请核对后删除对应旧通道，或改用新的机器人地址。')],
    pushplus: [muted('填写 Token，群组编码留空默认发给自己。发到群组时，所有成员都能看到短信和验证码。'),
      muted('code=200 表示平台已受理，不代表送达。账号受限（code=900）时不重试。')],
    feishu: [muted('从飞书群的自定义机器人复制 Webhook 地址。若开启了签名或关键词校验，请填写相应设置。'),
      muted('飞书返回 code=0 才算成功。请求体超过 20 KB 时不发送，也不截断。')],
  };
  const guide = el('aside', {class: 'panel inset push-guide'});
  const grid = div('settings-grid', body, div('stack', status, guide));
  if (demoMode) http.append(div('help', '仅供预览，不会读取真实配置、保存设置或发送请求。'));
  list.hidden = form.hidden = status.hidden = true;
  http.append(grid);
  root.replaceChildren(tabs, wechat, http);

  function select(key) {
    wechat.hidden = key !== 'wechat';
    http.hidden = !wechat.hidden;
    for (const button of buttons) button.setAttribute('aria-pressed', button.dataset.provider === key);
    mask();
    if (key === 'wechat') return;
    if (provider === key && saved) return;
    if (editing) {
      // Drafts never leave this page. Keep the fields separate, even for the
      // providers that accept a URL. Never cache a revealed URL state.
      const fields = [...form.querySelectorAll('input')].map(node => {
        const prop = node.type === 'checkbox' ? 'checked' : 'value';
        return [node, prop, node[prop]];
      });
      drafts.set(provider, {id: editing.id, fields});
    }
    provider = key;
    listTitle.textContent = {webhook: 'Webhook 通道', wecom: '企业微信群机器人', pushplus: 'PushPlus 通道', feishu: '飞书机器人通道'}[key];
    guide.replaceChildren(el('h3', {}, '接收说明'), ...guides[key],
      muted('新短信会发给所有已启用的推送通道，不补发历史短信。微信通知规则和静默时段不影响这些通道。'),
      muted('各通道独立重试，间隔为 10 秒、60 秒和 300 秒。'));
    if (!saved) return request();
    showList();
    const draft = drafts.get(key);
    if (draft) {
      drafts.delete(key);
      edit(draft.id ? currentChannels().find(ch => ch.id === draft.id) : {}, false);
      for (const [node, prop, value] of draft.fields) node[prop] = value;
      sync();
    }
  }
  function delivery(node, ch) {
    const stats = ch.status || {};
    const {sent = 0, failed = 0, pending = 0, lastAt, lastError, lastCode} = stats;
    const code = lastCode && lastError !== `HTTP ${lastCode}` ? ` · HTTP ${lastCode}` : '';
    const sentLabel = ch.type === 'pushplus' ? '已受理' : '已发送';
    node.replaceChildren(div('counts', `${sentLabel} ${sent} · 待发送 ${pending} · 失败 ${failed}`),
      el('small', {}, `最近推送：${lastAt ? time(lastAt, true) : '暂无记录'}${code}`),
      lastError ? div('warning', icon('risk'), lastError) : '');
  }
  function update(stats) {
    if (!saved || demoMode || !stats?.channels) return;
    for (const ch of saved.channels) {
      const value = stats.channels.find(item => item.id === ch.id);
      if (value) {
        ch.status = value;
        const row = rows.get(ch.id);
        if (row) delivery(row.stats, ch);
      }
    }
    if (editing?.id) renderOverview();
  }
  function renderOverview() {
    status.hidden = false;
    if (editing?.id) {
      const stats = div('push-status');
      delivery(stats, editing);
      status.replaceChildren(div('split', el('h3', {}, editing.name), badge(editing)), origin(editing), stats);
      return;
    }
    const group = currentChannels(), active = group.filter(ch => ch.enabled).length;
    status.replaceChildren(div('split', el('h3', {}, '推送概览'), pill(`已启用 ${active} / ${group.length}`, !!active)),
      muted('测试仅向选中的通道发送一条模拟短信，不重试、不计入统计。'),
      el('small', {}, `Webhook、企业微信、PushPlus 和飞书共用 ${saved.maxChannels} 个名额，已使用 ${saved.channels.length} 个。`));
  }
  const badge = ch => pill(ch.enabled ? '已启用' : '已停用', ch.enabled);
  function origin(ch) {
    let detail;
    if (ch.type === 'wecom') {
      detail = '群机器人 · 地址密钥已隐藏';
    } else if (ch.type === 'pushplus') {
      detail = `${ch.topic ? `群组：${ch.topic}` : '仅发给自己'} · ${ch.tokenSet ? '已设置 Token' : '未设置 Token'}`;
    } else if (ch.type === 'feishu') {
      detail = `${ch.keyword ? `关键词：${ch.keyword}` : '未设置关键词'} · ${ch.secretSet ? '已设置签名密钥' : '未设置签名密钥'}`;
    } else {
      detail = ch.headerSet ? `请求头：${ch.headerName}（值已隐藏）` : '未设置请求头';
    }
    return div('push-origin', el('code', {}, ch.origin), el('small', {}, detail));
  }
  function card(ch) {
    const toggle = btn(ch.enabled ? '停用' : '启用', 'power', () => {
      const next = !ch.enabled;
      const text = next ? `${riskFor(ch.type, ch.topic)}${insecure(ch) ? plainRisk : ''}确认信任此接收方并启用？` : resetNotice;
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
      `将删除本通道的配置和密钥，${resetNotice}`, '确认删除', () => { request('DELETE', {id: ch.id}); }, true), 'link red');
    const stats = div('push-status'), result = el('p', {role: 'status', class: 'push-feedback'});
    const buttons = [test, btn('编辑', 'edit', () => edit(ch), 'link'), toggle, remove];
    rows.set(ch.id, {stats, result, buttons});
    delivery(stats, ch);
    const symbol = symbols[provider];
    return el('article', {class: 'push-channel inset', 'data-type': ch.type || 'webhook'},
      div('split', div('identity', span('tile', icon(symbol)), el('h3', {}, ch.name)), badge(ch)),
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
      const success = ch.type === 'wecom' ? '测试成功：企业微信已受理（errcode=0），请在群里确认' :
        ch.type === 'pushplus' ? '测试成功：PushPlus 仅受理，不代表送达' :
        ch.type === 'webhook' && ch.origin === 'https://qyapi.weixin.qq.com' ? '仅确认 HTTP 连通，群机器人请使用「企业微信群机器人」通道' : '测试成功';
      result.message = [response.ok ? success : '测试失败', code, detail].filter(Boolean).join(' · ');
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
    clearCredentials();
    rows.clear();
    const group = currentChannels();
    channels.replaceChildren(...group.map(card));
    if (!group.length) channels.append(div('empty', span('empty-art', icon(symbols[provider], 36)),
      el('h3', {}, `还没有 ${listTitle.textContent}`), muted(saved.channels.length >= saved.maxChannels ?
        '已达到通道总数上限。请先删除不再使用的通道。' : '添加通道后，可先测试再启用。')));
    form.hidden = message.hidden = true;
    list.hidden = false;
    renderOverview();
    sync();
  }
  function clearCredentials() {
    mask();
    url.value = headerValue.value = token.value = signingKey.value = '';
    content.checked = plain.checked = clearHeader.checked = clearSecret.checked = false;
  }
  function configureFields(ch) {
    clearCredentials();
    const wecom = provider === 'wecom';
    const webhook = provider === 'webhook', pushplus = provider === 'pushplus', feishu = provider === 'feishu';
    address.hidden = pushplus;
    headers.hidden = !webhook;
    removeHeader.hidden = !webhook || !ch.headerSet;
    pushplusFields.hidden = !pushplus;
    feishuFields.hidden = !feishu;
    removeSecret.hidden = !feishu || !ch.secretSet;
    url.required = !pushplus && !ch.id;
    url.placeholder = ch.id ? '留空沿用已保存的地址' : wecom ? '粘贴完整的群机器人 Webhook 地址' : feishu ? `${feishuPrefix}…` : 'https://example.com/sms';
    addressHint.textContent = wecom ? `地址格式：${wecomPrefix}…　请勿分享密钥。` :
      feishu ? `仅支持飞书自定义机器人的地址：${feishuPrefix}…` :
      '地址不可重复，可包含路径和查询参数。推荐 HTTPS，明文 HTTP 仅限本机或私有 IPv4 地址。';
    if (wecom) {
      url.pattern = 'https://qyapi\\.weixin\\.qq\\.com/cgi-bin/webhook/send\\?key=[a-zA-Z0-9_\\-]{1,256}';
      url.title = `请填写完整的企业微信群机器人地址：${wecomPrefix}…`;
    } else if (feishu) {
      url.pattern = 'https://open\\.feishu\\.cn/open-apis/bot/v2/hook/[a-zA-Z0-9_\\-]+';
      url.title = `请填写完整的飞书机器人地址：${feishuPrefix}…`;
    } else {
      url.removeAttribute('pattern');
      url.removeAttribute('title');
    }
    headerHint.textContent = ch.headerSet ? '变更地址或请求头名称后不会沿用原值，需要时请重新填写。' :
      '可自定义一个请求头，如 x-relay-key 或 Authorization。值仅限可见 ASCII 字符。';
    headerName.value = ch.headerName || defaultName;
    token.required = pushplus && !ch.tokenSet;
    token.placeholder = ch.tokenSet ? '留空沿用已保存的 Token' : '请输入 Token';
    topic.value = ch.topic || '';
    keyword.value = ch.keyword || '';
    const config = webhook ? '地址、请求头' : wecom ? '地址' : pushplus ? 'Token、群组编码' : '地址、签名密钥、关键词';
    unsaved.textContent = `更改${config}或启用状态${resetNotice}仅改名保留任务与统计。`;
    unsaved.hidden = !ch.id;
  }
  function edit(ch, focus = true) {
    editing = ch;
    title.textContent = `${ch.id ? '编辑' : '添加'} ${listTitle.textContent}`;
    name.value = ch.name || '';
    enabled.checked = !!ch.enabled;
    configureFields(ch);
    list.hidden = message.hidden = true;
    form.hidden = false;
    renderOverview();
    sync();
    if (focus) name.focus();
  }
  function sync() {
    for (const button of buttons) button.disabled = busy && !!saved;
    if (!saved) return;
    const locked = busy || demoMode;
    add.disabled = locked || saved.channels.length >= saved.maxChannels;
    reload.disabled = locked;
    for (const [id, row] of rows) {
      const test = tests.get(id);
      row.buttons.forEach(button => { button.disabled = locked || !!test?.pending; });
      row.result.classList.toggle('error', !!test?.error);
      row.result.textContent = test?.message || '';
      if (test?.reload) row.result.append(btn('重新加载', 'refresh', refreshList, 'link'));
    }
    if (!editing) return;
    const webhook = provider === 'webhook', pushplus = provider === 'pushplus', feishu = provider === 'feishu';
    const renamed = headerName.value !== (editing.headerName || defaultName);
    const changed = name.value.trim() !== editing.name || enabled.checked !== editing.enabled ||
      (!pushplus && url.value.trim()) || (webhook && (headerValue.value || renamed || clearHeader.checked)) ||
      (pushplus && (token.value.trim() || topic.value.trim() !== (editing.topic || ''))) ||
      (feishu && (signingKey.value.trim() || clearSecret.checked || keyword.value.trim() !== (editing.keyword || '')));
    const active = enabled.checked, isPlain = webhook && /^http:/i.test(url.value.trim() || editing.origin);
    name.disabled = enabled.disabled = cancel.disabled = locked;
    url.disabled = reveal.disabled = locked || pushplus;
    clearHeader.disabled = locked || removeHeader.hidden;
    headerName.disabled = headerValue.disabled = locked || !webhook || clearHeader.checked;
    headerName.required = webhook && !!headerValue.value && !clearHeader.checked;
    headerValue.required = webhook && renamed && !!(headerName.value || editing.headerSet) && !clearHeader.checked;
    headerValue.placeholder = headerValue.required ? '请填写新值' : editing.headerSet && !url.value ? '留空沿用原值' : '不使用时留空';
    token.disabled = topic.disabled = locked || !pushplus;
    keyword.disabled = locked || !feishu;
    clearSecret.disabled = locked || removeSecret.hidden;
    signingKey.disabled = locked || !feishu || clearSecret.checked;
    signingKey.placeholder = editing.secretSet && !url.value.trim() && !clearSecret.checked ? '留空沿用原密钥' : '不使用时留空';
    warning.textContent = riskFor(provider, topic.value.trim());
    approve.hidden = !active;
    approvePlain.hidden = !active || !isPlain;
    content.disabled = locked || approve.hidden;
    plain.disabled = locked || approvePlain.hidden;
    save.disabled = locked || !changed || !name.value.trim() || (url.required && !url.value.trim()) ||
      (token.required && !token.value.trim()) ||
      (active && (!content.checked || (isPlain && !plain.checked)));
  }
  form.addEventListener('input', event => {
    if ([url, enabled, token, topic, signingKey, clearSecret, keyword].includes(event.target)) content.checked = plain.checked = false;
    if (clearHeader.checked) headerValue.value = '';
    if (clearSecret.checked) signingKey.value = '';
    message.hidden = true;
    sync();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!editing || save.disabled) return;
    const data = {type: provider, name: name.value.trim(), enabled: enabled.checked};
    if (editing.id) data.id = editing.id;
    if (data.type === 'pushplus') {
      if (token.value.trim()) data.token = token.value.trim();
      data.topic = topic.value.trim();
    } else {
      if (url.value.trim()) data.url = url.value.trim();
      if (data.type === 'feishu') {
        if (clearSecret.checked) data.secret = '';
        else if (signingKey.value.trim()) data.secret = signingKey.value.trim();
        data.keyword = keyword.value.trim();
      } else if (data.type === 'webhook' && clearHeader.checked) data.headerValue = '';
      else if (data.type === 'webhook' && headerValue.value) {
        data.headerName = headerName.value;
        data.headerValue = headerValue.value;
      }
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
        {id: 'a', type: 'webhook', name: '家庭提醒', origin: 'https://example.com', enabled: true, headerSet: true, headerName: defaultName},
        {id: 'd', type: 'wecom', name: '企业微信通知群', origin: 'https://qyapi.weixin.qq.com', enabled: false},
        {id: 'b', type: 'pushplus', name: '个人通知', origin: 'https://www.pushplus.plus', enabled: true, tokenSet: true, topic: ''},
        {id: 'c', type: 'feishu', name: '值班群', origin: 'https://open.feishu.cn', enabled: false, secretSet: true, keyword: '简信'},
      ]} : await api('push', method, data && {revision: saved.revision, ...data});
      if (!http.isConnected) return;
      saved = result;
      if (method === 'GET') { tests.clear(); drafts.clear(); }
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
    drafts.clear();
    if (editing && saved) showList();
    else clearCredentials();
  }
  select('wechat');
  window.addEventListener('pagehide', clearDraft);
  return {update, dispose() {
    window.removeEventListener('pagehide', clearDraft);
    clearDraft();
  }};
}
