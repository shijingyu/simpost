const formats = {json: 'POST · JSON', form: 'POST · 表单', text: 'POST · 纯文本', get: 'GET · 查询参数', mqtt: 'MQTT · JSON'};
const mappingLabels = {sender: '发件人', content: '短信正文', sim: 'SIM 卡名', receivedAt: '接收时间', externalId: '消息标识', token: '密钥字段'};
const categories = {telecom: '运营商', parcel: '快递', otp: '验证码', bank: '银行', ad: '广告', risk: '风险', other: '其他'};
const outcomes = {ok: '已接收', duplicate: '已去重', error: '失败'};
const example = {sender: '10086', content: '话费余额为32.80元，剩余流量15.6GB。', sim: 'sim1'};

// Sample bodies and parsing previews never receive a real credential.
export function sample(format, mapping, sim = example.sim) {
  if (format === 'text') return example.content;
  const data = Object.create(null);
  const json = format === 'json' || format === 'mqtt';
  const values = format === 'mqtt' ? {token: 'DEVICE_KEY', ...example} : {...example, sim};
  for (const [name, value] of Object.entries(values)) {
    const path = (mapping[name] || name).split('.');
    if (!json && path.length > 1) return null;
    let target = data;
    const leaf = path.pop();
    for (const key of path) {
      if (!Object.hasOwn(target, key)) target[key] = Object.create(null);
      target = target[key];
      if (typeof target !== 'object') return null;
    }
    if (Object.hasOwn(target, leaf)) return null;
    target[leaf] = value;
  }
  return json ? JSON.stringify(data, null, 2) : new URLSearchParams(data).toString();
}

