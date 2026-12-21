const test = require('node:test')
const assert = require('node:assert/strict')
const { fixture } = require('./memory')
const { policy } = require('../cloudfunctions/mutual/options')
const { aliyun, smsService } = require('../cloudfunctions/mutual/sms')

const request = { phone: '13000000001', smsConsent: true, policy }
const form = { ...request, code: '052741', name: '木棉' }
const ledger = f => f.store.get('sms', 'verification')

test('短信签名或模板缺失时不启用短信服务', () => {
  const env = { PNVS_KEY_ID:'test', PNVS_KEY_SECRET:'fixture', SMS_MAX_SENDS:1,
    PNVS_SIGN_NAME:'mock', PNVS_TEMPLATE_CODE:'100001' }
  const db = fixture().store
  for (const key of ['PNVS_SIGN_NAME', 'PNVS_TEMPLATE_CODE']) {
    assert.equal(smsService(db, { ...env, [key]:'' }), null)
  }
  assert.ok(smsService(db, env))
})

test('未同意、模块未配置、无效号码和旧协议都不会发信', async () => {
  const f = fixture({ send: () => assert.fail('unexpected send') })
  assert.equal(smsService(f.store, {}), null)
  for (const input of [{smsConsent: false}, {smsConsent:'yes'}, {policy: 'old'},
    {phone: ['13000000001']}, {phone:'12345'}, {phone:'13000000001,13000000002'}]) {
    await assert.rejects(f.call('木棉', 'sendSms', { ...request, ...input }))
  }
  assert.equal(await ledger(f), undefined)
})

test('发送记录与微信身份、号码绑定，不能越过短信验证或把验证结果给另一个人', async () => {
  const f = fixture()
  await f.call('木棉', 'sendSms', request)
  await assert.rejects(f.call('小白', 'register', { ...form, uid:f.who('木棉') }), /重新获取/)
  await assert.rejects(f.call('木棉', 'register', { ...form, phone:'13000000002' }), /重新获取/)
  await assert.rejects(f.call('木棉', 'register', { ...form, code:52741 }), /6 位/)
  await assert.rejects(f.call('木棉', 'register', { ...form, code:'052740', verifiedAt:1 }), /验证码有误/)
  assert.equal((await f.call('木棉', 'session')).user, null)
  await f.call('木棉', 'register', form)
  const session = await f.call('木棉', 'session')
  assert.equal(session.user.verified, true)
  assert.doesNotMatch(JSON.stringify([await ledger(f), await f.store.get('people', f.who('木棉')), session]),
    /13000000001|"052741"|fixture/)
  assert.equal((await ledger(f)).recent[0].active, false)
  await assert.rejects(f.call('木棉','sendSms',request), /已经验证/)
  await assert.rejects(f.call('木棉','register',form), /已经验证/)
})

test('同一个验证码最多尝试五次，过期后不再请求供应商', async () => {
  let checks = 0
  const f = fixture({ check: async () => { checks++; return false } })
  await f.call('木棉', 'sendSms', request)
  for (let i=0;i<5;i++) await assert.rejects(f.call('木棉','register',form), /验证码有误/)
  await assert.rejects(f.call('木棉','register',form), /次数/)
  f.advance(60000)
  await f.call('木棉','sendSms',request)
  f.advance(300000)
  await assert.rejects(f.call('木棉','register',form), /重新获取/)
  assert.equal(checks, 5)
})

test('同一账号及同一号码各自限速，过期记录随下次发送清理', async () => {
  const f = fixture()
  await f.call('木棉','sendSms',request)
  await assert.rejects(f.call('小白','sendSms',request), /60 秒/)
  await assert.rejects(f.call('木棉','sendSms',{ ...request,phone:'13000000003' }), /60 秒/)
  for (let i=0;i<2;i++) {
    f.advance(60000)
    await f.call('木棉','sendSms',request)
  }
  f.advance(60000)
  await assert.rejects(f.call('小白','sendSms',request), /一小时/)
  await assert.rejects(f.call('木棉','sendSms',{ ...request,phone:'13000000003' }), /一小时/)
  f.advance(3600000)
  await f.call('小白','sendSms',request)
  assert.equal((await ledger(f)).recent.length, 1)
  assert.equal((await ledger(f)).total, 4)
})

test('多个账号并发抢最后一个发送名额时只调用一次发送', async () => {
  let calls = 0
  const f = fixture({ limit:1, send:async () => { calls++ } })
  const result = await Promise.allSettled(['木棉','小白','小周'].map((name,i) =>
    f.call(name,'sendSms',{ ...request, phone:'1300000000'+i })))
  assert.equal(result.filter(x=>x.status==='fulfilled').length,1)
  assert.equal(calls,1)
  f.advance(3600000)
  await assert.rejects(f.call('木棉','sendSms',request), /额度/)
})

