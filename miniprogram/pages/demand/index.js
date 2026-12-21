const media=require('../../utils/media')
const ui = require('../../utils/ui')
const api = require('../../utils/api')
Page({
  data: { picks: [], task: null, photos: [], busy: false, error: '', sheet: null, loading: true,
    thanks: ['仅标记完成'].concat(ui.gratitude) },
  onLoad({ id }) { this.id = id },
  onShow() { this.load() },
  onUnload(){this.ver++; media.release(this.data.photos)},
  preview(e){media.preview(this.data.photos,e.currentTarget.dataset.index)},
  preferences(){ui.open('settings')},
  hideTask(){ui.hideSheet(this,this.data.task)},
  refresh(){this.photosReady=false;return this.load()},
  subscribeReview(){
    return ui.run(this,async()=>{
      const options=this.data.reviewTemplates||[]
      const ids=options.map(v=>v.id)
      if(!ids.length)return ui.open('settings')
      const reply=await new Promise((resolve,reject)=>wx.requestSubscribeMessage({tmplIds:ids,success:resolve,
        fail:()=>reject(Error('请检查微信服务通知权限'))}))
      let n=0
      for(const item of options) if(['accept','acceptWithAudio'].includes(reply[item.id])){
        await api.call('subscribe',{kind:item.kind,enable:true,template:item.id})
        n++
      }
      this.setData({subscribed:n>0})
      ui.toast(n?'已订阅所选审核提醒':'未订阅，仍可查看站内通知')
    })
  },
  async repost(){
    const t=this.data.task
    if(!await ui.ask('重新编辑求助','将复制文字到发布页，替换当前草稿。照片需重新选择。')) return
    getApp().repost={title:t.title,body:t.body,place:t.place,campus:ui.campuses.indexOf(t.campus),
      category:ui.categories.indexOf(t.category),anonymous:t.anonymous,capacity:t.capacity}
    wx.switchTab({url:'/pages/publish/index'})
  },
  async load() {
    const ver = this.ver = (this.ver || 0) + 1
    let loaded=false
    try {
      const task = ui.task(await api.call('detail', { id: this.id }))
      if (ver !== this.ver) return
      loaded=true
      const active = ['OPEN', 'MATCHED'].includes(task.state)
      // 同一求助的配图不可编辑。返回时先核验可见性，再复用本页已完整加载的文件。
      const reuse=this.photosReady && task.photo && this.data.task?.id===task.id && this.data.photos.length===(task.photoCount||1)
      if(!reuse){this.photosReady=false;media.release(this.data.photos)}
      this.setData({ task, picks: [], active, loading: false, error: '', photos: reuse?this.data.photos:[] })
      if(task.owner && task.state==='REVIEW') api.call('preferences').then(p=>{
        if(this.ver===ver)this.setData({reviewTemplates:p.items.filter(t=>t.id && ['approved','rejected'].includes(t.kind))})
      }).catch(()=>{})
      if (task.photo && !reuse) {
        await media.photos(task,{active:()=>ver===this.ver,onProgress:photos=>this.setData({photos})})
        if(ver===this.ver)this.photosReady=true
      }
    } catch (e) {
      if (ver !== this.ver) return
      // 回到已下架的详情时去掉上次显示的正文和缓存照片。
      this.photosReady=false
      if(!loaded){
        media.release(this.data.photos)
        this.setData({task:null,active:false,photos:[],picks:[],sheet:null})
      }
      if(loaded)this.setData({photos:[]})
      this.setData({ loading: false, error: e.message || '加载失败' })
    }
  },
  chat(e) { ui.open('chat', e.currentTarget.dataset.room) },
  pick(e) {
    const application = e.currentTarget.dataset.application
    const { picks, task } = this.data
    const selected = picks.includes(application) ? picks.filter(x => x !== application) : picks.concat(
      application)
    if (selected.length > task.left) return ui.toast('还可选择 ' + task.left + ' 人')
    this.setData({ picks: selected, 'task.candidates': task.candidates.map(c => ({ ...c, checked: selected
          .includes(c.application) })) })
  },
  selectGroup() {
    const { picks } = this.data
    if (!picks.length) return
    return this.change('select', { id: this.id, applications: picks }, '选中 ' + picks.length + ' 位同学',
      '将分别开启私聊，可以在消息页逐个联系。')
  },
  async action(e) {
    const { op, room, application, name } = e.currentTarget.dataset
    const data = { id: this.id, room: room || '', application: application || '' }
    if (op === 'apply' || op === 'report') {
      return ui.run(this, async () => {
        if (!await api.ready(op === 'apply')) return
        this.pending = { op, data }
        this.setData({ sheet: op === 'apply' ? ui.sheet('我能帮忙', '告诉发布者你能提供哪些帮助（仅对方可见）', 'note',
            150) : ui.sheet('提交举报', '说明需要核实的问题') })
        if(op==='report') this.setData({'sheet.hint':application?'本次会提交被举报的报名留言。涉及私聊时，请在聊天页长按收到的消息举报，可附上前后对话。':'本次会提交求助原文。涉及私聊时，请在聊天页长按收到的消息举报，可附上前后对话。'})
      })
    }
    if (op === 'solve') {
      wx.showActionSheet({
        itemList: this.data.thanks,
        success: ({ tapIndex }) => {
          data.thanks = ui.gratitude[tapIndex - 1] || ''
          this.change(op, data, '确认完成', '将结束与' + name + '的本次互助，聊天记录可继续查看。')
        }
      })
      return
    }
    const confirm = {
      select: ['选择 ' + name, '选中后即可单独私聊，其他同学看不到你们的聊天。'],
      withdraw: ['撤回报名', '撤回后可在招募期间重新报名。'],
      rematch: ['结束这次对接', '本次会话将转为只读。仍在招募期内且未停止招募时，可另选同学。'],
      end: this.data.task.state === 'REVIEW'
        ? ['撤回求助', '撤回后将停止审核，这条求助不会公开。']
        : ['停止招募', '停止后不再接受报名和补位，已选中的同学仍可继续沟通。']
    } [op]
    return this.change(op, data, confirm[0], confirm[1])
  },
  change(op, data, title, content) {
    return ui.run(this, async () => {
      if (title && !await ui.ask(title, content)) return
      const result = await api.call(op, data)
      this.closeSheet()
      if (result.room) { ui.open('chat', result.room); return }
      if (op==='apply') ui.toast('报名已提交，请留意入选通知')
      if (op === 'select') ui.toast('已开启独立私聊')
      if (op === 'report') { ui.toast('已提交，处理结果会发至通知'); return }
      if (op === 'withdraw' || (op === 'rematch' && !this.data.task.owner)) {
        wx.switchTab({ url: '/pages/workbench/index' });
        return
      }
      await this.load()
    })
  },
  closeSheet: ui.closeSheet,
  submit(e) {
    const { op, data } = this.pending
    if(op==='hideTask')return ui.confirmHide(this,e.detail.reason)
    return this.change(op, { ...data, ...e.detail })
  }
})
