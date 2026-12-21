const api = require('../../utils/api')
const ui = require('../../utils/ui')
Page({
  data: {
    name: '', bio: '', agreed: false, privacy: false, existing: false, verify: false,
    loading: true, busy: false, error: '', phone: '', code: '', smsConsent: false,
    smsAvailable: false, smsPaused: false, countdown: 0, sent: false
  },
  onLoad({ verify } = {}) {
    this.requested = verify === '1'
    return this.load()
  },
  load() {
    return ui.run(this, async () => {
      const { user, smsAvailable, closing } = await api.call('session')
      if(closing) throw Error('注销正在办理，暂时无法登录')
      const needsPhone = this.requested && !user?.verified
      const verify = needsPhone && !!smsAvailable
      this.setData({ existing: !!user, legacy: !!user?.legacy, renew: !!user && user.policy !== ui.policy, name: user?.name || '', bio: user?.bio || '',
        verify, smsAvailable: !!smsAvailable, smsPaused: needsPhone && !smsAvailable, loading: false })
      if (verify && wx.getPrivacySetting) {
        this.setData({ privacy: true })
        wx.getPrivacySetting({ success: r => this.setData({ privacy: r.needAuthorization }) })
      }
      wx.setNavigationBarTitle?.({ title: needsPhone ? '参与互助' : user ? '编辑个人资料' : '微信登录' })
    })
  },
  field: ui.field,
  phoneInput(e) {
    const phone = e.detail.value
    if (phone !== this.data.phone) this.setData({ phone, code: '', sent: false, error: '' })
  },
  onShow() { this.tick() },
  onHide() { clearTimeout(this.timer) },
  onUnload() { this.closed = true; clearTimeout(this.timer) },
  tick() {
    clearTimeout(this.timer)
    if (!this.retryAt || this.closed) return
    const countdown = Math.max(0, Math.ceil((this.retryAt - Date.now()) / 1000))
    this.setData({ countdown })
    if (countdown) this.timer = setTimeout(() => this.tick(), 1000)
  },
  agree(e) { this.setData({ agreed: e.detail.value.length === 1 }) },
  allowSms(e) { this.setData({ smsConsent: e.detail.value.length === 1 }) },
  policy() { ui.open('policy') },
  privacy() { wx.openPrivacyContract({ fail: () => ui.toast('暂时无法打开微信隐私保护指引') }) },
  accepted() { this.setData({ privacy: false }) },
  smsDetails() {
    const { agreed, privacy, smsConsent, smsAvailable, phone } = this.data
    if (!smsAvailable) throw Error('短信验证暂未启用')
    if (!agreed || !smsConsent || privacy) throw Error('请先阅读并同意隐私指引与短信验证用途')
    if (!/^1[3-9]\d{9}$/.test(phone)) throw Error('请输入中国大陆的 11 位手机号')
    return { phone, smsConsent, policy: ui.policy }
  },
  sendSms() {
    if (this.data.countdown || !this.data.verify) return
    return ui.run(this, async () => {
      const { retryAfter } = await api.call('sendSms', this.smsDetails())
      if (this.closed) return
      this.setData({ sent: true, code: '' })
      this.retryAt = Date.now() + retryAfter * 1000
      this.tick()
      ui.toast('验证码已发送，5 分钟内有效')
    })
  },
  save() {
    return ui.run(this, async () => {
      const { name, bio, agreed, existing, verify, code } = this.data
      if (!agreed || name.trim().length < 2) throw Error('请填写昵称并阅读用户协议')
      const profile = existing && verify ? {} : { name, bio, policy: ui.policy }
      if (verify) {
        Object.assign(profile, this.smsDetails())
        if (!/^\d{6}$/.test(code)) throw Error('请输入 6 位短信验证码')
        profile.code = code
      }
      await api.call(verify ? 'register' : existing ? 'edit' : 'login', profile)
      if (verify) {
        this.setData({ phone: '', code: '' })
        ui.toast('验证完成，请继续刚才的操作')
      }
      wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/profile/index' }) })
    })
  }
})
