// Keep codes as strings. Normalize full-width digits for copying, never modify the SMS itself.
const label = String.raw`(?:验证码|动态(?:码|密码|口令)|校验码|短信码|认证码|授权码|安全码|确认码|登录码|一次性(?:密码|口令|代码)|\b(?:otp|passcode|code)\b)`;
const code = String.raw`(?<![a-z\d])((?=[a-z\d]{0,7}\d)[a-z\d]{4,8})(?![a-z\d])`;
const gap = String.raw`[\s:：,，.。\-【】「」\[\]()]`;
const after = new RegExp(`${label}${gap}{0,8}(?:为|是|is)?${gap}{0,8}${code}`, 'giu');
const before = new RegExp(`${code}${gap}{0,8}(?:(?:为|是|is)\\s*)?(?:您的?|本次|your|the)?(?:[\\u4e00-\\u9fff]{0,6}|[ a-z]{0,25})${label}`, 'giu');
const tracking = /(?:快递单号|运单(?:号码?)?|物流单号|包裹号|快递编号)\s*(?:为|是)?\s*[:：]?\s*([a-z\d-]{6,40})(?![a-z\d-])/giu;
const order = /(?:订单(?:编号|号码?)|预约号|单据号)\s*(?:为|是)?\s*[:：]?\s*([a-z\d-]{4,40})(?![a-z\d-])/giu;

export function builtins(message) {
  const content = message.content.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g, '');
  const fields = [];
  function add(label, value) {
    if (value && !fields.some(f => f.label === label && f.value === value)) fields.push({label, value});
  }
  function collect(label, regex) {
    for (const match of content.matchAll(regex)) {
      add(label, match[1]);
      if (fields.length >= 6) break;
    }
  }
  collect('验证码', after);
  if (!fields.length) collect('验证码', before);
  if (!fields.length && /^\d{4,8}$/.test(content.trim())) add('数字码', content.trim());
  add('取件码', message.pickupCode);
  if (Number.isFinite(message.balance)) add('话费', `${message.balance.toFixed(2)} 元`);
  if (Number.isFinite(message.dataMB)) add('流量', message.dataMB >= 1024 ? `${+(message.dataMB / 1024).toFixed(4)} GB` : `${message.dataMB} MB`);
  collect('运单号', tracking);
  collect('订单号', order);
  return fields;
}

// Only used inside a terminable browser worker, or with test fixtures.
export function matches(regex, text) {
  const result = new Set();
  for (const m of text.matchAll(regex)) {
    const value = m.length > 1 ? m[1] : m[0];
    if (value?.trim() && value.length <= 256) result.add(value);
    if (result.size >= 3) break;
  }
  return [...result];
}