export function webhookGuide(ui, device, settings, {token, trySample, sampleOnly = false} = {}) {
  const {el, div, span, icon, btn, input, api, copyButton, demoMode} = ui;
  const {id} = device;
  const mock = demoMode || sampleOnly;
  const notice = text => div('warning', icon('risk'), span('', text));
  const select = (name, choices, label) => el('select', {name, 'aria-label': label},
    choices.map(([value, text]) => el('option', {value}, text)));
  const httpOnly = settings().httpOnly;
  const protocol = select('protocol', httpOnly ? [['http', 'HTTP']] : [['https', 'HTTPS'], ['http', 'HTTP']], '示例协议');
  protocol.disabled = !!httpOnly;
  const method = select('method', Object.entries(formats).filter(([key]) => key !== 'mqtt'), '示例格式');
  const slots = select('exampleSlot', (device.sims || []).map(s => [s.sim, s.sim]), '示例卡槽');
  const blocks = div('webhook-blocks'), keyState = div('webhook-key');
  const root = div('webhook-guide', div('form-grid', protocol, method),
    slots.length > 1 ? ui.field('示例卡槽', slots) : null, keyState, blocks);
  const code = (label, value) => {
    const copy = copyButton(value);
    copy.setAttribute('aria-label', `复制${label}`);
    return div('rc-code', div('split', span('label', label), copy), el('code', {}, value));
  };
  function draw() {
    const r = settings(), secure = protocol.value === 'https', format = method.value;
    const port = secure ? r.httpsPort : r.httpPort;
    const address = `${protocol.value}://${demoMode ? '192.168.1.20' : location.hostname}:${port || 'PORT'}/api/webhook/sms/${encodeURIComponent(id)}`;
    const mapping = device.mapping || {}, sim = slots.value || example.sim;
    const data = sample(format, mapping, sim);
    const contentType = {json: 'application/json', form: 'application/x-www-form-urlencoded', text: 'text/plain'};
    const parts = [];
    if (!(secure ? r.httpsEnabled : r.httpEnabled) || !(format === 'get' ? r.allowGet : r.allowPost)) {
      parts.push(notice('该协议或请求方式尚未开启，以下仅为示例。'));
    } else if (!secure) parts.push(notice('HTTP 会明文传输密钥和短信，仅限可信隔离内网。'));
    if (data === null || (format === 'text' && ((mapping.content && mapping.content !== 'content') ||
      mapping.sender?.includes('.') || mapping.sim?.includes('.')))) {
      parts.push(notice('此格式无法表示当前字段映射，请改用 JSON 或调整映射。'));
    } else {
      const query = format === 'get' ? data : format === 'text' ?
        new URLSearchParams([[mapping.sender || 'sender', example.sender], [mapping.sim || 'sim', sim]]).toString() : '';
      parts.push(code(format === 'get' ? 'GET 地址' : 'POST 地址', query ? `${address}?${query}` : address));
      if (token) parts.push(code('请求头', `X-Device-Key: ${token}${format === 'get' ? '' : `\nContent-Type: ${contentType[format]}`}`));
      if (format !== 'get') parts.push(code('请求体', data));
    }
    parts.push(div('split', el('small', {}, '将示例值换成转发器变量。请勿分享密钥截图或将密钥放进网址。'),
      trySample ? btn('试试解析', 'arrow', () => trySample(format, sim), 'link') : null));
    blocks.replaceChildren(...parts);
  }
  function defaults() {
    const r = settings();
    protocol.value = httpOnly || (!r.httpsEnabled && r.httpEnabled) ? 'http' : 'https';
    method.value = !r.allowPost && r.allowGet ? 'get' : 'json';
    draw();
  }
  function showKey() {
    keyState.replaceChildren(...(mock ? [el('small', {}, '演示密钥，仅用于查看示例，不能上报短信。')] : []),
      code('设备密钥 · DEVICE_KEY', token),
      el('small', {}, '转发器只有「Token / Device Key」输入框？只复制上方密钥，不要加 X-Device-Key: 或 Bearer 前缀。'));
    draw();
  }
  async function loadKey() {
    keyState.replaceChildren(el('small', {}, '正在读取设备密钥…'));
    try {
      const result = await api(`devices/${encodeURIComponent(id)}/webhook-key`, 'POST', {});
      if (!root.isConnected) return;
      token = result.token;
      if (token) return showKey();
      const original = input('originalKey', {type: 'password', autocomplete: 'new-password', maxlength: 256, placeholder: '粘贴原设备密钥', 'aria-label': '原设备密钥'});
      const error = el('p', {class: 'error', role: 'alert'});
      const restore = btn('校验并保存', 'check', () => ui.run(restore, async () => {
        const value = original.value.trim();
        if (!value) { error.textContent = '请填写原设备密钥'; return; }
        try {
          const result = await api(`devices/${encodeURIComponent(id)}/webhook-key`, 'POST', {token: value});
          if (!root.isConnected) return;
          original.value = '';
          token = result.token;
          showKey();
        } catch (e) { error.textContent = e instanceof TypeError ? '连接失败，请重试' : e.message; }
      }), 'btn');
      keyState.replaceChildren(notice('旧版只存校验摘要，或本机缺少可用密钥副本。补录原密钥不会影响收件；若已遗失，请在设备管理中重置并更新转发器。'),
        div('split', original, restore), error);
    } catch (e) {
      if (root.isConnected) keyState.replaceChildren(notice('无法读取设备密钥，请重试。'), btn('重试', 'refresh', loadKey));
    }
  }
  protocol.onchange = method.onchange = slots.onchange = draw;
  defaults();
  if (mock) token = `DEMO_ONLY_${id}`;
  if (token) showKey(); else loadKey();
  return {root, draw, defaults};
}

