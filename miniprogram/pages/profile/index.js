const ui = require('../../utils/ui')
const api = require('../../utils/api')
const config = require('../../config')
Page({
  data: { config, faces: Object.keys(ui.faces).map(key=>({key,name:ui.faces[key]})), choosing:false, picked:'', user: null, id: '', busy: false, admin: false, error: '', sheet: null },
  onShow() {
    ui.showTab(this)
    return this.reloadSession()
  },
  reloadSession(){
    const ver=this.sessionVersion=(this.sessionVersion||0)+1
    return api.call('session',{withClosure:true}).then(session => {
      if(ver!==this.sessionVersion)return
      this.setData({ ...session, choosing:false, suffix: session.id.slice(-5), initial: session.user?.name.slice(0, 1) || '', error: '' })
    }, err => {if(ver===this.sessionVersion)this.setData({ error: err.message })})
  },
  inboxChanged(box){
    this.setData({pending:box.admin})
    if(!!box.closing!==!!this.data.closing || (box.closedAt && box.closedAt!==this.data.closedAt)) this.reloadSession()
  },
  help(){ui.open('help')},
  settings(){ui.open(this.data.user.policy===ui.policy?'settings':'auth')},
  showAvatar(){
    const { user, busy, choosing } = this.data
    if (busy || user?.suspended) return
    if (!user || user.policy !== ui.policy) return this.login()
    this.setData({choosing:!choosing, picked:user.face || '', error:''})
  },
  pickFace(e) {
    if (!this.data.busy) this.setData({picked:e.currentTarget.dataset.face, error:''})
  },
  saveAvatar() {
    return ui.run(this, async () => {
      const {user, picked, choosing} = this.data
      if (!choosing || !user || picked === (user.face || '')) return
      const {face} = await api.call('avatar', picked ? {face:picked, publicConsent:true} : {reset:true})
      this.setData({'user.face':face, choosing:false})
      if(typeof getApp==='function') {
        getApp().face=face
        this.selectComponent?.('#brand')?.update()
      }
      ui.toast(face?'头像已更新':'已恢复昵称首字')
    })
  },
  login() { ui.open('auth') },
  verify() { wx.navigateTo({ url: '/pages/auth/index?verify=1' }) },
  policy() { ui.open('policy') },
  reviewQueue(){
    if(!this.data.admin || !this.data.user || this.data.user.suspended)return
    if(this.data.user.policy!==ui.policy)return ui.open('auth')
    wx.navigateTo({url:'/pages/admin/index?tab=review'})
  },
  admin() { ui.open(this.data.user.policy === ui.policy ? 'admin' : 'auth') },
  toggleId() { this.setData({ reveal: !this.data.reveal }) },
  onHide() { this.setData({ reveal: false }) },
  withdrawClosure(){
    return ui.run(this,async()=>{
      const row=this.data.cancellation
      if(!row?.pending || !await ui.ask('撤回注销申请','撤回后账号将继续保留。'))return
      await api.call('withdrawClosure',{created:row.created})
      this.setData({cancellation:null})
      ui.toast('已撤回注销申请')
    })
  },
  support(e) {
    this.type = e.currentTarget.dataset.type
    const form = ui.sheet(this.type,'请描述遇到的问题')
    if(this.type==='注销申请'){
      form.hint='审核前可撤回。同意后账号将停用，结束对接，清理个人资料、本人消息与求助配图，解除手机号绑定。办结后无法恢复。'
      form.fields[0].label='申请说明（选填，请勿填写证件号）'
      form.fields[0].required=false
      form.submit='申请注销'
    }
    this.getTabBar().setData({ hidden: true })
    this.setData({ sheet: form })
  },
  closeSheet() {
    this.setData({ sheet: null })
    this.getTabBar().setData({ hidden: false })
  },
  submit(e) {
    return ui.run(this, async () => {
      const closing=this.type==='注销申请'
      if(closing && !await ui.ask('提交注销申请？','提交后可在「我的」查看进度。管理员同意前可撤回。'))return
      const reason=(e.detail.reason||'').trim() || (closing?'本人申请注销账号':'')
      await api.call('support', { type: this.type, reason })
      this.closeSheet()
      if(closing) await this.onShow()
      ui.toast(closing?'已提交，可在这里查看进度':'已提交，请留意站内通知')
    })
  }
})
