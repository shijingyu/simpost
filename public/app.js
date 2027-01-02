import { builtins } from './fields.js';
import { mountReceive, webhookGuide } from './receive.js';
import { mountSend } from './send.js';
import { mountPush } from './push.js';
import { mountMcp } from './mcp.js';

// Everything displayed from the server is a text node or a form value, never HTML.
const $ = id => document.getElementById(id);
const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter(x => x != null));
  return node;
};
const div = (classes, ...children) => el('div', {class: classes}, ...children);
const span = (classes, ...children) => el('span', {class: classes}, ...children);
const muted = text => el('p', {class: 'muted'}, text);
const symbols = {
  send: 'M22 2 2 10l8 4 4 8 8-20ZM10 14 22 2',
  receive: 'M12 2v12m-5-5 5 5 5-5M6 5H4L2 15v5a1 1 0 0 0 1 1h18a1 1 0 0 0 1-1v-5L20 5h-2M2 15h5l2 3h6l2-3h5',
  code: 'M7 7 2 12l5 5M17 7l5 5-5 5M14 4l-4 16',
  wecom: 'M6 15H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v1M9 10h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-1v2l-4-2H9a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2ZM11 15h.1m3.4 0h.1m3.4 0h.1',
  pushplus: 'M5 3h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-9l-6 4v-4a2 2 0 0 1-1-2V5a2 2 0 0 1 2-2ZM8 10.5h8M12 6.5v8',
  external: 'M14 3h7v7M21 3 10 14M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5',
  inbox: 'M3 13h5l2 3h4l2-3h5M3 13l3-8a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1l3 8v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  overview: 'M3 4h7v9H3zM14 4h7v5h-7zM14 13h7v7h-7zM3 17h7v3H3z',
  devices: 'M10 18H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v2M6 21h4m5-11h5q1 0 1 1v9q0 1-1 1h-5q-1 0-1-1v-9q0-1 1-1zm2 8h1',
  bell: 'M18.5 10a6.5 6.5 0 0 0-13 0c0 4-1 5-2 6q-1 1 1 1h15q2 0 1-1c-1-1-2-2-2-6ZM10 20q2 3 4 0M12 3V2',
  mcp: 'M12 7V3H9M6 7h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3ZM8.5 12v3m7-3v3M1 13h2m18 0h2',
  server: 'M3 4h18v6H3zM3 14h18v6H3zM6 7h.5M6 17h.5M10 7h3M10 17h3',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM4 21a8 7 0 0 1 16 0',
  logout: 'M11 4H5q-2 0-2 2v12q0 2 2 2h6m-1-8h11m-5-5 5 5-5 5',
  lock: 'M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2zm1 0V7a5 5 0 0 1 10 0v3m-5 5v2',
  shield: 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM8.5 11.5l2.5 2.6 4.6-4.7',
  eye: 'M2 12Q6 5 12 5t10 7q-4 7-10 7T2 12zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  hidden: 'M3 3l18 18M9 5.5Q17 3 22 12l-2 3M5 8q-2 2-3 4 5 9 14 6m-7-8a3 3 0 0 0 4 4',
  arrow: 'M4 12h16m-6-6 6 6-6 6', right: 'm9 6 6 6-6 6', left: 'm15 6-6 6 6 6',
  down: 'm6 9 6 6 6-6', close: 'M6 6l12 12M18 6 6 18', plus: 'M12 4v16M4 12h16',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v4q0 2 2 2h12q2 0 2-2v-4',
  read: 'M2 13l4 4L16 7m-6 8 2 2L22 7', check: 'm4 12 5 5L20 6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0zm-2 5 6 6',
  filter: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0zm6 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  star: 'm12 2 3.1 6.1 6.9 1-5 4.8 1.2 6.9L12 17.6l-6.2 3.2L7 14 2 9.1l6.9-1z',
  mail: 'M5 5h14q2 0 2 2v10q0 2-2 2H5q-2 0-2-2V7q0-2 2-2zm-2 2 9 6 9-6',
  sim: 'M6 3h8l5 5v11q0 2-2 2H7q-2 0-2-2V5q0-2 1-2zM9 12h6v5H9zM12 12v5',
  calendar: 'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2zM8 3v4m8-4v4M3 10h18M8 15h2',
  parcel: 'm3 7 9-5 9 5v10l-9 5-9-5zm0 0 9 5 9-5m-9 5v10M8 5l9 5v4',
  telecom: 'M4 19v-3m5 3v-7m5 7V8m5 11V4',
  otp: 'M11 8a5 5 0 1 1-10 0 5 5 0 0 1 10 0zm-1 3 10 10m-5-5 3-3m0 6 3-3',
  bank: 'M3 9h18L12 3zM3 21h18M6 12v6m6-6v6m6-6v6',
  ad: 'M3 9h5l11-5v14L8 14H3zm3 5 2 6h3l-2-6m-1 0V9',
  risk: 'M10 4q2-3 4 0l8 14q1 3-2 3H4q-3 0-2-3zM12 9v4m0 4v.1',
  other: 'M5 4h14q2 0 2 2v10q0 2-2 2H9l-6 4V6q0-2 2-2zm2 7h.1m4.8 0h.1m4.9 0h.1',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 14h12l1-14m-9 4v6m4-6v6',
  copy: 'M10 9h9q2 0 2 2v8q0 2-2 2h-9q-2 0-2-2v-8q0-2 2-2zM5 15H4q-1 0-1-1V5q0-2 2-2h9q1 0 1 1v2',
  refresh: 'M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5m-4 5a8 8 0 0 0 14 4l3-3m0 5v-5h-5',
  edit: 'M4 16 17 3l4 4-13 13-5 1zm10-10 4 4M14 21h7',
  power: 'M12 2v10M7 5a9 9 0 1 0 10 0',
  db: 'M21 6a9 3.5 0 1 1-18 0 9 3.5 0 1 1 18 0zM3 6v12a9 3.5 0 0 0 18 0V6M3 12a9 3.5 0 0 0 18 0',
};
function icon(name, size = 18, filled = false) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const path = document.createElementNS(ns, 'path');
  for (const [key, value] of Object.entries({width: size, height: size, viewBox: '0 0 24 24',
    fill: filled ? 'currentColor' : 'none', stroke: 'currentColor', 'stroke-width': 1.8,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'})) svg.setAttribute(key, value);
  path.setAttribute('d', symbols[name]);
  svg.append(path);
  return svg;
}
document.querySelectorAll('[data-icon]').forEach(node => node.append(icon(node.dataset.icon)));
const btn = (text, name, onclick, classes = 'btn') =>
  el('button', {type: 'button', class: classes, onclick}, name ? icon(name) : null, text);
const iconBtn = (name, title, onclick, active = false) => el('button', {
  type: 'button', class: `icon-btn${active ? ' active' : ''}`, title, 'aria-label': title, onclick,
}, icon(name, 18, active));
const field = (text, node, hint) => el('label', {class: 'field'}, span('label', text), node,
  hint ? el('small', {}, hint) : null);
const input = (name, attrs = {}) => el('input', {name, ...attrs});
const submit = (text, extra = '') => el('button', {class: `btn primary ${extra}`, type: 'submit'}, text);
const panel = (...children) => el('section', {class: 'panel'}, ...children);
const panelHead = (title, ...actions) => div('panel-head', el('h2', {}, title), ...actions);

const categories = new Map(Object.entries({telecom: '运营商', parcel: '快递', otp: '验证码', bank: '银行', ad: '广告', risk: '风险', other: '其他'}));
const pages = [ ['inbox', '收件箱'], ['overview', '用量与快递'], ['devices', '设备管理'], ['receive', '接收设置'], ['send', '发送短信'], ['bell', '信息推送'], ['mcp', 'AI与MCP'], ['server', '系统与备份'] ];
const pageSize = 30;
let summary, source, toastTimer, searchTimer, fallbackTimer, unmountMcp, pushPage;
let session = 0, request = 0, page = 'inbox', filters = {}, offset = 0;
const count = n => n.toLocaleString('zh-CN');
const deviceName = id => summary.devices.find(d => d.id === id)?.name || id;
const localPhone = ({deviceId, sim}) => summary.devices.find(d => d.id === deviceId)?.sims.find(s => s.sim === sim)?.phone;
function simLabel(card) {
  const phone = localPhone(card);
  return phone ? `${card.sim} · 尾号 ${phone.slice(-4)}` : card.sim;
}
const dateString = ms => new Date(ms).toLocaleDateString('sv-SE', {timeZone: summary.timezone});
function time(ms, full = false) {
  if (ms == null) return '暂无记录';
  const day = dateString(ms);
  const clock = new Date(ms).toLocaleTimeString('zh-CN', {timeZone: summary.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
  if (full) return `${day} ${clock}`;
  const today = dateString(Date.now());
  return day === today ? clock : day.slice(0, 4) === today.slice(0, 4) ? day.slice(5) : day;
}
const money = n => `${n.toFixed(2)} 元`;
const dataSize = mb => mb >= 1024 ? `${+(mb / 1024).toFixed(2)} GB` : `${+mb.toFixed(2)} MB`;

function toast(text) {
  clearTimeout(toastTimer);
  $('notice').textContent = text;
  toastTimer = setTimeout(() => $('notice').replaceChildren(), 3200);
}
function report(error) {
  if (error.name === 'AbortError') return;
  const message = error instanceof TypeError ? '连接失败，请检查网络后重试' : error.message;
  const feedback = $('dialog').open ? $('dialog-error') : !$('login').hidden ? $('login-error') : null;
  if (feedback) {
    feedback.textContent = message;
    if (dialog.open) feedback.scrollIntoView({block: 'center'});
  }
  else toast(message);
}
const demoMode = new URLSearchParams(location.search).get('demo') === '1';
// Never render a password field on the successful POST redirect, even while summary loads.
const signIn = $('signin-template').content.querySelector('form');
signIn.querySelectorAll('[data-icon]').forEach(node => node.append(icon(node.dataset.icon)));
if (location.protocol === 'http:') {
  document.querySelector('.login-panel .privacy').replaceChildren(icon('risk'), 'HTTP 明文连接，仅限可信内网');
}
signIn.elements.demo.value = demoMode ? '1' : '0';
const loginResult = new URLSearchParams(location.search).get('signin');
if (loginResult) history.replaceState(null, '', demoMode ? '/?demo=1' : '/');
const apiRoot = demoMode ? '/api/demo/' : '/api/';
async function api(path, method = 'GET', data) {
  const generation = session;
  const root = ['login', 'logout'].includes(path) ? '/api/' : apiRoot;
  const response = await fetch(root + path, {
    method, cache: 'no-store', credentials: 'same-origin',
    headers: method === 'GET' ? {} : {'Content-Type': 'application/json'},
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const value = await response.json().catch(() => null);
  if (generation !== session) throw new DOMException('Session changed', 'AbortError');
  if (response.status === 401 && path !== 'login') {
    showLogin(summary ? '登录已过期，请重新登录' : loginResult === 'busy' ? '尝试过于频繁，请稍后再试' :
      loginResult === 'invalid' ? '账号或密码不正确，请重试' : '');
    throw new DOMException('Signed out', 'AbortError');
  }
  if (!response.ok) throw new Error(value?.error || `请求失败（${response.status}）`);
  if (path === 'summary' && demoMode && value.demo !== true) throw new Error('演示数据未就绪');
  return value;
}
async function run(button, work) {
  if (button.disabled) return;
  button.disabled = true;
  try { await work(); } catch (error) { report(error); } finally { button.disabled = false; }
}

const dialog = $('dialog');
function closeDialog() {
  dialog.close();
  dialog.replaceChildren();
}
dialog.addEventListener('cancel', closeDialog);
dialog.addEventListener('click', event => {
  if (event.target === dialog) {
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) closeDialog();
  }
});
function modal(title, body, buttons = [], onsubmit = null) {
  const content = el(onsubmit ? 'form' : 'div', {class: 'dialog-form'},
    div('dialog-head', el('h2', {id: 'dialog-title'}, title), iconBtn('close', '关闭', closeDialog)),
    div('dialog-body', body), el('p', {id: 'dialog-error', class: 'error', role: 'alert'}),
    buttons.length ? div('dialog-actions', buttons) : null);
  if (onsubmit) content.addEventListener('submit', event => {
    event.preventDefault();
    $('dialog-error').replaceChildren();
    run(content.querySelector('[type=submit]'), () => onsubmit(new FormData(content)));
  });
  dialog.replaceChildren(content);
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}
const cancel = () => btn('取消', null, closeDialog);
function confirmAction(title, text, label, action, danger = false) {
  modal(title, muted(text), [cancel(), submit(label, danger ? 'danger' : '')], async () => {
    await action();
    closeDialog();
  });
}
function unmountPage() {
  unmountMcp?.(); unmountMcp = null;
  pushPage?.dispose(); pushPage = null;
}
function showLogin(reason = '') {
  session++; request++;
  unmountPage();
  source?.close();
  clearTimeout(searchTimer);
  clearInterval(fallbackTimer);
  fallbackTimer = null;
  closeDialog();
  summary = null;
  filters = {}; page = 'inbox'; offset = 0;
  $('nav').replaceChildren(); $('view').replaceChildren(); $('actions').replaceChildren();
  $('shell').hidden = $('boot').hidden = true;
  $('login').hidden = false;
  if (!signIn.isConnected) document.querySelector('.login-panel .privacy').before(signIn);
  $('login-error').textContent = reason;
  document.title = '登录 · 简信';
}
signIn.querySelector('#reveal').addEventListener('click', event => {
  const eye = event.currentTarget, password = signIn.elements.password;
  const show = password.type === 'password';
  password.type = show ? 'text' : 'password';
  eye.title = show ? '隐藏密码' : '显示密码';
  eye.setAttribute('aria-label', eye.title);
  eye.replaceChildren(icon(show ? 'hidden' : 'eye'));
});
// Let the browser submit and follow the redirect so its password manager can
// distinguish a successful sign-in from another render of the login page.
signIn.addEventListener('submit', () => {
  signIn.elements.password.type = 'password';
});
function signOut() {
  confirmAction('退出登录？', '退出后需要重新输入管理员密码。', '退出登录', async () => {
    await api('logout', 'POST', {});
    showLogin();
  });
}
$('logout').addEventListener('click', signOut);
function connection(online) {
  $('connection').classList.toggle('live', online);
  $('connection').textContent = online ? '实时更新' : '定时刷新';
  if (online) {
    clearInterval(fallbackTimer);
    fallbackTimer = null;
  } else if (!fallbackTimer) {
    fallbackTimer = setInterval(() => { if (!document.hidden) refresh(); }, 30000);
  }
}
async function start() {
  summary = await api('summary');
  $('boot').hidden = $('login').hidden = true;
  $('shell').hidden = false;
  navigate('inbox');
  if (demoMode) {
    $('connection').replaceChildren('演示数据', el('a', {href: '/', class: 'demo-exit'}, '退出演示'));
    return;
  }
  connection(false);
  if (window.EventSource) {
    source = new EventSource('/api/events');
    source.onopen = () => { connection(true); refresh(); };
    source.onerror = () => connection(false);
    source.onmessage = () => refresh();
  }
}
function drawNav() {
  $('nav').replaceChildren(...pages.map(([id, name]) => {
    const link = el('button', {type: 'button', 'aria-label': id === 'send' ? name : null, 'aria-current': page === id ? 'page' : null, onclick: () => {
      if (page !== id) navigate(id);
      else window.scrollTo(0, 0);
    }},
      icon(id, 20), span('nav-full', name), span('nav-short', ({inbox:'收件', overview:'概览', devices:'设备', receive:'接收', send:'发送', bell:'推送', server:'系统'})[id] || name));
    if (id === 'inbox' && summary.unread) link.append(span('badge', summary.unread > 99 ? '99+' : summary.unread));
    return link;
  }));
}
function navigate(next) {
  clearTimeout(searchTimer);
  unmountPage();
  request++;
  page = next;
  const title = pages.find(item => item[0] === page)[1];
  document.title = `${title} · ${demoMode ? '演示 · ' : ''}简信`;
  $('page-title').textContent = title;
  $('actions').replaceChildren();
  $('view').replaceChildren();
  drawNav();
  if (page === 'inbox') buildInbox();
  else drawPage(true);
  window.scrollTo(0, 0);
}
async function refresh() {
  if (!summary) return;
  const id = ++request;
  try {
    const [next, result] = await Promise.all([api('summary'), page === 'inbox' ? api(`messages?${new URLSearchParams({...filters, offset, limit: pageSize})}`) : null]);
    if (request !== id) return;
    summary = next;
    drawNav();
    if (result) {
      if (offset && offset >= result.total) {
        offset = Math.max(0, Math.floor((result.total - 1) / pageSize) * pageSize);
        return refresh();
      }
      drawMessages(result);
    } else drawPage(false);
  } catch (error) {
    if (request !== id) return;
    if ($('messages')) $('messages').replaceChildren(empty('refresh', '暂时无法读取短信', '请检查与服务器的连接。', btn('重试', 'refresh', refresh)));
    report(error);
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && summary) refresh(); });

function empty(name, title, description, button) {
  return div('empty', div('empty-art', icon(name, 42)), el('h3', {}, title), muted(description), button);
}
function metric(name, label, value) {
  return div('metric', span(`tile ${name}`, icon(name, 21)), div('metric-body', span('muted', label), el('strong', {}, count(value))));
}
function applyFilters(next) {
  clearTimeout(searchTimer);
  filters = Object.fromEntries(Object.entries(next).filter(([, value]) => value));
  offset = 0;
  if (page !== 'inbox') navigate('inbox');
  else {
    if ($('q').value.trim() !== (filters.q || '')) $('q').value = filters.q || '';
    refresh();
  }
}
function currentFilters() {
  // Read the visible search field even if the debounce timer hasn't fired yet.
  const next = {...filters, q: $('q').value.trim()};
  if (!next.q) delete next.q;
  return next;
}
function buildInbox() {
  const mark = btn('全部已读', 'read', () => {
    const selection = currentFilters();
    confirmAction('全部标为已读？', `将${Object.keys(selection).length ? '符合当前筛选条件的' : '收件箱中的'}所有短信标为已读，包括其他分页。`, '标为已读', async () => {
      await api('read-all', 'POST', {filters: selection});
      toast('已标为已读'); refresh();
    });
  });
  mark.id = 'read-all';
  $('actions').append(btn('提取规则', 'filter', ruleDialog, 'btn rules-button'), mark, btn('导出', 'download', exportDialog, 'btn primary'));
  const search = input('q', {id: 'q', type: 'search', placeholder: '搜索发件人或短信内容', 'aria-label': '搜索发件人或短信内容', value: filters.q, autocomplete: 'off'});
  const doSearch = () => applyFilters({...filters, q: search.value.trim()});
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(doSearch, 300);
  });
  const form = el('form', {class: 'search-tools', role: 'search', onsubmit: event => { event.preventDefault(); doSearch(); }},
    div('input-wrap', icon('search'), search), btn('筛选', 'filter', filterDialog));
  $('view').append(el('div', {id: 'metrics', class: 'metrics'}), panel(
    div('toolbar', el('div', {id: 'tabs', class: 'tabs'}), form), el('div', {id: 'chips'}),
    el('div', {id: 'messages'}, div('loading', '正在读取短信…'))));
  refresh();
}
const filterNames = {deviceId: '设备', sim: 'SIM 卡', category: '分类', from: '自', to: '至', q: '搜索', unread: '未读', starred: '收藏'};
function selectedFilter(key, value) {
  if (key === 'unread' || key === 'starred') return filterNames[key];
  const text = key === 'deviceId' ? deviceName(value) : key === 'category' ? categories.get(value) : value;
  return `${filterNames[key]}：${text}`;
}
function drawMessages({total, items}) {
  $('metrics').replaceChildren(metric('calendar', '今日收到', summary.today), metric('mail', '未读短信', summary.unread),
    metric('star', '已收藏', summary.starred), metric('sim', 'SIM 卡', summary.cards.length));
  $('read-all').disabled = !total || !summary.unread;
  $('tabs').replaceChildren(...[['', '全部'], ['unread', '未读'], ['starred', '已收藏']].map(([key, label]) => {
    const selected = key ? !!filters[key] : !(filters.unread || filters.starred);
    const tab = btn(label, null, () => {
      const next = {...currentFilters(), unread: '', starred: ''};
      if (key) next[key] = '1';
      applyFilters(next);
    }, 'tab');
    tab.setAttribute('aria-pressed', selected);
    return tab;
  }));
  const chips = Object.entries(filters).filter(([k]) => !['unread', 'starred', 'q'].includes(k)).map(([k, v]) =>
    el('button', {type: 'button', class: 'chip', onclick: () => applyFilters({...currentFilters(), [k]: ''})},
      span('truncate', selectedFilter(k, v)), icon('close', 14)));
  if (chips.length) chips.push(btn('清空筛选', null, () => applyFilters({}), 'link'));
  $('chips').replaceChildren(...chips);
  const messages = $('messages');
  if (!items.length) {
    const filtered = Object.keys(filters).length > 0;
    const devices = summary.devices.length > 0;
    messages.replaceChildren(filtered ? empty('search', '没有符合条件的短信', '试试其他关键词，或清空筛选查看全部短信。',
      btn('清空筛选', null, () => applyFilters({}))) : empty('inbox', '收件箱还是空的',
      devices ? '设备转发的第一条短信将自动显示在这里。' : '添加设备并配置短信转发，即可在这里查看各张卡的短信。',
      devices ? btn('查看设备', 'devices', () => navigate('devices')) : btn('添加设备', 'plus', () => deviceDialog(), 'btn primary')));
    return;
  }
  const move = n => {
    prev.disabled = next.disabled = true;
    offset = Math.max(0, offset + n);
    refresh();
    $('tabs').scrollIntoView({block: 'nearest'});
  };
  const prev = iconBtn('left', '上一页', () => move(-pageSize));
  const next = iconBtn('right', '下一页', () => move(pageSize));
  prev.disabled = offset === 0;
  next.disabled = offset + pageSize >= total;
  messages.replaceChildren(div('message-columns', ['发件人', '短信内容', '设备 / SIM 卡', '收到时间'].map(text => span('', text))), ...items.map(messageRow),
    div('pagination', span('', `${count(offset+1)}–${count(offset + items.length)} / 共 ${count(total)} 条`),
      div('actions', prev, `${offset / pageSize + 1} / ${Math.ceil(total / pageSize)}`, next)));
  customFields(items, [...messages.querySelectorAll('.quick-fields')]);
}
const kind = m => categories.has(m.category) ? m.category : 'other';
const categoryTag = m => span(`tag ${kind(m)}`, categories.get(kind(m)));
const senderInfo = m => span('sender', span(`tile ${kind(m)}`, icon(kind(m))), span('truncate', m.sender));
const origin = m => `${deviceName(m.deviceId)} / ${simLabel(m)}`;
function messageRow(m) {
  const phone = localPhone(m);
  const device = `${deviceName(m.deviceId)} / ${m.sim}`;
  const open = el('button', {type: 'button', class: 'message-main', onclick: () => detail(m)},
    senderInfo(m), span('snippet', categoryTag(m), span('truncate', m.content)),
    el('span', {class: 'origin', title: phone ? `${device} · ${phone}` : device},
      span('truncate', device), phone ? el('small', {}, phone) : null),
    el('time', {title: time(m.receivedAt, true)}, time(m.receivedAt)));
  const star = iconBtn('star', m.starred ? '取消收藏' : '收藏', () => run(star,
    () => patchMessage(m, {starred: !m.starred})), !!m.starred);
  return div(`message${m.isRead ? '' : ' unread'}`, open, star, quickFields(m));
}
async function patchMessage(m, changes) {
  await api(`messages/${m.id}`, 'PATCH', changes);
  Object.assign(m, changes);
  refresh();
}
function detail(m) {
  const info = [];
  const phone = localPhone(m);
  if (phone) info.push(muted(`该卡槽当前登记手机号：${phone}`));
  if (m.risk) info.push(div('warning', icon('risk'), m.risk));
  const fields = quickFields(m);
  if (m.courier) info.push(muted(`快递公司：${m.courier}`));
  const remove = iconBtn('trash', '删除短信', () => {
    modal('删除这条短信？', muted('此操作无法撤销，已提取的相关记录也可能发生变化。'),
      [btn('返回', null, () => detail(m)), submit('确认删除', 'danger')], async () => {
        await api(`messages/${m.id}`, 'DELETE');
        closeDialog(); toast('短信已删除'); refresh();
      });
  });
  remove.classList.add('red');
  const star = btn(m.starred ? '取消收藏' : '收藏', 'star', () => run(star, async () => {
    await patchMessage(m, {starred: !m.starred});
    if (star.isConnected) detail(m);
  }));
  const read = btn(m.isRead ? '标为未读' : '标为已读', m.isRead ? 'mail' : 'read', () => run(read, async () => {
    await patchMessage(m, {isRead: !m.isRead});
    if (read.isConnected) closeDialog();
  }), 'btn primary');
  modal('短信详情', [div('split', senderInfo(m), categoryTag(m)), muted(`${origin(m)} · ${time(m.receivedAt, true)}`),
    fields, div('message-text', m.content), div('split', copyButton(m.sender, '复制发件人'), copyButton(m.content, '复制正文')), ...info], [remove, star, read]);
  customFields([m], [fields]);
}
function copyButton(value, label = '复制') {
  const copy = btn(label, 'copy', () => run(copy, async () => {
    try {
      if (!navigator.clipboard) throw new Error();
      await navigator.clipboard.writeText(value);
    } catch {
      // Clipboard API is unavailable on non-secure LAN origins.
      const temp = el('textarea', {class: 'clipboard', readonly: true}, value);
      (dialog.open ? dialog : document.body).append(temp);
      temp.select();
      try {
        if (!document.execCommand('copy')) throw new Error('请手动选择文本复制');
      } finally { temp.remove(); copy.focus(); }
    }
    copy.replaceChildren(icon('check'), '已复制');
    setTimeout(() => copy.replaceChildren(icon('copy'), label), 1800);
  }), 'link');
  return copy;
}

function fieldChip({label, value}) {
  const chip = copyButton(value, span('field-value', span('', label), el('b', {}, value)));
  chip.className = 'field-chip';
  chip.title = `复制${label}：${value}`;
  chip.setAttribute('aria-label', chip.title);
  return chip;
}
const quickFields = m => div('quick-fields', builtins(m).map(fieldChip));

// A pathological rule must not block the inbox or the Linux process.
function matchBatch(pattern, texts) {
  return new Promise(resolve => {
    let worker;
    try { worker = new Worker('/match-worker.js', {type: 'module'}); }
    catch { resolve({error: '浏览器不支持后台匹配'}); return; }
    const finish = result => { clearTimeout(timer); worker.terminate(); resolve(result); };
    const timer = setTimeout(() => finish({error: '正则匹配超时，请简化表达式'}), 1200);
    worker.onmessage = event => finish(event.data);
    worker.onerror = () => finish({error: '无法加载正则匹配器，请刷新重试'});
    worker.postMessage({pattern, texts});
  });
}
async function customFields(items, targets) {
  const texts = items.map(m => m.content);
  for (const {label, pattern, enabled} of summary.rules || []) {
    if (!targets[0]?.isConnected) return;
    if (!enabled) continue;
    const {values, error} = await matchBatch(pattern, texts);
    if (!targets[0].isConnected) return;
    if (error) { toast(`「${label}」${error}`); continue; }
    values.forEach((list, i) => {
      for (const value of list) targets[i].append(fieldChip({label, value}));
    });
  }
}

function ruleDialog() {
  const list = div('rule-list');
  const example = String.raw`预约编号[：:]?\s*([A-Z0-9-]+)`;
  const sample = el('textarea', {rows: 2, maxlength: 8192, placeholder: '粘贴一条短信，测试内容不会上传'}, '预约编号：AB-0028，请准时到达。');
  const add = btn('添加规则', 'plus', () => appendRule(), 'link');
  function appendRule(rule = {label: '', pattern: '', enabled: true}) {
    const name = input('label', {required: true, maxlength: 16, placeholder: '例如：预约编号', value: rule.label});
    const pattern = input('pattern', {required: true, maxlength: 200, spellcheck: 'false', autocomplete: 'off', placeholder: example, value: rule.pattern});
    const enabled = input('enabled', {type: 'checkbox', checked: rule.enabled});
    const result = div('rule-results');
    const test = btn('测试匹配', 'search', () => run(test, async () => {
      if (!pattern.value.trim()) { result.textContent = '请先输入正则表达式'; return; }
      const {values, error} = await matchBatch(pattern.value, [sample.value]);
      result.replaceChildren(...(values?.[0]?.length ? values[0].map(value => fieldChip({label: name.value || '结果', value})) : [error || '没有匹配到内容']));
    }), 'link');
    const remove = iconBtn('trash', '移除此规则', () => { row.remove(); add.disabled = false; });
    const row = div('rule-row', div('split', el('label', {class: 'identity'}, enabled, '启用'), remove),
      field('字段名称', name), field('正则表达式', pattern), div('split', test, result));
    list.append(row);
    add.disabled = list.childElementCount >= 12;
    if (row.isConnected) name.focus();
  }
  for (const rule of summary.rules || []) appendRule(rule);
  const preset = btn('使用示例', null, () => {
    if (!add.disabled) appendRule({label: '预约编号', pattern: example, enabled: true});
    else toast('最多添加 12 条规则');
  }, 'link');
  modal('提取规则', [div('help', el('b', {}, '内置识别 · 点击字段即可复制'), muted('验证码、取件码、话费、流量、订单号与运单号。新旧短信都适用，不会改写正文。')),
    div('split', el('h3', {}, '自定义正则'), preset), muted('输入表达式，不加 / /。优先取第一个括号中的内容，没有捕获组则取完整匹配。每条规则最多提取 3 个不同结果。'),
    field('测试短信 · 仅在浏览器中使用', sample), list, add], [cancel(), submit('保存规则')], async () => {
    const rules = [...list.children].map(row => ({label: row.querySelector('[name=label]').value.trim(), pattern: row.querySelector('[name=pattern]').value, enabled: row.querySelector('[name=enabled]').checked}));
    const data = await api('rules', 'PUT', {rules});
    summary.rules = data.rules;
    closeDialog(); toast('提取规则已保存'); refresh();
  });
}

function select(name, values, placeholder) {
  return el('select', {name}, el('option', {value: ''}, placeholder),
    Array.from(values, ([value, label]) => el('option', {value, selected: filters[name] === value}, label)));
}
function filterDialog() {
  const devices = summary.devices.map(d => [d.id, `${d.name} · ${d.id}`]);
  const archived = summary.archivedCards || [];
  for (const id of new Set(archived.map(c => c.deviceId))) devices.push([id, `${id}（已删除）`]);
  const device = select('deviceId', devices, '全部设备'), slot = select('sim', [], '全部 SIM 卡');
  function options(selected) {
    const cards = new Map();
    for (const c of [...summary.cards, ...archived]) {
      if (device.value && device.value !== c.deviceId) continue;
      cards.set(c.sim, cards.has(c.sim) ? c.sim : simLabel(c));
    }
    if (selected && !cards.has(selected)) cards.set(selected, selected);
    slot.replaceChildren(el('option', {value: ''}, '全部 SIM 卡'),
      ...Array.from(cards, ([value, label]) => el('option', {value, selected: selected === value}, label)));
  }
  options(filters.sim);
  device.onchange = () => options('');
  const fields = [field('设备', device), field('SIM 卡', slot),
    field('短信分类', select('category', categories, '全部分类')),
    div('form-grid', field('起始日期', input('from', {type: 'date', value: filters.from})), field('结束日期', input('to', {type: 'date', value: filters.to}))),
    muted(`按 ${summary.timezone} 计算，包含起止日期当天。`)];
  modal('筛选短信', fields, [btn('重置', null, () => { closeDialog(); applyFilters({}); }), submit('应用筛选')], data => {
    if (data.get('from') && data.get('to') && data.get('from') > data.get('to')) throw new Error('起始日期不能晚于结束日期');
    applyFilters({...currentFilters(), ...Object.fromEntries(data)}); closeDialog();
  });
}
function exportDialog() {
  const selected = currentFilters();
  const query = new URLSearchParams(selected);
  const description = Object.entries(selected).map(([k, v]) => selectedFilter(k, v)).join(' · ') || '全部短信';
  const choices = ['xlsx', 'csv'].map(ext => {
    const download = btn(ext === 'xlsx' ? 'Excel 工作簿 (.xlsx)' : '逗号分隔文本 (.csv)', 'download', () => run(download, async () => {
      $('dialog-error').replaceChildren();
      const generation = session;
      const response = await fetch(`${apiRoot}export.${ext}?${query}`, {cache: 'no-store'});
      if (generation !== session || !download.isConnected) return;
      if (response.status === 401) return showLogin('登录已过期，请重新登录');
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(result?.error || '导出失败，请缩小筛选范围后重试');
      }
      const blob = await response.blob();
      if (!download.isConnected) return;
      const url = URL.createObjectURL(blob);
      const link = el('a', {href: url, hidden: true, download: `simpost-${demoMode ? 'demo-' : ''}${dateString(Date.now())}.${ext}`});
      dialog.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }), 'download-row');
    download.append(icon('right'));
    return download;
  });
  modal('导出短信', [muted('导出符合当前筛选的所有分页，单次最多 1 万条、正文总计 8 MiB。超出时请按日期分批导出。文件含短信原文，请妥善保管。'),
    div('highlight', description), ...choices], [btn('完成', null, closeDialog)]);
}

// Settings inputs stay mounted while event updates refresh counters and status.
function drawPage(initial) {
  if (page === 'overview') overview();
  if (page === 'devices') devicesPage();
  if (initial && (page === 'receive' || page === 'send')) {
    const mount = page === 'send' ? mountSend : mountReceive;
    Promise.resolve(mount({ el, div, span, icon, btn, field, input, submit,
      panel, panelHead, muted, api, run, toast, report, copyButton, modal, closeDialog, navigate, time, summary, demoMode, refresh, openMessage: detail })).catch(report);
  }
  if (page === 'bell') {
    if (initial) notifyPage();
    deliveryStatus();
    pushPage.update(summary.httpPush);
  }
  if (initial && page === 'mcp') mcpPage();
  if (page === 'server') systemPage();
}
function pill(label, active) {
  return span(`pill${active ? ' ok' : ''}`, label);
}
function showMessages(selection) {
  applyFilters(selection);
}
function overview() {
  const cards = summary.cards.map(c => {
    const phone = localPhone(c);
    const title = phone ? `${c.sim} · ${phone}` : c.sim;
    function stat(label, value, formatter, timestamp, low) {
      return div('stat', span('muted', label), el('strong', {class: value != null && value <= low ? 'red' : ''},
        value == null ? '—' : formatter(value)), el('small', {}, timestamp == null ? '暂无记录' : time(timestamp, true)));
    }
    return el('section', {class: 'panel card'},
      div('split', div('identity', span('tile sim', icon('sim', 22)), div('', el('h3', {}, title), el('small', {}, deviceName(c.deviceId)))),
        btn(`${count(c.count)} 条短信`, null, () => showMessages({deviceId: c.deviceId, sim: c.sim}), 'link')),
      div('stat-grid', stat('话费余额', c.balance, money, c.balanceAt, summary.settings.lowBalance),
        stat('剩余流量', c.dataMB, dataSize, c.dataAt, summary.settings.lowDataMB)));
  });
  const parcels = summary.recentParcels.map(m => el('div', {class: 'parcel-row'},
    el('button', {type: 'button', class: 'parcel-main', onclick: () => detail(m)},
      span('tile parcel', icon('parcel', 21)), div('', el('h3', {}, m.courier || m.sender), el('small', {}, `${origin(m)} · ${time(m.receivedAt, true)}`))),
    m.pickupCode ? div('pickup', el('b', {}, m.pickupCode), copyButton(m.pickupCode)) : span('muted', '无取件码')));
  $('view').replaceChildren(div('section-title', el('h2', {}, '话费与流量'), span('muted', '取自最近识别的运营商短信，并非实时查询。')),
    cards.length ? div('card-grid', cards) : panel(empty('sim', '暂无 SIM 卡记录', '收到短信后，简信会按设备和卡名自动整理。',
      btn('管理设备', 'devices', () => navigate('devices')))),
    panel(panelHead('近期快递', btn('查看全部快递短信', null, () => showMessages({category: 'parcel'}), 'link')),
      parcels.length ? parcels : empty('parcel', '暂无快递短信', '识别到快递短信后，可在这里查看取件码。')));
}

function deviceInstructions(device, token) {
  const guide = webhookGuide({el, div, span, icon, btn, field, input, api, run, copyButton, demoMode},
    device, () => summary.reception, {token});
  const sections = [div('identity', span('tile', icon('devices')), div('', el('h3', {}, device.name), el('small', {}, device.id))),
    el('h3', {}, 'Webhook 接入示例'), guide.root,
    el('details', {}, el('summary', {}, '字段与多卡说明'),
      muted('默认 sender 为发件人，content 为短信正文，receivedAt 为接收时间，externalId 为消息标识。'),
      muted('同一设备共用密钥，通过 sim 区分卡槽，默认 sim1。可在接收设置中测试解析或查看 MQTT 主题。'))];
  modal(token ? '保存设备密钥' : '接入说明', sections, [btn(token ? '已保存密钥' : '完成', 'check', closeDialog, 'btn primary')]);
}
function simEditor(device) {
  const rows = div('sim-rows'), detected = div('sim-detected');
  const known = summary.cards.filter(c => c.deviceId === device?.id && c.count);
  const add = btn('添加 SIM 卡', 'plus', () => append(), 'link');
  const total = el('h3', {});
  const slots = () => Array.from(rows.querySelectorAll('[name=slot]'), node => node.value.trim());
  function update() {
    const used = new Set(slots());
    total.textContent = `SIM 卡 · ${rows.childElementCount} / 32`;
    add.disabled = rows.childElementCount >= 32;
    const missing = known.filter(c => !used.has(c.sim) && !/[\x00-\x1f\x7f]/.test(c.sim));
    detected.hidden = !missing.length || add.disabled;
    detected.replaceChildren(el('small', {}, '已上报的卡槽，点击补填手机号：'), ...missing.map(c =>
      btn(c.sim, 'plus', () => append(c), 'chip')));
  }
  function append(card) {
    if (rows.childElementCount >= 32) return;
    const used = new Set([...slots(), ...known.map(c => c.sim)]);
    let n = 1;
    while (used.has(`sim${n}`)) n++;
    const slot = input('slot', {required: true, maxlength: 64, value: card?.sim ?? `sim${n}`, autocomplete: 'off', spellcheck: 'false'});
    const phone = input('phone', {type: 'tel', maxlength: 32, value: card?.phone, placeholder: '可留空', autocomplete: 'off'});
    const remove = iconBtn('trash', '移除此卡配置', () => { row.remove(); update(); });
    const row = div('sim-row', field('卡槽标识', slot), field('手机号', phone), remove);
    slot.oninput = update;
    rows.append(row);
    update();
    if (row.isConnected) {
      (card ? phone : slot).focus();
      row.scrollIntoView({block: 'center'});
    }
  }
  for (const card of device?.sims || []) append(card);
  if (!device) append();
  update();
  const body = div('sim-editor', div('split', total, add),
    el('small', {}, '只登记 sim1 时，1、SIM 1、slot1 都会匹配它。同一编号登记多次时只认完全一致的卡名。未上报时默认 sim1。'), rows, detected,
    el('small', {}, '手机号用于识别当前卡槽。移除配置不删除历史短信，也不更改发送线路。'));
  return {body, values: () => ({simRevision: device?.simRevision, sims: Array.from(rows.children, row => ({
    sim: row.querySelector('[name=slot]').value.trim(), phone: row.querySelector('[name=phone]').value.trim(),
  }))})};
}
function manageSims(device) {
  const editor = simEditor(device);
  modal('管理 SIM 卡', [div('identity', span('tile sim', icon('sim')), div('', el('h3', {}, device.name), el('small', {}, device.id))),
    demoMode ? muted('演示数据仅保存在内存中，请勿填写真实号码。') : null, editor.body],
  [cancel(), submit('保存 SIM 卡')], async () => {
    await api(`devices/${encodeURIComponent(device.id)}/sims`, 'PUT', editor.values());
    closeDialog(); toast('SIM 卡已保存'); refresh();
  });
}
function deviceDialog(existing) {
  const id = input('id', {required: true, maxlength: 48, pattern: '[a-zA-Z0-9_\\-]{1,48}', value: existing?.id,
    readonly: !!existing, placeholder: '如 phone_01', title: '仅支持英文字母、数字、下划线和连字符'});
  const name = input('name', {required: true, maxlength: 64, value: existing?.name, placeholder: '给设备起个容易辨认的名称'});
  const editor = simEditor(existing);
  const mapping = existing?.mapping || {};
  const labels = {sender: '发件人', content: '正文', receivedAt: '接收时间', sim: 'SIM 卡名', externalId: '消息标识', token: '密钥'};
  const fields = Object.entries(labels).map(([key, label]) => field(label, input(key, {placeholder: key, value: mapping[key], autocomplete: 'off'})));
  const details = el('details', {open: Object.keys(mapping).length > 0}, el('summary', {}, '高级设置 · 字段映射'),
    muted('转发工具使用不同字段名时，填写对应的 JSON 路径，如 data.text。留空使用默认字段。密钥栏只填路径，切勿直接填写密钥。'), div('form-grid', fields));
  modal(existing ? '编辑设备' : '添加设备', [field('设备名称', name), field('设备 ID', id, '1–48 位英文字母、数字、下划线或连字符，创建后不可更改。'),
    editor.body, details],
    [cancel(), submit(existing ? '保存更改' : '创建并生成密钥')], async data => {
      const payload = {name: data.get('name').trim(), mapping: {}, ...editor.values()};
      if (!payload.name) throw new Error('请填写设备名称');
      for (const key of Object.keys(labels)) {
        const path = data.get(key).trim();
        if (path) payload.mapping[key] = path;
      }
      if (existing) {
        await api(`devices/${encodeURIComponent(existing.id)}`, 'PATCH', payload);
        closeDialog(); toast('设备已更新');
      } else {
        const result = await api('devices', 'POST', {...payload, id: data.get('id')});
        deviceInstructions({...payload, id: result.id}, result.token);
      }
      refresh();
    });
}
function rotate(d) {
  modal('重置设备密钥？', muted(`“${d.name}”的旧密钥会立即失效。你需要使用新密钥重新配置转发工具。`),
    [cancel(), submit('重置密钥', 'danger')], async () => {
      const result = await api(`devices/${encodeURIComponent(d.id)}/rotate`, 'POST', {});
      deviceInstructions(d, result.token);
    });
}
function toggleDevice(d) {
  const verb = d.enabled ? '禁用' : '启用';
  confirmAction(`${verb}设备？`, `“${d.name}”${d.enabled ? '的新短信将不再接收，已有记录会保留。' : '将重新允许接收转发的短信。'}`, verb, async () => {
    await api(`devices/${encodeURIComponent(d.id)}`, 'PATCH', {enabled: !d.enabled});
    toast(`已${verb}设备`); refresh();
  }, d.enabled);
}
function deleteDevice(d) {
  modal('删除设备？', [
    div('identity', span('tile', icon('devices')), div('', el('h3', {}, d.name), el('small', {}, d.id))),
    div('warning', icon('risk'), '接收密钥将立即失效，SIM 卡登记和字段映射将永久删除。只想暂停收件，请选择「禁用」。'),
    el('p', {}, '历史短信会保留，仍可在收件箱按设备 ID 筛选。有历史短信时，不能用原 ID 添加新设备。'),
    muted('将取消本设备待推送的通知，已提交的通知无法撤回。单独配置的发送线路不受影响。')
  ], [cancel(), submit('确认删除', 'danger')], async () => {
    await api(`devices/${encodeURIComponent(d.id)}`, 'DELETE', {confirm: true, deleteRevision: d.deleteRevision});
    closeDialog(); toast('设备已删除，历史短信已保留'); refresh();
  });
}
function devicesPage() {
  const add = () => btn('添加设备', 'plus', () => deviceDialog(), 'btn primary');
  $('actions').replaceChildren(...(demoMode ? [btn('接收设置', 'receive', () => navigate('receive'))] : [add()]));
  const devices = summary.devices.map(d => {
    const cards = summary.cards.filter(c => c.deviceId === d.id);
    return el('section', {class: 'panel card'},
      div('split', div('identity', span('tile', icon('devices', 22)), div('', el('h3', {}, d.name), el('small', {}, d.id))), pill(d.enabled ? '已启用' : '已禁用', d.enabled)),
      div('device-stats', span('muted', '最近上报'), time(d.lastSeen, true), span('muted', '已收短信'),
        btn(`${count(d.count)} 条`, null, () => showMessages({deviceId: d.id}), 'link')),
      div('sim-list', div('split', el('h3', {}, `SIM 卡 · ${cards.length}`), btn('管理 SIM 卡', 'edit', () => manageSims(d), 'link')),
        cards.length ? cards.map(c => {
          const config = d.sims.find(s => s.sim === c.sim);
          return el('button', {type: 'button', class: 'sim-item', onclick: () => showMessages({deviceId: d.id, sim: c.sim})},
            span('tile sim', icon('sim')), span('sim-info', el('b', {}, c.sim), el('small', {}, config ? config.phone || '未填手机号' : '自动识别 · 未登记')),
            span('muted', c.count ? `${count(c.count)} 条` : '暂无短信'), icon('right', 16));
        }) : muted('可先添加 SIM 卡，也可以等待设备上报。')),
      div('device-actions', btn('接入说明', null, () => deviceInstructions(d), 'link'),
        demoMode ? muted('演示设备 · 不接收外部上报') : [btn('编辑', null, () => deviceDialog(d), 'link'),
          btn('重置密钥', null, () => rotate(d), 'link'),
          btn(d.enabled ? '禁用' : '启用', null, () => toggleDevice(d), 'link'),
          btn('删除', 'trash', () => deleteDevice(d), 'link red')]));
  });
  $('view').replaceChildren(div('help', icon('sim', 20), '同一设备的多张卡共用接收地址和密钥。点「管理 SIM 卡」添加卡槽和手机号，点卡片查看该卡的短信。'),
    devices.length ? div('card-grid', devices) : panel(empty('devices', '接入第一台设备', '创建专属的接收地址和密钥，再将它们填入设备的短信转发工具。', add())));
}

function toggle(name, label, help) {
  return el('label', {class: 'switch-row'}, div('', el('h3', {}, label), el('small', {}, help)),
    input(name, {type: 'checkbox', role: 'switch', checked: summary.settings[name]}));
}
function deliveryStatus() {
  const n = summary.notify;
  $('delivery').replaceChildren(div('split', el('h3', {}, '微信通道'), pill(n.configured ? '已配置' : '未配置', n.configured)),
    !n.configured ? muted('需先在服务器配置微信通知账号，开启后才可发送。') : div('counts', `已发送 ${n.sent} · 待发送 ${n.pending} · 失败 ${n.failed}`),
    muted('仅发送固定提醒或分类统计，不含短信原文、发件人或取件码。银行与验证码短信不发送。'),
    n.lastError ? div('warning', icon('risk'), n.lastError) : '');
}
function notifyPage() {
  const s = summary.settings;
  const value = (key, type = 'time') => input(key, {type, value: s[key], required: type === 'number',
    min: type === 'number' ? '0' : null, step: type === 'number' ? 'any' : null});
  const save = submit('保存设置');
  const form = el('form', {class: 'settings'},
    panel(toggle('enabled', '启用微信通知', '开启后，根据下方规则发送提醒。')),
    panel(panelHead('提醒规则'), toggle('parcel', '快递通知', '识别到快递短信时提醒。'),
      toggle('telecom', '运营商通知', '包含普通话费、欠费提醒。余额或流量不高于阈值时提示用量不足。'),
      div('form-grid inset', field('话费阈值（元）', value('lowBalance', 'number')), field('流量阈值（MB）', value('lowDataMB', 'number'))),
      toggle('risk', '风险提醒', '识别到风险短信时提醒。'),
      div('inset', field('自定义关键词', el('textarea', {name: 'keywords', rows: 3, placeholder: '每行一个关键词'}, s.keywords.join('\n')),
        '仅匹配「其他」和「广告」短信。最多 20 个，每个不超过 32 个字符。留空则关闭。'))),
    panel(panelHead('发送时间', span('muted', summary.timezone)), div('inset', field('每日汇总时间', value('daily'), '汇总前一天的快递、运营商与风险短信。留空则不汇总。'),
      div('form-grid', field('静默开始', value('quietStart')), field('静默结束', value('quietEnd'))),
      muted('可跨午夜。所有微信通知（含风险提醒和每日汇总）延后至静默结束时发送。两个时间均留空则关闭静默。'))),
    div('settings-footer', el('p', {id: 'settings-error', class: 'error', role: 'alert'}), save));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(form);
    const keywords = [...new Set(data.get('keywords').split(/\r?\n/).map(k => k.trim()).filter(Boolean))];
    const settings = {enabled: data.has('enabled'), parcel: data.has('parcel'), telecom: data.has('telecom'), risk: data.has('risk'),
      keywords, lowBalance: Number(data.get('lowBalance')), lowDataMB: Number(data.get('lowDataMB')),
      daily: data.get('daily'), quietStart: data.get('quietStart'), quietEnd: data.get('quietEnd')};
    let error = '';
    if (keywords.length > 20 || keywords.some(k => k.length > 32 || /[\x00-\x1f\x7f]/.test(k))) error = '请检查关键词数量、长度和特殊字符';
    if (!!settings.quietStart !== !!settings.quietEnd || (settings.quietStart && settings.quietStart === settings.quietEnd)) error = '静默开始与结束时间须同时指定，且不能相同';
    $('settings-error').textContent = error;
    if (error) return;
    run(save, async () => {
      await api('settings', 'PUT', settings);
      if (!form.isConnected) return;
      summary.settings = settings;
      toast('微信通知设置已保存'); refresh();
    });
  });
  if (demoMode) {
    form.querySelectorAll('input, textarea, button').forEach(item => { item.disabled = true; });
    form.prepend(div('help', '仅供预览，不会连接微信或发送任何消息。'));
  }
  const wechat = div('settings-grid', form, el('aside', {class: 'panel', id: 'delivery'}));
  pushPage = mountPush($('view'), wechat, {el, div, span, icon, btn, field, input, submit, panel,
    panelHead, muted, api, confirmAction, time, pill, demoMode});
}

