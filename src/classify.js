// Keep matching local and deterministic. Neither sender IDs nor SMS signatures are authenticated.
const normalize = value => String(value ?? '').normalize('NFKC')
  .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '').trim();

const OTP = /验证码|校验码|动态(?:口令|密码|码)|一次性(?:口令|密码|代码)|短信码|认证码|登录码|授权码|安全码|确认码|\b(?:otp|passcode|(?:verification|security|login|one.time) code)\b|\bcode\b.{0,15}\d{4,8}|\d{4,8}.{0,15}\bcode\b/i;
const BANK = /银行|信用卡|储蓄卡|借记卡|贷记卡|还款日|尾号\d{2,6}的?(?:卡|账户)|(?:工行|建行|农行|中行|招行|交行|邮储|浦发|中信|光大|民生|平安)卡|\bbank\b/i;
const TRANSACTION = /尾号\d{2,6}.{0,20}(?:交易|消费|支付|入账|支出|存入|转账|余额)/;
const PRIVATE = /身份证|证件号|护照|社保卡|卡号|密码|口令|密钥|助记词|支付码|取款码|登录链接|免密登录|\b(?:password|pin|token|secret)\b|(?:\d[ -]?){15}\d|^\d{4,8}$/i;
const PARCEL = /快递|包裹|取件|取货|提货|取物|取餐|取柜|自提码|开柜|快件|快运|驿站|派送|运单|签收|丰巢|菜鸟/;
const TELECOM = /中国(?:移动|联通|电信|广电)|话费|停机保号|套餐(?:内|外|费)|流量|手机欠费|欠费停机|【(?:移动|联通|电信)】/;
const AD = /退订|回[复应]?(?:TD|T退)|限时(?:优惠|特惠|抢购|折扣)|优惠券|促销|特价|大促|折起|买\d+送|满\d+减|免费领取|营销短信/i;

// Also recognize scheme-less short links. A numeric decimal is never a domain.
const LINK = /(?:[a-z][a-z0-9+.-]{1,14}:\/\/|www\.|(?:[a-z\d_-]{1,63}\.){1,10}[a-z]{2,24}\b|(?:\d{1,3}\.){3}\d{1,3}[:/])[^\s<>【】,。;!]*/i;
const COURIERS = [
  [/顺丰|SFEXPRESS/i, '顺丰'], [/中通/, '中通'], [/圆通/, '圆通'], [/申通/, '申通'],
  [/韵达/, '韵达'], [/京东/, '京东'], [/极兔/, '极兔'], [/德邦/, '德邦'],
  [/邮政|EMS/i, '邮政'], [/菜鸟/, '菜鸟'], [/丰巢/, '丰巢'], [/兔喜/, '兔喜'],
];

function isBank(text, compact) {
  // 尾号 can refer to a mobile line rather than a card.
  return BANK.test(text) || BANK.test(compact) ||
    (TRANSACTION.test(compact) && !/(?:手机号?|号码)尾号|尾号\d{2,6}的?(?:手机|号码|话费)/.test(compact));
}

function riskHint(text) {
  if (/安全账户|刷单返利|冒充客服退款|解除征信|注销校园贷|屏幕共享|共享屏幕|高额返利|无抵押秒贷|(?:立即|尽快|马上)(?:向.{1,10})?(?:汇款|转账)/.test(text))
    return '警惕诱导转账、刷单或共享屏幕';
  if (/(?:请|立即|马上|务必)(?:向我|将|把)?(?:验证码|动态码).{0,8}(?:回复|告知|转发|发送)|(?:请|立即)(?:回复|提供|发送|转发)(?:您的?)?(?:验证码|动态码|密码)/.test(text))
    return '疑似索取验证码或密码，请勿提供';
  if ((LINK.test(text) || /点击链接|点此链接|扫码|加微|添加微信/.test(text)) &&
      /冻结|解冻|异常|失效|积分.{0,8}(?:兑换|清零|到期)|中奖|领奖|退费|退款|理赔|赔付|补贴|逾期|认证|实名|贷款|征信|罚款|补缴|补运费|投递失败|包裹滞留|红包|关闭.{0,6}扣费/.test(text))
    return '疑似钓鱼诱导，请勿点击链接或提供信息';
  return null;
}

// Require a label immediately before the amount: a bill, recharge or usage is not a balance.
const NUMBER = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
const MONEY = String.raw`(?:\(元\))?(?:为|是|还有|约为)?[:=]?(?:人民币|[¥￥])?([+−-]?${NUMBER})(?:元|块|圆|(?=$|[,。;!]))`;
const BALANCE = new RegExp(`(?:可用话费(?:余额)?|话费(?:可用)?余额|剩余话费|话费(?:剩余|还剩)|可用预存款|(?<!积分|流量|上月|历史|上期|充值前)余额)${MONEY}`);
const DEBT = new RegExp(`(?<!上月|历史|上期|曾经)欠费(?:金额|合计|总额)?${MONEY}`);
const numeric = value => Number(value.replaceAll(',', '').replace('−', '-'));

