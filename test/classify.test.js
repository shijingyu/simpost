import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, maskSender, redact } from '../src/classify.js';

// All fixtures are synthetic. Check all fields so a category change cannot leak stale values.
const blank = { category: 'other', balance: null, dataMB: null, pickupCode: null, courier: null, risk: null };
function expect(text, sender, category, fields) {
  assert.deepEqual(classify(text, sender), { ...blank, category, ...fields }, text);
}

test('carrier ID or content identifies telecom; preserve signs, decimal places and zero', () => {
  expect('您充值100元，当前可用余额为 31.80 元。', '+8610086', 'telecom', { balance: 31.8 });
  expect('本月消费55元，账户余额：－７．２０元', '10010', 'telecom', { balance: -7.2 });
  expect('您目前已欠费人民币9.5元，请及时缴费', 10000, 'telecom', { balance: -9.5 });
  expect('【中国移动】您的剩余话费为0.00元', '', 'telecom', { balance: 0 });
  expect('【中国电信】可用话费为1,230.55元', '', 'telecom', { balance: 1230.55 });
  expect('【中国联通】您本月账单99元，欠费金额：3.01元', '', 'telecom', { balance: -3.01 });
  expect('您尾号0000的手机话费余额（元）：0.99', '10086', 'telecom', { balance: 0.99 });
});

test('do not infer balance from a bill, warning threshold, payment or unrelated balance', () => {
  for (const text of ['您已充值100.50元', '本月已消费35.2元，账单金额89元', '实时话费18.23元',
    '话费余额不足10元，建议缴费50元', '套餐外费用3元，积分余额300', '已欠费停机，请充值20元',
    '已使用流量20GB，赠送5GB', '套餐包含20GB，已使用18GB', '欠费提醒：若欠费将停机']) {
    expect(text, '10086', 'telecom');
  }
  expect('您的账户余额为123.45元', '', 'other');
  expect('会员卡余额88元', '', 'other');
});

test('remaining data uses binary MB, not used or allocated data', () => {
  for (const [text, dataMB] of [
    ['套餐内流量共30GB，已用5GB，剩余25GB', 25600], ['剩余国内通用流量：1.5g', 1536],
    ['国内流量剩余 1 GB 256 MB', 1280], ['可用流量为 2,048 MiB', 2048],
    ['通用流量还剩512KB', 0.5], ['流量余量为0M', 0], ['剩余 0.5 TB', 524288],
  ]) expect(text, '10001', 'telecom', { dataMB });
  expect('【中国联通】话费余额为 5.06 元，套餐剩余流量 1.25 GB。', '', 'telecom', { balance: 5.06, dataMB: 1280 });
});

test('pickup codes retain leading zeros and separators; prefer carrier over station', () => {
  for (const [text, courier, pickupCode] of [
    ['【菜鸟驿站】您的中通包裹已到，取件码：3-8-0091', '中通', '3-8-0091'],
    ['【丰巢】请凭【００００１２】取件', '丰巢', '000012'],
    ['【顺丰速运】A1034为您的取件码', '顺丰', 'A1034'],
    ['【圆通】快递到了，凭A-5-001取件', '圆通', 'A-5-001'],
    ['【圆通速递】您的快递取件码为“012345”', '圆通', '012345'],
    ['【京东物流】提货码为：B301A', '京东', 'B301A'],
    ['【中国邮政】快件正在派送，运单号123456789000', '邮政', null],
    ['快递已签收，请联系 138-0000-0000', null, null],
    ['快递柜取件码: 0004', null, '0004'],
  ]) expect(text, '', 'parcel', { courier, pickupCode });
});

test('OTP and banking override signatures and balances', () => {
  expect('【测试银行】验证码：001234，切勿告知他人。', '95588', 'otp');
  expect('【中国移动】您的动态口令为432100，请勿泄露。', '10086', 'otp');
  expect('Your verification code is 000123', '', 'otp');
  expect('【建设银行】充值话费20元，账户余额88.88元', '', 'bank');
  expect('您尾号0000的卡消费话费20元，余额为86.52元', '10086', 'bank');
  expect('您账户余额为120.00元', '95588', 'bank');
});

test('scam indicators produce a short warning and no extracted fields', () => {
  for (const text of ['快递丢失退款，请点击 https://example.invalid/refund',
    '【移动】积分将清零，访问 t.example.invalid/x 兑换', '您的银行账户异常，点击链接解冻',
    '请立即转账到安全账户', '请将验证码告知在线客服', '测试刷单返利']) {
    const { risk } = classify(text);
    assert.match(risk, /^[\p{Script=Han}，、]{1,40}$/u);
    expect(text, '', 'risk', { risk });
  }
  expect('流量限时优惠！回复TD退订', '10086', 'ad');
  expect('请用APP打开', '', 'other');
  expect('明天见。', '', 'other');
  expect(null, null, 'other');
});

test('hide the whole body of sensitive messages even with a missing or stale category', () => {
  for (const category of ['otp', 'bank']) assert.equal(redact('任意正文', category), '[敏感短信已隐藏]');
  for (const text of ['验 证 码 0 0 0 1', '动\u200b态口令 000000', '请将验证码回复给客服',
    '【测试银行】余额为99.9元', '身份证已通过审核', '账号密码为abc', '护照信息',
    '00000000000000000X', 'Your OTP is 0000', 'PIN: 1234', '000000']) {
    assert.equal(redact(text, 'other'), '[敏感短信已隐藏]', text);
  }
});

test('hide pickup codes, waybills, emails, links and phone numbers but retain normal balances', () => {
  const parcel = redact('【中通】运单号ZT123456789，取件码：A-42-0008，电话138 0000 0000', 'parcel');
  assert.match(parcel, /中通/);
  assert.doesNotMatch(parcel, /[a-z\d]/i);
  assert.doesNotMatch(redact('取件码：ABCD，凭码领取'), /ABCD/);
  const bill = redact('话费余额 123.45 元，流量剩余 1.5 GB，联系 +86 138-0000-0000 或 010-00000000。');
  assert.match(bill, /123\.45 元/);
  assert.match(bill, /1\.5 GB/);
  assert.doesNotMatch(bill, /138|0000|010/);
  const safe = redact('查收 mail@example.invalid，见 https://example.invalid/secret123?x=1 或 t.example.invalid/x');
  assert.doesNotMatch(safe, /mail|example|secret|invalid/);
  assert.match(safe, /查收/);
  assert.doesNotMatch(redact('点 https://示例.测试/秘密 了解详情'), /示例|秘密/);
  assert.equal(redact('您尾号0000的手机话费余额0.99元'), '您尾号[已隐藏]的手机话费余额0.99元');
  assert.equal(redact(null), '');
});

test('hide personal senders, leave service numbers readable', () => {
  for (const from of ['+86 138 0000 0000', '１３８００００００００', '138-0000-0000', '+1 (000) 000-0000']) {
    assert.doesNotMatch(maskSender(from), /\d/);
  }
  assert.equal(maskSender('10010'), '10010');
  assert.equal(maskSender('95588'), '95588');
  assert.equal(maskSender(null), '');
});
