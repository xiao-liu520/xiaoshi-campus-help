const { createHmac, randomBytes } = require('node:crypto')
const { HelpError } = require('./service')

const MINUTE = 60000
const VALID = 5 * MINUTE
const expired = '请重新获取短信验证码'
const unavailable = '短信验证暂不可用，请稍后再试'
const table = 'sms'
const record = 'verification'

function mobile(phone) {
  if (typeof phone !== 'string' || !/^1[3-9]\d{9}$/.test(phone))
    throw new HelpError('请输入中国大陆的 11 位手机号')
}

// SDK 只在云端发送和核验时载入。禁止自动重发，短信内容和验证码均由号码认证服务管理。
function aliyun(env, sdk = require('@alicloud/dypnsapi20170525')) {
  const client = new sdk.default({
    endpoint: 'dypnsapi.aliyuncs.com',
    accessKeyId: env.PNVS_KEY_ID,
    accessKeySecret: env.PNVS_KEY_SECRET
  })
  // 为数据库事务和返回结果留出时间。
  const runtime = { autoretry: false, maxAttempts: 1, connectTimeout: 700, readTimeout: 1250 }
  async function request(call) {
    let body
    try { body = (await call()).body } catch (error) {
      // SDK 异常可能携带请求参数，不能传给日志或客户端。
      body = { code: error.code }
    }
    if (body?.code === 'BUSINESS_LIMIT_CONTROL') throw new HelpError('该号码今日发送次数已达上限，请明天再试')
    if (body?.code === 'FREQUENCY_FAIL') throw new HelpError('发送过于频繁，请稍后再试')
    if (body?.success !== true || body.code !== 'OK') throw new HelpError(unavailable)
    return body.model
  }
  return {
    async send(phoneNumber, outId) {
      const input = new sdk.SendSmsVerifyCodeRequest({
        phoneNumber, countryCode: '86', outId, signName: env.PNVS_SIGN_NAME, templateCode: env.PNVS_TEMPLATE_CODE,
        templateParam: JSON.stringify({ code: '##code##', min: '5' }),
        codeType: 1, codeLength: 6, validTime: VALID / 1000, interval: 60,
        duplicatePolicy: 1, returnVerifyCode: false, autoRetry: 0
      })
      await request(() => client.sendSmsVerifyCodeWithOptions(input, runtime))
    },
    async check(phoneNumber, verifyCode, outId) {
      const input = new sdk.CheckSmsVerifyCodeRequest({ countryCode: '86', phoneNumber, verifyCode, outId })
      const result = await request(() => client.checkSmsVerifyCodeWithOptions(input, runtime))
      return result?.verifyResult === 'PASS' && (!result.outId || result.outId === outId)
    }
  }
}

function smsService(db, env, now = Date.now, provider = aliyun) {
  const limit = Number(env.SMS_MAX_SENDS)
  if (!env.PNVS_KEY_ID || !env.PNVS_KEY_SECRET || !env.PNVS_SIGN_NAME || !env.PNVS_TEMPLATE_CODE || !Number.isSafeInteger(limit) || limit < 1) return null
  const tag = value => createHmac('sha256', env.PNVS_KEY_SECRET).update('sms:' + value).digest('hex').slice(0, 32)
  const owner = uid => tag('user:' + uid)
  const number = phone => tag('phone:' + phone)
  // 独立绑定索引不会随限流窗口清除。密钥发生变化时暂停新绑定，防止产生第二套索引。
  const binding = value => createHmac('sha256', env.PHONE_BIND_KEY || env.PNVS_KEY_SECRET)
    .update('unique:v1:' + value).digest('hex').slice(0, 32)
  const stamp = binding('version')
  async function available(tx, row, phone) {
    if (row.bindingVersion && row.bindingVersion !== stamp) throw new HelpError('手机号绑定维护中，请联系运营方')
    const id = binding(phone)
    if (await tx.get(table, id)) throw new HelpError('此号码已绑定，请使用原微信账号或联系运营方')
    return id
  }
  function current(row, user, target) {
    const item = row?.recent.find(r => r.user === user && r.target === target && r.active)
    if (!item || now() >= item.at + VALID) throw new HelpError(expired)
    return item
  }
  return {
    limit,
    async send(uid, phone) {
      mobile(phone)
      const user = owner(uid), target = number(phone)
      const requestId = randomBytes(12).toString('hex')
      // 先原子占用名额，再在事务外发送。超时也保留计数，避免重复扣费。
      await db.atomic(async tx => {
        const row = await tx.get(table, record) || { id: record, total: 0, recent: [] }
        await available(tx, row, phone)
        const at = now()
        row.recent = row.recent.filter(r => at - r.at < 60 * MINUTE)
        const account = row.recent.filter(r => r.user === user)
        const sameNumber = row.recent.filter(r => r.target === target)
        const related = [...account, ...sameNumber]
        if (related.some(r => at - r.at < MINUTE))
          throw new HelpError('请间隔 60 秒再获取验证码')
        if (account.length >= 3 || sameNumber.length >= 3) throw new HelpError('一小时最多获取 3 次，请稍后再试')
        if (row.total >= limit) throw new HelpError('短信额度已用完，请联系运营方')
        for (const r of related) r.active = false
        row.recent.push({ requestId, user, target, at, attempts: 0, active: false })
        row.total++
        await tx.put(table, row)
      })
      await provider(env).send(phone, requestId)
      await db.atomic(async tx => {
        const row = await tx.get(table, record)
        const latest = row.recent.filter(r => r.user === user || r.target === target).pop()
        if (latest?.requestId !== requestId || now() >= latest.at + VALID) throw new HelpError(expired)
        latest.active = true
        await tx.put(table, row)
      })
      return { retryAfter: 60 }
    },
    async check(uid, phone, code) {
      mobile(phone)
      if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new HelpError('请输入 6 位短信验证码')
      const user = owner(uid), target = number(phone)
      const requestId = await db.atomic(async tx => {
        const row = await tx.get(table, record)
        const item = current(row, user, target)
        if (item.attempts >= 5) throw new HelpError('尝试次数已达上限，请重新获取验证码')
        item.attempts++
        await tx.put(table, row)
        return item.requestId
      })
      if (!await provider(env).check(phone, code, requestId))
        throw new HelpError('验证码有误或已过期，请核对最新短信')
      // 与写入 verifiedAt 使用同一事务，避免重发或并发请求重复使用同一次验证。
      return async tx => {
        const row = await tx.get(table, record)
        const item = current(row, user, target)
        if (item.requestId !== requestId) throw new HelpError(expired)
        const id = await available(tx, row, phone)
        row.bindingVersion = stamp
        await tx.put(table, { id, uid, at: now() })
        item.active = false
        await tx.put(table, row)
        return id
      }
    }
  }
}
module.exports = { smsService, aliyun }