function backup() {
  modal('下载数据库备份', [div('warning', icon('shield'), '备份包含完整的短信原文及账户相关配置，请保存在安全位置。'),
    muted('此文件用于完整备份。若只需要部分短信，可在收件箱中筛选并导出。')],
    [cancel(), el('a', {href: '/api/backup', class: 'btn primary', download: true}, icon('download'), '下载备份')]);
}
function changePassword() {
  const password = (name, autocomplete) => input(name, {type: 'password', required: true,
    autocomplete, minlength: name === 'currentPassword' ? 1 : 12, maxlength: 256});
  modal('修改管理员密码', [input('username', {type: 'hidden', value: 'admin', autocomplete: 'username'}),
    field('当前密码', password('currentPassword', 'current-password')),
    field('新密码', password('newPassword', 'new-password'), '12–256 个字符，建议使用密码管理器生成。'),
    field('确认新密码', password('confirmPassword', 'new-password')),
    div('warning', icon('shield'), '修改后所有设备都将退出登录，包括已选择长期登录的设备。')],
  [cancel(), submit('确认修改')], async data => {
    const currentPassword = data.get('currentPassword'), newPassword = data.get('newPassword');
    if (newPassword !== data.get('confirmPassword')) throw new Error('两次输入的新密码不一致');
    await api('password', 'POST', {currentPassword, newPassword});
    showLogin();
    toast('密码已修改，请使用新密码登录');
  });
}
function mcpPage() {
  if (demoMode) {
    $('view').replaceChildren(panel(panelHead('MCP 客户端接入'), div('inset',
      muted('演示模式不能配对或查看真实客户端。请在正式后台的「AI与MCP」中操作。'))));
    return;
  }
  const mcp = panel();
  $('view').replaceChildren(mcp);
  unmountMcp = mountMcp(mcp, {el, div, span, icon, btn, field, input, submit, panelHead, muted,
    api, run, toast, copyButton, modal, closeDialog, cancel, time, pill, summary});
}
function systemPage() {
  const mqtt = summary.mqtt;
  const project = el('a', {href: 'https://github.com/shijingyu/simpost', target: '_blank', rel: 'noopener noreferrer', class: 'link'},
    icon('code'), 'GitHub · Simpost', icon('external'));
  const status = !mqtt.enabled ? '未启用' : mqtt.connected ? '已连接' : '未连接';
  const row = (label, text) => div('system-row', span('muted', label), text);
  const previewPanel = panel(panelHead('演示收件箱'), div('inset',
    muted('48 条虚构短信，2 台设备，4 张 SIM 卡。数据保存在独立内存库，不影响正式短信、MCP 和信息推送。'),
    demoMode ? btn('重置演示数据', 'refresh', () => confirmAction('重置演示数据？', '所有演示页面共享同一份样例。将恢复初始短信和规则，正式数据不变。', '确认重置', async () => {
      await api('reset', 'POST', {}); toast('演示数据已重置'); navigate('inbox');
    }), 'btn primary') : el('a', {href: '/?demo=1', class: 'btn'}, '打开演示收件箱')));
  if (demoMode) {
    $('view').replaceChildren(previewPanel, panel(row('开源项目', project)));
    return;
  }
  const grid = div('system-grid',
    panel(panelHead('系统信息'), row('开源项目', project), row('服务器时区', summary.timezone), row('短信总数', count(summary.total)),
      row('设备 / SIM 卡', `${summary.devices.length} / ${summary.cards.length}`), row('MQTT', pill(status, mqtt.connected)),
      mqtt.error ? div('warning', icon('risk'), mqtt.error) : ''),
    div('stack', previewPanel, panel(panelHead('本地备份'), div('inset', muted('下载 SQLite 数据库快照，保存当前短信、设备和通知设置。'),
      btn('下载数据库备份', 'db', backup, 'btn primary'))),
    panel(panelHead('账号与安全'), div('inset', div('identity', span('avatar', icon('user')), '管理员 · admin'),
      div('account-actions', btn('修改密码', 'lock', changePassword), btn('退出登录', 'logout', signOut))))));
  $('view').replaceChildren(grid);
}

start().catch(error => {
  if (error.name === 'AbortError') return;
  if (summary) { report(error); return; }
  $('boot').replaceChildren(empty('server', '暂时无法连接简信', '请检查服务器与局域网连接。', btn('重新连接', 'refresh', () => location.reload())),
    el('a', {class: 'btn', href: '/lite'}, '旧手机兼容版 · 设备接入'));
});