export function mountReceive(ui) {
  const {el, div, span, icon, btn, field, input, submit, panel, panelHead, muted, api, run, toast,
    copyButton, modal, closeDialog, navigate, time, summary, demoMode, refresh} = ui;
  const root = div('receive stack');
  document.getElementById('view').replaceChildren(root);
  const notice = (text, warning = false) => div(warning ? 'warning' : 'help', icon(warning ? 'risk' : 'shield'), span('', text));
  const errorText = error => error instanceof TypeError ? '无法连接简信，请检查网络后重试。' : error.message;
  const errorBox = () => el('p', {class: 'error', role: 'alert'});
  const select = (name, options, value, label) => el('select', {name, 'aria-label': label},
    Object.entries(options).map(([id, text]) => el('option', {value: id, selected: id === value}, text)));
  const line = (label, value) => div('rc-line', span('muted', label), span('', value || '—'));
  const pill = (text, ok, failed = false) => span(`pill${ok ? ' ok' : failed ? ' rc-failed' : ''}`, text);
  const code = (label, value) => {
    const copy = copyButton(value);
    copy.setAttribute('aria-label', `复制${label}`);
    return div('rc-code', div('split', span('label', label), copy), el('code', {}, value));
  };

  async function load() {
    root.replaceChildren(div('loading', '正在读取接收设置…'));
    try {
      const settings = await api('receive');
      if (root.isConnected) render(settings);
    } catch (error) {
      if (root.isConnected) root.replaceChildren(panel(div('empty', el('h3', {}, '暂时无法读取接收设置'),
        muted(errorText(error)), btn('重新加载', 'refresh', load))));
    }
  }

  function render(saved) {
    const devices = summary.devices.length ? summary.devices.map(d => ({...d})) : [{id: 'sample', name: '示例设备'}];
    const device = select('deviceId', Object.fromEntries(devices.map(d => [d.id, `${d.name} · ${d.id}`])), devices[0].id, '接入设备');
    const current = () => devices.find(d => d.id === device.value);
    let dirty = false, statusRequest = 0;
    const tabs = div('rc-tabs');
    const webLabel = saved.httpOnly ? 'HTTP' : 'HTTP(S)';
    const nav = [['web', 'server', webLabel, '与 Webhook'], ['mqtt', 'telecom', 'MQTT'],
      ['preview', 'filter', '解析测试', '与字段映射'], ['logs', 'calendar', '接收日志']];
    for (const [key, symbol, name, long] of nav) {
      const tab = btn(name, symbol, () => show(key), 'rc-tab');
      if (long) tab.append(span('rc-long', long));
      tab.dataset.page = key;
      tabs.append(tab);
    }
    const context = div('rc-device', icon('devices'), device);
    const add = summary.devices.length ? null : div('help rc-add', '还没有设备，可用 sample 试解析。',
      btn('添加设备', 'plus', () => navigate('devices'), 'link'));

    // One shared draft and revision for the two transport panels. Status refreshes must
    // never advance the draft revision or silently overwrite concurrent edits.
    const checkbox = (name, checked) => input(name, {type: 'checkbox', checked});
    const toggle = (label, description, control) => {
      control.setAttribute('role', 'switch');
      return el('label', {class: 'switch-row'}, div('', el('h3', {}, label), el('small', {}, description)), control);
    };
    const check = (label, control) => el('label', {class: 'rc-check'}, control, span('', label));
    const port = (name, value, min = 1024) => input(name, {type: 'number', min, max: 65535, required: true, value, inputmode: 'numeric'});
    const https = checkbox('httpsEnabled', saved.httpsEnabled), http = checkbox('httpEnabled', saved.httpEnabled);
    const shared = checkbox('shared', saved.httpsPort === saved.adminPort);
    const securePort = port('httpsPort', shared.checked ? '' : saved.httpsPort);
    const plainPort = port('httpPort', saved.httpPort, saved.httpOnly ? 1 : 1024);
    const httpsPort = () => shared.checked ? saved.adminPort : securePort.valueAsNumber;
    const post = checkbox('allowPost', saved.allowPost), get = checkbox('allowGet', saved.allowGet);
    const webFields = div('rc-web',
      saved.httpOnly ? null : toggle('HTTPS 接收', '推荐使用，转发设备需信任服务器证书。', https),
      saved.httpOnly ? null : div('inset', check(`与管理端共用端口 ${saved.adminPort}`, shared), field('独立 HTTPS 端口', securePort, '1024–65535，仅用于接收短信。')),
      toggle('HTTP 接收', saved.httpOnly ? '关闭接收不会关闭管理后台。' : '仅供不支持 HTTPS 的旧设备使用。', http),
      div('inset', field(saved.httpOnly ? 'HTTP 接收端口' : '独立 HTTP 端口', plainPort,
        saved.httpOnly ? `填写 ${saved.adminPort} 与后台共用，或指定独立端口（1024–65535），仅用于接收短信。` : '不能与管理端或正在使用的 HTTPS 端口相同。')),
      div('inset rc-methods', el('h3', {}, '允许的请求方式'), div('actions', check('POST', post), check('GET', get)),
        el('small', {}, 'GET 的短信内容可能留在网址记录中，优先使用 POST。')));
    const m = saved.mqtt;
    const mqtt = checkbox('mqttEnabled', m.enabled);
    const host = input('host', {value: m.host, required: true, placeholder: '192.168.1.20', autocomplete: 'off'});
    const mqttPort = port('mqttPort', m.port || 1883, 1);
    const username = input('username', {value: m.username, autocomplete: 'off', maxlength: 1024});
    const password = input('password', {type: 'password', autocomplete: 'new-password', maxlength: 1024});
    const clear = checkbox('clearPassword', false);
    const clearLabel = check('清除已保存的密码', clear);
    const prefix = input('topicPrefix', {value: m.topicPrefix, required: true, placeholder: 'simpost/sms', maxlength: 128, spellcheck: 'false'});
    const passwordWarning = errorBox(), testResult = div('rc-feedback');
    const test = btn('测试连接', 'telecom', () => run(test, testConnection));
    const status = div('rc-status');
    const mqttFields = div('rc-mqtt',
      toggle('启用 MQTT 订阅', '连接已有的 MQTT 5 服务器（Broker）。', mqtt),
      div('inset', div('form-grid rc-host', field('Broker 地址', host), field('端口', mqttPort)),
        el('small', {}, '仅支持局域网 IPv4 或本机地址，不填协议和端口。'),
        field('主题前缀', prefix, '简信会自动追加 /设备ID，不要填写通配符。'),
        div('form-grid', field('用户名', username), field('密码', password)), clearLabel, passwordWarning,
        notice(demoMode ? '演示测试不会连接 Broker 或发送凭据。' : '测试会向所填 Broker 明文发送账号和密码。请核对地址，只在隔离的可信网络中测试。', true),
        div('split', test, el('small', {}, '测试不会保存设置')), testResult));
    const confirm = checkbox('confirmPlain', false);
    const risk = div('warning', icon('risk'), check('', confirm));
    const save = submit('保存接收设置');
    const saveError = errorBox(), saveState = el('small', {role: 'status'});
    const settingsTitle = panelHead('');
    const settings = el('fieldset', {class: 'rc-settings'}, settingsTitle, webFields, mqttFields,
      div('inset rc-footer', risk, saveError, div('settings-footer', saveState, save)));
    const form = el('form', {class: 'panel', novalidate: true}, settings);
    const webGuide = div('inset'), mqttGuide = div('inset');
    let guide;
    const guides = div('stack', panel(panelHead('Webhook 接入示例'), webGuide),
      panel(panelHead('订阅状态', btn('刷新', 'refresh', e => updateStatus(e.currentTarget), 'link')), status),
      panel(panelHead('MQTT 发布示例'), mqttGuide));
    const setup = div('rc-columns', form, guides);

    function show(key) {
      for (const tab of tabs.children) tab.setAttribute('aria-pressed', tab.dataset.page === key);
      context.hidden = key === 'logs';
      setup.hidden = key !== 'web' && key !== 'mqtt';
      preview.hidden = key !== 'preview';
      logs.hidden = key !== 'logs';
      webFields.hidden = key !== 'web';
      mqttFields.hidden = key !== 'mqtt';
      settingsTitle.firstElementChild.textContent = key === 'web' ? `${webLabel} 接收` : 'MQTT 连接';
      guides.children[0].hidden = key !== 'web';
      guides.children[1].hidden = guides.children[2].hidden = key !== 'mqtt';
      if (key === 'web') {
        if (!guide) openGuide();
      } else {
        guide = null;
        webGuide.replaceChildren();
      }
    }

    function trySample(fmt, sim) {
      previewFormat.value = fmt;
      fillSample(sim);
      show('preview');
      payload.focus();
    }
    function openGuide() {
      guide = webhookGuide(ui, current(), () => ({httpOnly: saved.httpOnly, httpsEnabled: https.checked, httpEnabled: http.checked,
        httpsPort: httpsPort(), httpPort: plainPort.valueAsNumber, allowPost: post.checked, allowGet: get.checked}),
      {sampleOnly: !summary.devices.length, trySample});
      webGuide.replaceChildren(guide.root);
    }
    function drawExamples() {
      guide?.draw();
      const {id, mapping = {}} = current();
      const message = sample('mqtt', mapping);
      mqttGuide.replaceChildren(code('发布主题', `${prefix.value.trim() || 'simpost/sms'}/${id}`),
        message ? code('消息 · JSON', message) : notice('映射路径有冲突，请先调整字段映射。', true),
        notice('将 token 对应的 DEVICE_KEY 换成设备密钥，不是 Broker 密码。'),
        div('split', el('small', {}, 'QoS 1 · retain=false'), btn('试试解析', 'arrow', () => trySample('mqtt'), 'link')));
    }

    function needsPassword() {
      const original = saved.mqtt;
      return original.passwordSet && !clear.checked && !password.value &&
        (host.value.trim() !== original.host || mqttPort.valueAsNumber !== original.port || username.value !== original.username);
    }
    function syncControls() {
      if (!saved.httpOnly) securePort.closest('label').hidden = shared.checked;
      plainPort.closest('.inset').hidden = !http.checked;
      clearLabel.hidden = !saved.mqtt.passwordSet;
      password.disabled = clear.checked;
      password.placeholder = clear.checked ? '将清除密码' : saved.mqtt.passwordSet ? '留空保留密码' : '可选';
      passwordWarning.textContent = needsPassword() ? '已更改地址、端口或用户名，请重新输入密码或明确清除原密码。' : '';
      risk.hidden = !(http.checked || mqtt.checked);
      const channels = [http.checked && 'HTTP', mqtt.checked && 'MQTT'].filter(Boolean).join(' 和 ');
      risk.querySelector('span').textContent = `我确认在可信隔离网络中使用 ${channels}，并了解明文传输可能泄露短信、密钥与账号信息。`;
      saveState.textContent = dirty ? '有未保存的更改 · 两个通道一起保存' : `管理端口 ${saved.adminPort} 保持不变`;
      drawExamples();
    }
    form.addEventListener('input', ({target}) => {
      dirty = true;
      saveError.textContent = '';
      testResult.replaceChildren();
      if (target === clear && clear.checked) password.value = '';
      if (target !== confirm) confirm.checked = false;
      if ([http, https, get, post].includes(target)) guide?.defaults();
      syncControls();
    });
    function mqttData() {
      if (needsPassword()) throw new Error(passwordWarning.textContent);
      if (!mqttPort.validity.valid || !host.value.trim() || !prefix.value.trim()) throw new Error('请检查 MQTT 地址、端口和主题前缀。');
      const data = {enabled: mqtt.checked, host: host.value.trim(), port: mqttPort.valueAsNumber,
        username: username.value, topicPrefix: prefix.value.trim()};
      if (clear.checked || password.value) data.password = clear.checked ? '' : password.value;
      return data;
    }
    async function testConnection() {
      const pending = muted(demoMode ? '正在模拟连接…' : '正在测试连接…');
      testResult.replaceChildren(pending);
      try {
        await api('receive/test', 'POST', {mqtt: {...mqttData(), enabled: true}});
        if (pending.isConnected) testResult.replaceChildren(notice(demoMode ? '模拟测试通过，未连接真实服务器。' : '连接测试通过，配置尚未保存。'));
      } catch (error) {
        if (pending.isConnected) testResult.replaceChildren(notice(errorText(error), true));
      }
    }
    form.onsubmit = event => {
      event.preventDefault();
      run(save, async () => {
        saveError.textContent = '';
        try {
          const validHttp = plainPort.validity.valid && (plainPort.valueAsNumber >= 1024 || plainPort.valueAsNumber === saved.adminPort);
          if ((!shared.checked && !securePort.validity.valid) || (http.checked && !validHttp)) {
            show('web'); throw new Error('独立端口须为 1024–65535 的整数。');
          }
          if (!saved.httpOnly && http.checked && (plainPort.valueAsNumber === saved.adminPort || (https.checked && plainPort.valueAsNumber === httpsPort()))) {
            show('web'); throw new Error('HTTP 端口不能与管理端或 HTTPS 端口相同。');
          }
          if ((https.checked || http.checked) && !(get.checked || post.checked)) {
            show('web'); throw new Error('请至少允许一种请求方式。');
          }
          if (!risk.hidden && !confirm.checked) throw new Error('请先确认明文传输风险。');
          let broker;
          try { broker = mqttData(); } catch (error) { show('mqtt'); throw error; }
          const data = {revision: saved.revision, httpsEnabled: https.checked, httpsPort: httpsPort(),
            httpEnabled: http.checked, httpPort: validHttp ? plainPort.valueAsNumber : saved.httpPort,
            allowPost: post.checked, allowGet: get.checked, mqtt: broker, confirmPlain: confirm.checked};
          settings.disabled = true;
          save.textContent = '保存中…';
          const next = await api('receive', 'PUT', data);
          if (!root.isConnected) return;
          saved = next;
          statusRequest++;
          dirty = confirm.checked = clear.checked = false;
          shared.checked = saved.httpsPort === saved.adminPort;
          plainPort.value = saved.httpPort;
          host.value = saved.mqtt.host;
          prefix.value = saved.mqtt.topicPrefix;
          password.value = '';
          testResult.replaceChildren();
          syncControls();
          drawStatus();
          toast(demoMode ? '接收设置已保存至演示内存' : '接收设置已保存');
          refresh();
        } catch (error) {
          if (root.isConnected) saveError.textContent = errorText(error);
        } finally {
          settings.disabled = false;
          save.textContent = '保存接收设置';
        }
      });
    };

    // Mappings are saved separately. Keep per-device drafts when switching devices.
    const drafts = new Map(), payloads = new Map();
    const mappingInputs = Object.fromEntries(Object.keys(mappingLabels).map(key => [key,
      input(key, {placeholder: key, autocomplete: 'off', spellcheck: 'false', maxlength: 256})]));
    const mappingGrid = div('form-grid', Object.entries(mappingInputs).map(([key, node]) => field(mappingLabels[key], node)));
    const mappingError = errorBox();
    const readMapping = () => Object.fromEntries(Object.entries(mappingInputs).map(([key, control]) => [key, control.value.trim()]).filter(([, value]) => value));
    const previewFormat = select('format', formats, 'json', '数据格式');
    const payload = el('textarea', {name: 'payload', rows: 7, spellcheck: 'false', placeholder: '粘贴去除密钥的请求数据'});
    const result = el('div', {class: 'rc-result', 'aria-live': 'polite'});
    const previewButton = btn('模拟解析', 'search', () => run(previewButton, parse), 'btn primary');
    const saveMapping = btn('保存字段映射', 'check', () => run(saveMapping, storeMapping), 'btn primary');
    saveMapping.disabled = !summary.devices.length;
    const preview = div('rc-columns',
      panel(panelHead('解析测试', btn('填入示例', 'edit', () => fillSample(), 'link')), div('inset', field('数据格式', previewFormat),
        field('请求数据', payload, 'GET 只填问号后的参数。无需真实密钥，解析不会写入收件箱。'),
        previewButton, result)),
      panel(panelHead('字段映射', btn('恢复默认', null, () => setMapping({}), 'link')), div('inset',
        muted('填写设备上报的字段名或路径，如 data.text、items.0.from。留空自动识别，修改后可先模拟解析。'),
        mappingGrid, el('small', {}, '密钥字段只填路径，切勿填写密钥本身。'), mappingError,
        div('settings-footer', el('small', {}, summary.devices.length ? '仅应用于所选设备' : '添加设备后可保存'), saveMapping))));
    function fillSample(sim) {
      const fmt = previewFormat.value;
      payloads.delete(`${device.value}:${fmt}`);
      payload.value = sample(fmt, readMapping(), sim) ?? sample(fmt, {}, sim);
      result.replaceChildren();
    }
    function loadPayload() {
      const key = `${device.value}:${previewFormat.value}`;
      if (!payloads.has(key)) return fillSample();
      payload.value = payloads.get(key);
      result.replaceChildren();
    }
    function setMapping(value = {}) {
      for (const [key, control] of Object.entries(mappingInputs)) control.value = value[key] || '';
      mappingGrid.oninput();
    }
    mappingGrid.oninput = () => {
      drafts.set(device.value, readMapping());
      mappingError.textContent = '';
      result.replaceChildren();
    };
    device.onchange = () => {
      if (guide) openGuide();
      setMapping(drafts.get(device.value) || current().mapping);
      loadPayload();
      drawExamples();
    };
    previewFormat.onchange = loadPayload;
    payload.oninput = () => {
      payloads.set(`${device.value}:${previewFormat.value}`, payload.value);
      result.replaceChildren();
    };
    async function storeMapping() {
      const d = current(), mapping = readMapping();
      mappingError.textContent = '';
      try {
        await api('receive/mapping', 'PUT', {deviceId: d.id, mapping});
        if (!root.isConnected) return;
        d.mapping = mapping;
        drawExamples();
        toast(`${d.name} 的字段映射已保存${demoMode ? '至演示内存' : ''}`);
        refresh();
      } catch (error) {
        if (root.isConnected && d === current()) mappingError.textContent = errorText(error);
      }
    }
    async function parse() {
      const pending = muted('正在解析…');
      result.replaceChildren(pending);
      try {
        const {message, category, fields} = await api('receive/preview', 'POST', {
          deviceId: device.value, format: previewFormat.value, payload: payload.value, mapping: readMapping(),
        });
        if (!pending.isConnected) return;
        result.replaceChildren(div('split', el('h3', {}, '解析成功'), span(`tag ${category}`, categories[category] || category)),
          line('发件人', message.sender), line('SIM 卡', message.sim), line('接收时间', time(message.receivedAt, true)),
          line('消息标识', message.externalId), div('message-text', message.content),
          div('quick-fields', fields.map(f => span('chip', `${f.label} · ${f.value}`))));
      } catch (error) {
        if (pending.isConnected) result.replaceChildren(notice(errorText(error), true));
      }
    }

    const logList = div('rc-list');
    const logFilter = select('result', {'': '全部结果', ...outcomes}, '', '筛选接收结果');
    const logs = panel(panelHead('接收日志', div('actions', logFilter, btn('刷新', 'refresh', e => updateStatus(e.currentTarget), 'link'))), logList);
    logFilter.onchange = drawStatus;
    const outcome = log => pill(outcomes[log.result], log.result === 'ok', log.result === 'error');
    const date = ms => `${time(ms, true)}:${String(new Date(ms).getSeconds()).padStart(2, '0')}`;
    const name = log => devices.find(d => d.id === log.deviceId)?.name || log.deviceId || '未知设备';
    function detail(log) {
      const show = btn('查看已入库短信', 'mail', () => run(show, async () => {
        const message = await api(`messages/${log.messageId}`);
        if (show.isConnected && root.isConnected) ui.openMessage(message);
      }));
      modal('接收详情', [div('split', el('h3', {}, name(log)), outcome(log)), line('接收时间', date(log.at)),
        line('设备 ID', log.deviceId), line('通道', `${log.channel} · ${log.method}`), line('格式', log.format),
        log.authSources ? line('密钥来源', log.authSources.join('、') || '未识别到密钥') : null,
        line('字段名', log.fields.join('、')), line('消息编号', log.messageId), div('message-text', log.detail || outcomes[log.result])],
      [log.messageId ? show : null, btn('完成', 'check', closeDialog, 'btn primary')]);
    }
    function drawStatus() {
      const {enabled, connected, error} = saved.status;
      status.replaceChildren(div('split', span('muted', demoMode ? '演示状态' : '当前连接'),
        pill(!enabled ? '未启用' : connected ? '已连接' : '未连接', connected, enabled && !connected)),
        ...(error ? [notice(error, true)] : []));
      const rows = saved.logs.filter(log => !logFilter.value || logFilter.value === log.result);
      if (!rows.length) {
        logList.replaceChildren(div('empty', div('empty-art', icon('calendar', 36)), el('h3', {}, '暂无接收记录'),
          muted(saved.logs.length ? '请换一个筛选条件。' : '设备上报短信后，点击刷新查看接收结果。')));
        return;
      }
      logList.replaceChildren(...rows.map(log => el('button', {class: 'rc-log', type: 'button', onclick: () => detail(log)},
        span('rc-log-name truncate', name(log)), span('rc-log-channel', `${log.channel} · ${log.method} · ${log.format}`),
        el('time', {}, date(log.at)), outcome(log), icon('right', 16))));
    }
    function updateStatus(button) {
      run(button, async () => {
        const id = ++statusRequest;
        try {
          const next = await api('receive');
          if (!root.isConnected || id !== statusRequest) return;
          saved.status = next.status;
          saved.logs = next.logs;
          drawStatus();
          toast(next.revision === saved.revision ? '接收状态与日志已刷新' : '设置已在其他页面修改，请重新进入接收设置');
        } catch (error) {
          if (root.isConnected && id === statusRequest) ui.report(error);
        }
      });
    }

    root.replaceChildren(...(demoMode ? [notice('演示模式 · 设置和映射只保存在演示内存中，不监听端口、不连接真实设备或 Broker。请勿填写真实凭据。', true)] : []),
      div('rc-bar', tabs, context), ...(add ? [add] : []), setup, preview, logs);
    setMapping(current().mapping);
    fillSample();
    syncControls();
    drawStatus();
    show('web');
  }
  return load();
}
