const api = require('../../utils/api')
const ui = require('../../utils/ui')
Page({
  data: { messages: [], draft: '', busy: false, loading: true, canSend: false, keyboard: 0, anchor: '',
    sheet: null, error: '', more: false },
  onLoad({ id, supplement }) {
    this.id = id
    this.requested=supplement
    this.onKeyboard = ({ height }) => this.setData({ keyboard: Math.max(height, 0) })
    wx.onKeyboardHeightChange(this.onKeyboard)
  },
  onShow() {
    this.load().then(()=>{
      if(!this.requested || this.data.error)return
      const message=this.requested
      this.requested=''
      return this.prepare(message,true)
    })
    this.timer = setInterval(() => { if (!this.data.busy && !this.loading && this.data.active) this
      .load() }, 8000)
  },
  accountClosed(){
    clearInterval(this.timer)
    this.rev=(this.rev||0)+1
    this.closeSheet()
    this.setData({messages:[],active:false,canSend:false,name:'',draft:'',title:'',error:'账号已停止使用'})
  },
  onHide() { clearInterval(this.timer);
    this.rev = (this.rev || 0) + 1;
    this.loading = false },
  onUnload() { this.onHide();
    wx.offKeyboardHeightChange(this.onKeyboard) },
  async load(older = false) {
    const ver = this.rev = (this.rev || 0) + 1
    this.loading = true
    const first = this.data.messages[0]
    try {
      const result = await api.call('thread', { room: this.id, before: older ? first?.seq : 0 })
      if (this.rev !== ver) return
      const { items, more, name, title, ask, active, blocked, canSend } = result
      const batch = items.map(m => ({ ...m, time: ui.date(m.at,true) }))
      const previous = this.data.messages
      const last = previous[previous.length - 1]
      const gap = !older && last && batch.length && batch[0].seq > last.seq + 1
      const joined = older ? batch.concat(previous) : gap || result.retired ? batch : previous.concat(batch.filter(m => !
        last || m.seq > last.seq))
      const tail = joined[joined.length - 1]
      const anchor = older && first ? 'm' + first.id : tail && tail.id !== last?.id && this.follow !==
        false ? 'm' + tail.id : ''
      if(!older && typeof getApp==='function' && getApp()?.box?.chat && (!last || last.id!==tail?.id)) getApp().refreshInbox?.()
      this.setData({
        name, face:result.face||'', retired:!!result.retired, title, ask, active, blocked, canSend,
        messages: joined,
        loading: false,
        error: '',
        anchor,
        more: older || !first || gap || result.retired ? more : this.data.more
      })
    } catch (e) { if (this.rev === ver) this.setData({ loading: false, error: e.message || '读取失败',
        canSend: false }) } finally { if (this.rev === ver) this.loading = false }
  },
  older() { if (!this.loading && !this.data.busy) return this.load(true) },
  retry() { return this.load() },
  scrolled(e) { if (e.detail.scrollTop < (this.top || 0) - 6) this.follow = false;
    this.top = e.detail.scrollTop },
  bottom() { this.follow = true },
  input(e) { this.edit = (this.edit || 0) + 1;
    this.setData({ draft: e.detail.value }) },
  send() {
    const body = this.data.draft.trim(),
      edit = this.edit
    if (!body || !this.data.canSend) return
    return ui.run(this, async () => {
      await api.call('send', { room: this.id, body })
      if (this.edit === edit) this.setData({ draft: '' })
      this.follow = true
      await this.load()
    })
  },
  block() {
    return ui.run(this, async () => {
      const on = !this.data.blocked
      if (!await ui.ask(on ? '拉黑这位同学' : '解除拉黑', on ? '双方将不能再发消息，现有互助仍保留。可在这里或「我的 → 通知与隐私 → 已拉黑的人」解除。' :
          '若对方也允许联系，进行中的互助可继续沟通。')) return
      await api.call('block', { room: this.id, on });
      await this.load()
    })
  },
  report(e) {
    if (e.currentTarget.dataset.mine) return
    return this.prepare(e.currentTarget.dataset.id)
  },
  prepare(message,requested=false) {
    return ui.run(this,async()=>{
      const data=await api.call('prepareReport',{message})
      if(requested && !data.supplement) throw Error('补充请求已失效')
      this.message=message
      this.proof=data
      const sheet=data.supplement?{title:'补充对话证据',fields:[],submit:'确认补充'}:ui.sheet('举报消息','请说明需要核实的问题')
      sheet.transcript=data.items.map(m=>({...m,time:ui.date(m.at,true)}))
      sheet.supplement=data.supplement
      sheet.hint=data.supplement?'下列片段将附到原举报。取消不会影响原举报。':
        '默认仅提交被举报的原话。可选附带前后各最多 3 条消息，供管理员核对。'
      if(!data.supplement && data.items.length>1) sheet.fields.unshift({
        key:'scope',type:'select',label:'提供给管理员的内容',value:'single',
        options:[{value:'single',label:'仅这条原话'},{value:'context',label:'附上前后对话（共 '+data.items.length+' 条）'}]
      })
      this.setData({sheet})
    })
  },
  closeSheet() { this.proof=null;this.message='';ui.closeSheet.call(this) },
  submit(e) {
    return ui.run(this, async () => {
      const {supplement,token,through,items}=this.proof
      const attach=supplement || e.detail.scope==='context'
      if(attach && !await ui.ask('确认提供这 '+items.length+' 条消息？','仅用于处理本次举报。管理员查看对话会留痕，结案后移除附加片段。'))return
      await api.call(supplement?'supplementReport':'report',
        {message:this.message,reason:e.detail.reason||'',...(attach?{attach:true,token,through}:{})})
      this.closeSheet()
      ui.toast('已提交，请留意站内通知')
    })
  }
})
