// One invitation per server. Only the issuing tab gets the short code and prompt.
export function mountMcp(root, ui) {
  const {el, div, span, icon, btn, field, input, submit, panelHead, muted, api, run, toast,
    copyButton, modal, closeDialog, cancel, time, pill, summary} = ui;
  const scopeText = scope => scope === 'full' ? '查询和发送 · 9 个工具' : '只读查询 · 8 个工具';
  const password = () => input('password', {type: 'password', autocomplete: 'current-password', required: true, maxlength: 256});
  const warning = text => div('warning', icon('risk'), span('', text));
  const queryMode = summary.mcpOriginal ? '短信原文' : '脱敏模式';
  const privacy = summary.mcpOriginal ? [warning('AI 查询可能将完整短信（含验证码）传给模型和会话记录。')] : [];
  const consent = (check, text) => el('label', {class: 'mc-consent'}, check, span('', text));
  const add = btn('添加客户端', 'plus', openPair, 'btn primary');
  const refresh = btn('刷新', 'refresh', () => run(refresh, load), 'link');
  const retry = btn('重新加载', 'refresh', () => run(retry, load), 'link');
  const service = div('mc-service'), invitation = div('mc-invite'), clients = div('mc-clients');
  const error = el('p', {role: 'alert', class: 'error'}), count = el('h3', {}, '已授权客户端');
  const list = div('mc-list', div('split', count, refresh), clients);
  const status = span('mc-status', '正在读取…');
  const body = div('inset', error, service, invitation, list);
  root.classList.add('mc-panel');
  root.append(panelHead('MCP 客户端接入', status, add), body);
  add.hidden = list.hidden = invitation.hidden = true;

  let state, issued, deadline, timer, tick, version = 0, busy = false;
  function openPair() {
    const name = input('name', {placeholder: '如 WorkBuddy · 办公电脑', required: true, maxlength: 40, autocomplete: 'off'});
    const scope = el('select', {name: 'scope'}, ['read', 'full'].map(value => el('option', {value}, scopeText(value))));
    const pass = password(), submitPair = submit('生成配对码');
    const full = warning('完整权限允许调用 sms_send。启用直发和线路后无需逐条确认，可能产生资费。');
    full.hidden = true;
    scope.onchange = () => { full.hidden = scope.value !== 'full'; };
    const plain = input('confirmPlain', {type: 'checkbox', required: true});
    modal('添加 MCP 客户端', [field('客户端名称', name), field('访问权限', scope), full,
      summary.mcpOriginal ? warning('当前为原文模式。只读权限也能查询验证码等敏感内容，请仅授权可信客户端。') : null,
      state.httpOnly ? consent(plain, '我确认仅在可信隔离内网使用，接受 HTTP 明文传输密码、配对码、令牌和短信的风险。') : null,
      field('管理员密码', pass, '验证后生成 5 分钟有效的一次性配对码。客户端连接后仍需在此核对并确认。')],
    [cancel(), submitPair], () => {
      if (!name.value.trim()) throw new Error('请输入客户端名称。');
      const data = {name: name.value.trim(), scope: scope.value, password: pass.value, confirmPlain: plain.checked};
      pass.value = '';
      return change('pair', data, submitPair);
    });
  }

  function remove(client) {
    const {legacy, id, name, scope} = client;
    const pass = password(), action = submit(legacy ? '确认轮换' : '确认撤销', 'danger');
    modal(legacy ? '轮换共享凭据？' : '撤销客户端授权？', [
      div('mc-who', el('h3', {}, name), muted(scopeText(scope))),
      warning(legacy ? '所有使用此共享凭据的客户端都将断开，需更新配置或重新配对。独立配对的客户端不受影响。' :
        '此客户端的令牌将立即失效。再次使用需重新配对。已提交的发送请求无法撤回。'),
      legacy ? field('管理员密码', pass) : null], [cancel(), action], () => {
      const data = legacy ? {id, password: pass.value} : {id};
      pass.value = '';
      return change(legacy ? 'rotate' : 'revoke', data, action);
    });
  }

  function clientRow(client) {
    const {name, scope, legacy, createdAt, lastSeen, ip} = client;
    const action = btn(legacy ? '轮换凭据' : '撤销授权', null, () => remove(client), legacy ? 'link' : 'link red');
    action.setAttribute('aria-label', `${action.textContent}：${name}`);
    return div('mc-client', div('identity', span('tile other', icon(legacy ? 'lock' : 'devices', 20)),
      div('', el('h3', {}, name), el('small', {}, scopeText(scope)))),
    div('mc-contact', span('', lastSeen ? `最近访问 ${time(lastSeen, true)}` : '尚未访问'),
      el('small', {}, [ip, !legacy && createdAt ? `授权于 ${time(createdAt, true)}` : ''].filter(Boolean).join(' · '))), action);
  }

  function renderClients(items) {
    const paired = items.filter(c => !c.legacy), shared = items.filter(c => c.legacy);
    count.textContent = `已授权客户端 · ${paired.length}`;
    const expanded = clients.querySelector('details')?.open;
    clients.replaceChildren(...(paired.length ? paired.map(clientRow) : [muted('暂无独立配对的客户端。添加后可在这里查看最近访问时间、来源 IP 并单独撤销。')]));
    if (shared.length) clients.append(el('details', {open: expanded, class: 'mc-shared'},
      el('summary', {}, `兼容共享凭据 · ${shared.length}`),
      muted('旧连接和安装自检可共用以下凭据，记录只反映最近一次访问，无法区分设备。轮换会使所有使用该凭据的旧连接失效。'),
      shared.map(clientRow)));
  }

  function renderPair(pair) {
    clearInterval(tick);
    invitation.replaceChildren();
    invitation.hidden = !pair;
    if (!pair) return;
    const {id, name, scope, ip, verify, status} = pair;
    const pending = status === 'pending';
    const stop = btn(pending ? '拒绝' : '取消配对', null, () => run(stop, () => change('cancel', {id})), 'link red');
    const clock = span('mc-clock');
    const stage = {waiting: '等待连接', pending: '待确认', approved: '已批准'}[status];
    invitation.append(div('split mc-line', el('h3', {}, `${stage} · ${name}`), clock),
      div('split mc-line', span('', scopeText(scope)), stop));
    if (status === 'waiting') {
      if (issued?.id === id) {
        const copy = copyButton(issued.prompt, '复制 AI 接入提示词');
        copy.className = 'btn primary';
        invitation.append(div('mc-line actions', div('mc-code', span('', '配对码'), el('b', {}, issued.code)), copy),
          muted('将提示词粘贴到要接入的 AI 客户端，再回到这里确认。提示词含一次性配对码，请勿公开。'),
          el('details', {}, el('summary', {}, '查看提示词或手动复制'),
            el('textarea', {readonly: true, spellcheck: 'false', rows: 6, 'aria-label': 'AI 接入提示词'}, issued.prompt)));
      } else invitation.append(muted('等待客户端连接。配对码仅在生成时显示，若已丢失，请取消后重新生成。'));
    } else if (pending) {
      const check = input('verify', {type: 'checkbox'});
      const approve = btn('确认授权', 'check', () => {
        if (check.checked) run(approve, () => change('approve', {id, verify}));
      }, 'btn primary');
      approve.disabled = true;
      check.onchange = () => { approve.disabled = !check.checked; };
      invitation.append(div('mc-line actions', div('mc-code', span('', '核对码'), el('b', {}, verify)), span('', `来源 IP：${ip}`)),
        muted('授权前请查看客户端显示的核对码。若信息不一致或不是本人操作，请拒绝。'),
        consent(check, '已核对来源 IP 和客户端显示的 6 位核对码'), approve);
    } else invitation.append(muted('已确认授权，正在等待客户端领取凭据。请保持客户端运行。'));
    function countdown() {
      const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      clock.textContent = `剩余 ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
      if (!seconds) {
        clearInterval(tick);
        issued = null;
        invitation.replaceChildren(muted('配对已过期，请重新生成。'));
        load();
      }
    }
    tick = setInterval(countdown, 1000);
    countdown();
  }

  function render(data) {
    const previous = state;
    state = data;
    status.replaceChildren(data.enabled ? pill('运行中', true) : retry);
    add.hidden = !data.enabled || !!data.pair;
    list.hidden = !data.enabled;
    if (!data.enabled) {
      issued = null;
      renderPair(null);
      clients.replaceChildren();
      service.replaceChildren(div('mc-meta', `短信查询：${queryMode}`), ...privacy,
        muted('独立 HTTP MCP 未启用。请先在服务器上启用并重启简信，再重新加载。'));
      return;
    }
    if (previous?.url !== data.url || previous?.sendEnabled !== data.sendEnabled || !previous?.enabled) {
      service.replaceChildren(div('mc-line actions', el('code', {}, data.url), copyButton(data.url, '复制地址')),
        div('mc-meta', 'Streamable HTTP', span('', queryMode),
          span('', data.sendEnabled ? '短信直发已开启' : '短信直发已关闭')),
        muted('添加客户端后，复制一次性配对提示词给 WorkBuddy 等 AI，再回到这里确认授权。'),
        ...privacy,
        ...(data.httpOnly ? [warning('当前使用 HTTP，配对码、令牌和短信均以明文传输。仅限可信隔离内网。')] : []));
    }
    if (data.pair) deadline = Date.now() + data.pair.expiresAt - data.now;
    else if (previous?.pair) {
      if (data.clients.some(c => c.id === previous.pair.id)) toast('配对完成，客户端已加入授权列表');
      else toast('配对已取消或失效，需要接入时请重新生成配对码');
    }
    if (data.pair?.status !== 'waiting' || data.pair.id !== issued?.id) issued = null;
    if (JSON.stringify(previous?.pair) !== JSON.stringify(data.pair)) renderPair(data.pair);
    if (JSON.stringify(previous?.clients) !== JSON.stringify(data.clients)) renderClients(data.clients);
  }

  async function change(action, data, dialogAction) {
    if (busy) return;
    busy = true;
    const current = ++version;
    clearTimeout(timer);
    try {
      const result = await api(`mcp/${action}`, 'POST', data);
      if (!root.isConnected || current !== version) return;
      if (dialogAction?.isConnected) closeDialog();
      if (action === 'pair') issued = {id: result.pair.id, code: result.code, prompt: result.prompt};
      else if (action !== 'cancel') toast(({approve: '已确认授权，请等待客户端领取凭据',
        revoke: '已撤销该客户端的授权', rotate: '共享凭据已轮换，请更新相关连接'})[action]);
    } catch (e) {
      if (current === version && root.isConnected && (!dialogAction || dialogAction.isConnected)) throw e;
    } finally {
      busy = false;
      if (root.isConnected) await load();
    }
  }

  async function load() {
    if (busy || !root.isConnected) return;
    clearTimeout(timer);
    const current = ++version;
    try {
      const data = await api('mcp');
      if (current !== version || !root.isConnected) return;
      error.textContent = '';
      render(data);
    } catch (e) {
      if (current !== version || !root.isConnected) return;
      error.textContent = e instanceof TypeError ? '暂时无法刷新客户端，请检查网络连接。' : e.message;
      if (!state) { status.replaceChildren(retry); service.replaceChildren(); }
    } finally {
      if (current === version && root.isConnected && !document.hidden) {
        timer = setTimeout(load, state?.pair ? 2000 : 30000);
      }
    }
  }
  function visibility() {
    if (document.hidden) clearTimeout(timer);
    else load();
  }
  // A browser may keep the document alive in the back/forward cache.
  function clearInvitation() {
    version++;
    clearTimeout(timer);
    clearInterval(tick);
    issued = state = null;
    add.hidden = list.hidden = invitation.hidden = true;
    invitation.replaceChildren();
    service.replaceChildren();
    clients.replaceChildren();
    closeDialog();
  }
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', clearInvitation);
  load();
  return () => {
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', clearInvitation);
    clearInvitation();
  };
}
