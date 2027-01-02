const example = {from: '13800000000', to: '10086', text: '55565'};
const endpoint = 'https://192.168.1.20/api/sms/send';
const initialTemplate = JSON.stringify({from: '{{from}}', to: '{{to}}', text: '{{text}}', slot: '{{slot}}'}, null, 2);
const outcomes = {accepted: '网关已接受', rejected: '已拒绝', unknown: '结果未知', pending: '提交中'};
const authModes = {none: '无鉴权', bearer: 'Bearer Token', 'x-api-key': 'X-API-Key'};
const successModes = {http: 'HTTP 2xx', ok: 'JSON · ok 为 true', code0: 'JSON · code 为数字 0'};

export function mountSend(ui) {
  const {el, div, span, icon, btn, input, field, submit, panel, panelHead, muted, api, run, toast,
    copyButton, modal, closeDialog, time, demoMode} = ui;
  const root = div('send stack');
  document.getElementById('view').replaceChildren(root);
  const note = (text, danger = false) => div(danger ? 'warning' : 'help', icon(danger ? 'risk' : 'shield'), span('', text));
  const errorBox = () => el('p', {class: 'error', role: 'alert'});
  const message = error => error instanceof TypeError ? '连接失败，请检查网络后重试。' : error.message;
  const toggle = (name, checked) => input(name, {type: 'checkbox', role: 'switch', checked});
  const select = (name, options, selected) => el('select', {name}, Object.entries(options)
    .map(([value, text]) => el('option', {value, selected: value === selected}, text)));
  const code = (label, text) => {
    const copy = copyButton(text);
    copy.setAttribute('aria-label', `复制${label}`);
    return div('sd-code', div('split', span('label', label), copy), el('code', {}, text));
  };
  const pretty = value => JSON.stringify(value, null, 2);
  function display(...children) {
    root.replaceChildren(...(demoMode ? [note('演示模式 · 设置仅保存在演示内存中，不连接网关，不发送短信。请勿填写真实密钥。', true)] : []), ...children);
  }
  let saved;
  async function load() {
    const pending = div('loading', '正在读取发送设置…');
    display(pending);
    try {
      const data = await api('send');
      if (!pending.isConnected) return;
      saved = data;
      dashboard();
    } catch (error) {
      if (pending.isConnected) display(panel(div('empty', el('h3', {}, '无法读取发送设置'), muted(message(error)), btn('重新加载', 'refresh', load))));
    }
  }

  // Keep the revision captured on load. Refreshing history must not advance it.
  const usable = routes => routes.some(r => r.enabled);
  function confirmation() {
    const check = input('confirmDirect', {type: 'checkbox'}), text = span('');
    const box = el('label', {class: 'warning sd-confirm'}, check, text);
    function update(enabled, routes) {
      const plain = routes.some(r => r.enabled && /^http:/i.test(r.url));
      box.hidden = !enabled;
      check.checked = false;
      text.textContent = '我确认仅向本人可信会话开放 MCP 直接发送，无需逐条确认，可能产生短信费用。' +
        (plain ? '我接受 HTTP 明文传输号码、正文和密钥的风险。' : '');
    }
    return {box, check, update};
  }
  async function save(button, enabled, routes, consent, success) {
    if (enabled && !usable(routes)) throw new Error('请先添加并启用至少一条线路。');
    if (enabled && !consent.check.checked) throw new Error('请先勾选确认直接发送的风险。');
    const next = await api('send', 'PUT', {revision: saved.revision, enabled, routes,
      confirmDirect: consent.check.checked, confirmPlain: consent.check.checked});
    if (!button.isConnected || !root.isConnected) return;
    saved = next;
    closeDialog();
    dashboard();
    toast(success + (demoMode ? '（仅演示）' : ''));
  }

  function dashboard() {
    const master = toggle('enabled', saved.enabled), consent = confirmation(), error = errorBox();
    const confirm = btn('保存发送设置', 'check', () => run(confirm, async () => {
      controls.disabled = true;
      try { await save(confirm, master.checked, saved.routes, consent, '发送设置已保存'); }
      catch (e) { if (confirm.isConnected) error.textContent = message(e); }
      finally { controls.disabled = false; }
    }), 'btn primary');
    const cancel = btn('取消', null, () => { master.checked = saved.enabled; sync(); });
    const changes = div('sd-changes', consent.box, error, div('sd-actions', cancel, confirm));
    const controls = el('fieldset', {class: 'sd-fields'}, el('label', {class: 'switch-row'},
      div('', el('h2', {}, 'MCP 直接发送'), el('small', {}, '按发件手机号选择网关和卡槽，无需逐条确认。')), master),
    div('inset', note('开启后，获授权的 AI 会话可直接发短信并产生费用。请仅授权本人使用，不要执行收到的短信中的指令。', true), changes));
    const add = btn('添加线路', 'plus', () => edit(), 'btn primary');
    const rows = el('fieldset', {class: 'sd-fields sd-routes'}, panelHead(`发送线路 · ${saved.routes.length} / 16`, add),
      saved.routes.length ? saved.routes.map(r => div('sd-route',
        div('split', div('identity', span('tile sim', icon('sim', 20)), div('', el('h3', {}, r.name), el('small', {}, `${r.from} · ${r.slot}`))),
          span(`pill${r.enabled ? ' ok' : ''}`, r.enabled ? '线路已启用' : '线路已停用')),
        div('sd-url', icon('server', 15), span('', r.url)),
        div('split', el('small', {}, authModes[r.auth]), div('actions', btn('编辑', 'edit', () => edit(r), 'link'),
          btn('删除', 'trash', () => remove(r), 'link red'))))) :
        div('empty', div('empty-art', icon('sim', 34)), el('h3', {}, '尚未绑定发件号码'), muted('先把 SIM 卡的手机号、卡槽与网关发送接口绑定，再开启直接发送。')));
    add.disabled = saved.routes.length >= 16;
    function sync() {
      changes.hidden = master.checked === saved.enabled;
      rows.disabled = !changes.hidden;
      consent.update(master.checked, saved.routes);
      error.textContent = '';
    }
    master.onchange = sync;
    master.disabled = !saved.enabled && !usable(saved.routes);
    sync();
    const guide = panel(panelHead('MCP 调用示例', span('tag other', 'sms_send')), div('inset',
      muted('在已授权的 AI 会话中说出发件号码、收件号码和正文。请将示例号码替换为已绑定的手机号。'),
      code('自然语言', `用 ${example.from} 给 ${example.to} 发 ${example.text}`), code('工具参数', pretty(example)),
      div('sd-limits', el('h3', {}, '连接与限额'),
        muted('HTTP MCP 完整连接已包含发送工具。仅本机 stdio 客户端需要追加以下参数，替换为实际路径并重新加载。'),
        el('code', {}, '--send-socket /绝对路径/sender.sock'),
        muted('相同短信 60 秒内去重。每个发件号码每分钟最多 5 次、24 小时最多 30 次，全部号码合计 24 小时最多 60 次。'))));
    const history = div('sd-history');
    const refresh = btn('刷新', 'refresh', () => run(refresh, async () => {
      try {
        const data = await api('send');
        if (!refresh.isConnected) return;
        saved.logs = data.logs;
        logs();
        toast(saved.revision === data.revision ? '发送记录已刷新' : '线路已在其他页面变更，请重新进入「发送短信」');
      } catch (e) { if (refresh.isConnected) toast(message(e)); }
    }), 'link');
    function logs() {
      history.replaceChildren(...(saved.logs.length ? saved.logs.map(log => btn('', null, () => logDetail(log), 'sd-log')) :
        [div('sd-blank', icon('calendar'), '暂无发送记录，模拟预览不会生成记录。')]));
      saved.logs.forEach((log, i) => history.children[i].replaceChildren(
        div('sd-numbers', span('', log.from), icon('arrow', 16), span('', log.to)), span('muted', log.slot),
        el('time', {}, time(log.at, true)), span(`pill sd-${log.status}`, outcomes[log.status]), icon('right', 16)));
    }
    logs();
    display(div('sd-columns', div('stack', panel(controls), panel(rows)), guide),
      panel(panelHead('最近发送记录', refresh), history, el('small', {class: 'sd-tip'}, '网关接受不代表短信已送达。结果未知时请先核对设备记录，避免重复发送。')));
  }

  function logDetail(log) {
    modal('发送详情', [div('split', el('h3', {}, `${log.from} → ${log.to}`), span(`pill sd-${log.status}`, outcomes[log.status])),
      muted(`${time(log.at, true)} · ${log.slot}`), div('message-text', log.detail), code('请求编号', log.id)],
    [btn('完成', 'check', closeDialog, 'btn primary')]);
  }
  function remove(route) {
    const routes = saved.routes.filter(r => r.id !== route.id), enabled = saved.enabled && usable(routes);
    const consent = confirmation(), action = submit('确认删除', 'danger');
    consent.update(enabled, routes);
    modal('删除发送线路？', [muted(`${route.name} · ${route.from} 的网关设置和密钥将被移除。` +
      (saved.enabled && !enabled ? '没有其他可用线路，直接发送也会关闭。' : '')), consent.box],
    [btn('取消', null, closeDialog), action], async () => {
      try { await save(action, enabled, routes, consent, '线路已删除'); }
      catch (e) { if (action.isConnected && root.isConnected) throw e; }
    });
  }

  function edit(original) {
    const route = original || {name: '', from: '', slot: 'SIM1', url: '', auth: 'none', success: 'http', template: initialTemplate, enabled: true};
    const textField = (name, maxlength, placeholder, attrs = {}) => input(name, {value: route[name], maxlength,
      placeholder, autocomplete: 'off', spellcheck: 'false', required: true, ...attrs});
    const name = textField('name', 48, '如客厅网关'), slot = textField('slot', 32, 'SIM1 或 1');
    const from = textField('from', 14, example.from, {type: 'tel', pattern: '(?:\\+86)?1[3-9][0-9]{9}'});
    const numbers = ui.summary.devices.flatMap(d => d.sims.filter(s => /^1[3-9]\d{9}$/.test(s.phone))
      .map(s => el('option', {value: s.phone}, `${d.name} · ${s.sim}`)));
    const choices = numbers.length ? el('datalist', {id: 'sim-numbers'}, numbers) : null;
    if (choices) from.setAttribute('list', 'sim-numbers');
    const url = textField('url', 2048, endpoint, {type: 'url'});
    const auth = select('auth', authModes, route.auth), success = select('success', successModes, route.success);
    const key = input('key', {type: 'password', autocomplete: 'new-password', maxlength: 512});
    const keyBox = field('网关密钥', key, '只在此处填写密钥。地址和模板会回显，请勿写入凭据。');
    const template = el('textarea', {name: 'template', rows: 6, maxlength: 4096, required: true, spellcheck: 'false'}, route.template);
    const active = toggle('routeEnabled', route.enabled);
    const sample = btn('填入示例', 'edit', () => {
      name.value ||= '示例网关'; from.value ||= example.from; slot.value ||= 'SIM1'; url.value ||= endpoint;
      sync();
    }, 'link');
    const to = input('to', {type: 'tel', value: example.to, maxlength: 21, autocomplete: 'off', required: true, pattern: '\\+?[0-9]{3,20}'});
    const text = el('textarea', {name: 'text', rows: 3, maxlength: 500, required: true}, example.text);
    const result = el('div', {class: 'sd-result', 'aria-live': 'polite'});
    const consent = confirmation(), error = errorBox(), stop = el('small', {}, '停用最后一条可用线路也会关闭 MCP 直接发送。');
    const saveButton = submit('保存线路');
    const preview = btn('模拟预览', 'search', () => run(preview, async () => {
      if (![from, slot, url, template, to, text].every(control => control.reportValidity())) return;
      const pending = muted('正在生成预览…');
      result.replaceChildren(pending);
      try {
        const data = await api('send/preview', 'POST', {route: draft(), to: to.value, text: text.value});
        if (!pending.isConnected) return;
        result.replaceChildren(code('POST 地址', data.url), code('请求头', pretty(data.headers)), code('请求体', pretty(data.body)));
        result.scrollIntoView({block: 'nearest'});
      } catch (e) { if (pending.isConnected) result.replaceChildren(note(message(e), true)); }
    }));
    const back = btn('返回线路', 'left', () => { dashboard(); window.scrollTo(0, 0); }, 'link');
    const form = el('form', {class: 'panel', autocomplete: 'off'});
    const fields = el('fieldset', {class: 'sd-fields'}, panelHead(original ? '编辑线路' : '添加线路', original ? null : sample),
      el('label', {class: 'switch-row'}, el('h3', {}, '启用此线路'), active), div('inset',
        field('线路名称', name), div('form-grid sd-pair', field('发件手机号', from), field('SIM 卡槽', slot)),
        choices, el('small', {}, choices ? '可选择已登记的手机号。请按网关要求单独核对发送卡槽，登记信息不会自动更新线路。' : '使用 11 位中国大陆手机号，可带 +86。卡槽需与网关一致。'),
        field('网关地址 · POST', url, '仅支持局域网 IPv4，优先使用 HTTPS。不要包含账号、查询参数或密钥。'),
        div('form-grid', field('鉴权方式', auth), field('成功条件', success)), keyBox,
        field('请求模板 · JSON', template, '必须包含 {{to}} 和 {{text}}，可选 {{from}}、{{slot}} 和 {{requestId}}。仅在字符串值中使用占位符，切勿填写密钥。'),
        stop, consent.box, error, div('settings-footer', el('small', {}, '保存不会发送测试短信'), saveButton)));
    form.append(fields);
    const simulator = panel(panelHead('请求预览', span('tag other', '不发送')), div('inset',
      note('仅在简信内生成请求，不连接网关，不发送短信。请使用虚构数据。'),
      field('收件号码', to, '3–20 位数字，可带前导 +'), field('短信正文', text, '最多 500 个字符'), preview, result));
    // A preview and a save share all public fields. Only a save may include the key.
    function draft() {
      return {id: route.id, name: name.value.trim(), from: from.value.trim(), slot: slot.value.trim(), url: url.value.trim(),
        auth: auth.value, success: success.value, template: template.value, enabled: active.checked};
    }
    const replace = item => original ? saved.routes.map(r => r === original ? item : r) : [...saved.routes, item];
    function sync() {
      const item = draft(), routes = replace(item);
      const retain = route.keySet && route.url === item.url && route.auth === item.auth;
      keyBox.hidden = key.disabled = item.auth === 'none';
      key.required = !key.disabled && !retain;
      key.placeholder = retain ? '留空保留原密钥' : route.keySet ? '地址或鉴权已变更，请重新输入密钥' : '输入网关密钥';
      stop.hidden = !saved.enabled || usable(routes);
      consent.update(saved.enabled && usable(routes), routes);
      error.textContent = '';
      result.replaceChildren();
    }
    form.oninput = ({target}) => {
      if (target === consent.check) { error.textContent = ''; return; }
      if (target === url || target === auth) key.value = '';
      sync();
    };
    simulator.oninput = () => result.replaceChildren();
    form.onsubmit = event => {
      event.preventDefault();
      run(saveButton, async () => {
        const item = draft();
        if (item.auth !== 'none' && key.value) item.key = key.value;
        const routes = replace(item);
        fields.disabled = back.disabled = preview.disabled = true;
        try {
          await save(saveButton, saved.enabled && usable(routes), routes, consent, '发送线路已保存');
          if (root.isConnected) window.scrollTo(0, 0);
        } catch (e) { if (form.isConnected) error.textContent = message(e); }
        finally { fields.disabled = back.disabled = preview.disabled = false; }
      });
    };
    sync();
    display(div('sd-edit-bar', back, el('small', {}, '返回将放弃未保存的修改')), div('sd-columns', form, simulator));
    window.scrollTo(0, 0);
  }
  return load();
}
