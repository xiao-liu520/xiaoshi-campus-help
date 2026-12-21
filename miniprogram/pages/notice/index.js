const api=require('../../utils/api')
const ui=require('../../utils/ui')
const base=ui.listPage({tab:'chat',box:{}},function(offset){
  this.fetchTab=this.data.tab
  return ui.privateList.call(this,this.data.tab==='chat'?'rooms':'notices',offset,
    row=>({...row,time:ui.date(row.updated||row.at,true),initial:row.name?.slice(0,1)||''}))
})
Page({
  ...base,
  onShow(){
    const box=getApp().box||{}
    const tab=box.admin?'admin':box.system?'system':box.chat?'chat':this.data.tab==='admin'&&!box.canManage?'chat':this.data.tab
    this.setData({box,tab,items:[]})
    ui.showTab(this)
    return this.load(true)
  },
  inboxChanged(box,changed){
    const old=this.data.box
    this.setData({box})
    if(!changed||this.data.busy)return
    if(box.admin && !old.admin) this.setData({tab:'admin',items:[]})
    else if(box.system && !old.system && !box.admin && !box.chat) this.setData({tab:'system',items:[]})
    if(!this.data.loading || this.data.tab!==this.fetchTab) this.load(true)
  },
  clear(){
    return ui.run(this,async()=>{
      const tab=this.data.tab
      if(!await ui.ask('全部标为已读','仅将当前栏目标为已读，不会处理待办或删除记录。')) return
      for(let n=0;n<30;n++) if(!(await api.call('clearUnread',{tab})).more) break
      await this.refresh()
      getApp().refreshInbox()
    })
  },
  visit(e){
    const row=this.data.items[e.currentTarget.dataset.index]
    return ui.run(this,async()=>{
      if(this.data.tab==='chat') return ui.open('chat',row.id)
      if(!row.read) {
        await api.call('read',{id:row.id})
        this.setData({['items['+e.currentTarget.dataset.index+'].read']:true})
        getApp().refreshInbox()
      }
      if(row.caseId) {
        const source=await api.call('reportOrigin',{id:row.caseId})
        return wx.navigateTo({url:'/pages/chat/index?id='+source.room+'&supplement='+source.message})
      }
      if(row.tab==='avatars') return ui.toast('头像已改为内置款式，无需审核')
      if(row.tab) wx.navigateTo({url:'/pages/admin/index?tab='+row.tab+'&focus='+row.subject})
      else if(row.room)ui.open('chat',row.room)
      else if(row.ask)ui.open('demand',row.ask)
    })
  }
})
