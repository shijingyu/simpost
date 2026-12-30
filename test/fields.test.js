import test from 'node:test'
import assert from 'node:assert/strict'
import { builtins, matches } from '../public/fields.js'

test('提取中英文验证码、前导零、英数混合与全角数字；避开时间和长号码', () => {
  for (const [content, value] of [
    ['【测试】验证码为：007894，5 分钟有效', '007894'], ['手机动态口令【０１２３】', '0123'],
    ['006622是您的登录验证码，切勿泄露', '006622'], ['Your login code is A8B025.', 'A8B025'],
    ['008632 is your verification code.', '008632'], ['OTP: 40000001', '40000001'],
    ['校验码：4502（请于12:34前使用）', '4502'], ['验证码 045908，勿泄露。', '045908'],
  ]) assert.deepEqual(builtins({ content }), [{ label: '验证码', value }], content)
  assert.deepEqual(builtins({content: '123456'}), [{ label: '数字码', value: '123456' }])
  for (const content of ['验证码：13800000000', '明天 18:00 到店，电话 12345678', '验证码将在5分钟内过期', '收到短信 01:28']) {
    assert.deepEqual(builtins({content}), [], content)
  }
})

test('多字段并存，保留单号和取件码分隔符及零余额', () => {
  assert.deepEqual(builtins({content: '运单号 SF00123456；订单编号：AB-7891', pickupCode: '0-3-6001'}), [
    {label: '取件码', value: '0-3-6001'}, {label: '运单号', value: 'SF00123456'}, {label: '订单号', value: 'AB-7891'}])
  assert.deepEqual(builtins({content: '', balance: 0, dataMB: 1536}), [{label: '话费', value: '0.00 元'}, {label: '流量', value: '1.5 GB'}])
})

test('自定义正则使用第一捕获组或整体匹配，去重、禁空和限制返回长度', () => {
  assert.deepEqual(matches(/编号：(\w+)/giu, '编号：001 编号：001 编号：002 编号：003 编号：004'), ['001','002','003'])
  assert.deepEqual(matches(/ab-\d+/giu, '单号 AB-028'), ['AB-028'])
  assert.deepEqual(matches(/(a*)/giu, 'bbb'), [])
  assert.deepEqual(matches(/.+/giu, 'x'.repeat(257)), [])
})