test('100 次额度由全项目共用，跨月仍拦截第 101 次，最后一条仍可核验', async () => {
  let calls = 0
  const f = fixture({ limit: '100', send: async () => { calls++ } })
  const input = i => ({ ...request, phone: '130' + String(i).padStart(8, '0') })
  for (let i = 1; i <= 100; i++) await f.call('成员' + i, 'sendSms', input(i))
  await assert.rejects(f.call('成员101', 'sendSms', input(101)), /额度/)
  await f.call('成员100', 'register', { ...form, ...input(100) })
  assert.equal((await f.call('成员100', 'session')).user.verified, true)
  f.advance(32 * 24 * 3600000)
  await assert.rejects(f.call('成员101', 'sendSms', input(101)), /额度/)
  assert.equal((await ledger(f)).total, 100)
  assert.equal(calls, 100)
})

test('发信超时不自动重试、不开放核验，也不退回可能已经计费的名额', async () => {
  const f = fixture({ limit:1, send:async () => { throw Error('timeout') } })
  await assert.rejects(f.call('木棉','sendSms',request), /timeout/)
  await assert.rejects(f.call('木棉','register',form), /重新获取/)
  f.advance(60000)
  await assert.rejects(f.call('木棉','sendSms',request), /额度/)
})

test('旧验证回执迟到，不能覆盖新发起的验证', async () => {
  let release, entered
  const waiting = new Promise(resolve => { entered = resolve })
  const f = fixture({ check: () => new Promise(resolve => { release = resolve; entered() }) })
  await f.call('木棉','sendSms',request)
  const late = f.call('木棉','register',form)
  await waiting
  f.advance(61000)
  await f.call('小周','sendSms',request)
  release(true)
  await assert.rejects(late, /重新获取/)
  assert.equal((await f.call('木棉','session')).user,null)
})

test('短信接口返回成功仍要检查 PASS，错误信息不能泄露号码、验证码或密钥', async () => {
  class Request { constructor(input) { Object.assign(this, input) } }
  let status = 'UNKNOWN'
  class Local {
    async sendSmsVerifyCodeWithOptions(data,runtime) {
      if (status === 'limit') throw Object.assign(Error(form.phone), { code:'BUSINESS_LIMIT_CONTROL' })
      if (status === 'frequent') return {body:{code:'FREQUENCY_FAIL',success:false}}
      assert.equal(data.phoneNumber,form.phone)
      assert.equal(data.codeLength,6)
      assert.equal(data.signName,'mock')
      assert.equal(data.templateCode,'100001')
      assert.equal(data.returnVerifyCode,false)
      assert.equal(data.autoRetry,0)
      assert.equal(data.validTime,300)
      assert.equal(runtime.autoretry,false)
      assert.ok(runtime.connectTimeout + runtime.readTimeout <= 2000)
      assert.deepEqual(JSON.parse(data.templateParam), {code:'##code##',min:'5'})
      return {body:{code:'OK',success:true}}
    }
    async checkSmsVerifyCodeWithOptions(input,runtime) {
      assert.ok(runtime.connectTimeout + runtime.readTimeout <= 2000)
      assert.equal(runtime.autoretry,false)
      if (status === 'error') throw Error(form.phone+' '+form.code+' secret')
      return {body:{code:'OK',success:true,model:{verifyResult:status,outId:'one'}}}
    }
  }
  const p = aliyun({PNVS_SIGN_NAME:'mock',PNVS_TEMPLATE_CODE:'100001'}, {default:Local,SendSmsVerifyCodeRequest:Request,CheckSmsVerifyCodeRequest:Request})
  await p.send(form.phone,'one')
  assert.equal(await p.check(form.phone,form.code,'one'),false)
  status = 'PASS'
  assert.equal(await p.check(form.phone,form.code,'two'),false)
  assert.equal(await p.check(form.phone,form.code,'one'),true)
  status = 'error'
  await assert.rejects(p.check(form.phone,form.code,'one'), {message:'短信验证暂不可用，请稍后再试'})
  status = 'limit'
  await assert.rejects(p.send(form.phone,'one'), {message:'该号码今日发送次数已达上限，请明天再试'})
  status = 'frequent'
  await assert.rejects(p.send(form.phone,'one'), {message:'发送过于频繁，请稍后再试'})
})

test('同号跨微信、限流窗口清空后仍不可重复绑定，不消耗名额', async () => {
  const f = fixture()
  await f.call('木棉','sendSms',request)
  await f.call('木棉','register',form)
  f.advance(86400000)
  await f.call('他人','sendSms',{...request, phone:'13000000088'})
  await assert.rejects(f.call('小白','sendSms',request),/已绑定/)
  assert.equal((await ledger(f)).total, 2)
  const u = await f.store.get('people', f.who('木棉'))
  assert.equal((await f.store.get('sms', u.phoneBinding)).uid, u.id)
  assert.doesNotMatch(JSON.stringify(await f.call('木棉','session')), /phoneBinding/)
})
test('旧验证记录保留资料，重新核验后才能继续参与', async () => {
  const f = fixture()
  await f.call('木棉','login',{name:'木棉',policy})
  const u = await f.store.get('people',f.who('木棉'))
  await f.store.put('people',{...u,verifiedAt:10,helped:7})
  assert.equal((await f.call('木棉','session')).user.legacy,true)
  await assert.rejects(f.call('木棉','publish',{}),/手机号/)
  await f.call('木棉','sendSms',request)
  await f.call('木棉','register',form)
  assert.equal((await f.call('木棉','session')).user.helped,7)
})