function balanceOf(text) {
  const balance = text.match(BALANCE);
  const debt = balance ? null : text.match(DEBT);
  const amount = balance ? numeric(balance[1]) : debt ? -Math.abs(numeric(debt[1])) : null;
  return Number.isFinite(amount) ? amount || 0 : null;
}

const VOLUME = String.raw`(${NUMBER})([KMGT])(?:i?B)?(?![a-z])`;
const LEFT = new RegExp(`(?:剩余|余量|还剩|尚余|可用|剩下|余下|流量余额)(?:国内|全国|本地|通用|高速|定向|上网|移动|套餐内|总|数据|流量){0,6}(?:为|是|约)?[:=]?${VOLUME}(?:${VOLUME})?`, 'i');
const MB = { K: 1 / 1024, M: 1, G: 1024, T: 1024 ** 2 };

function dataLeft(text) {
  const match = text.match(LEFT);
  if (!match) return null;
  const [, a, unit, b, secondUnit] = match;
  const total = numeric(a) * MB[unit.toUpperCase()] + (b ? numeric(b) * MB[secondUnit.toUpperCase()] : 0);
  return Number.isFinite(total) ? total : null;
}

const CODE = String.raw`((?:[A-Z\d]{1,5}[-–]){1,3}[A-Z\d]{1,6}|[A-Z\d]{3,10})(?![A-Z\d-])`;
const AFTER_LABEL = new RegExp(`(?:(?:取件|取货|提货|取餐|取物|取柜|开柜|自提|领取)(?:码|号)|凭(?:此码|码)?|请用)(?:为|是)?[:=]?[【「(“"'\\[]?${CODE}`, 'i');
const BEFORE_LABEL = new RegExp(`(?<![A-Z\\d-])${CODE}[】」)”"'\\]]?(?:为您的?|即可|去)?(?:取件|取货|提货|开柜)`, 'i');

function pickup(text) {
  const code = text.match(AFTER_LABEL)?.[1] ?? text.match(BEFORE_LABEL)?.[1];
  return code && /\d/.test(code) && code.replace(/\D/g, '').length < 11 ? code : null;
}

export function classify(content, sender) {
  const text = normalize(content);
  const compact = text.replace(/\s/g, '');
  const from = normalize(sender).replace(/[\s-]/g, '').replace(/^\+?86(?=1|9)/, '');
  const result = { category: 'other', balance: null, dataMB: null, pickupCode: null, courier: null, risk: riskHint(compact) };
  if (result.risk) result.category = 'risk';
  else if (OTP.test(text) || OTP.test(compact)) result.category = 'otp';
  else if (isBank(text, compact) || /^955(?:33|55|58|59|61|66|68|77|80|88|95|99)$/.test(from)) result.category = 'bank';
  else if (AD.test(compact)) result.category = 'ad';
  else if (PARCEL.test(compact) || (COURIERS.some(([pattern]) => pattern.test(compact)) && pickup(compact))) {
    result.category = 'parcel';
    result.pickupCode = pickup(compact);
    result.courier = COURIERS.find(([pattern]) => pattern.test(compact))?.[1] ?? null;
  } else if (TELECOM.test(compact) || /^100(?:86|10|00|01|11)\d{0,3}$/.test(from)) {
    result.category = 'telecom';
    result.balance = balanceOf(compact);
    result.dataMB = dataLeft(compact);
  }
  return result;
}

const PHONE = /(?:\+?86[\s-]?)?1[3-9](?:[\s-]?\d){9}|(?:\(0\d{2,3}\)|0\d{2,3}|400|800)[\s-]?\d{3,4}[\s-]?\d{4}|\+(?:[\s()-]*\d){8,15}/g;

export function maskSender(sender) {
  const from = normalize(sender);
  return from.replace(/\D/g, '').length >= 10 || from.includes('@') ? '[号码已隐藏]' : from;
}

// Check the body independently: callers may omit a category or supply a stale one.
export function redact(content, category) {
  const text = normalize(content);
  const compact = text.replace(/\s/g, '');
  if (category === 'otp' || category === 'bank' || OTP.test(text) || OTP.test(compact) ||
      isBank(text, compact) || PRIVATE.test(text) || PRIVATE.test(compact)) return '[敏感短信已隐藏]';

  let safe = text.replace(/[\w.+-]{1,64}@[\w.-]{1,253}\.[a-z]{2,}/gi, '[邮箱]')
    .replace(new RegExp(LINK, 'gi'), '[链接]').replace(PHONE, '[电话]').replace(/尾号\s*\d{2,6}/g, '尾号[已隐藏]');
  if (category === 'parcel' || PARCEL.test(compact) || AFTER_LABEL.test(compact)) {
    // Hide waybill and locker numbers, even for unfamiliar pickup code formats.
    safe = safe.replace(/[a-z\d]+(?:[-–][a-z\d]+)*/gi, '[已隐藏]');
  }
  return safe.replace(/\d{6,}/g, '[已隐藏]');
}
