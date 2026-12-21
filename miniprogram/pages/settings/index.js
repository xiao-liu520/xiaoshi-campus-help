const api=require('../../utils/api')
const ui=require('../../utils/ui')
Page({
  data:{expanded:false,blocks:[],moreBlocks:false,items:[],busy:false,admin:false,error:''},
  onShow(){return ui.run(this,async()=>this.setData(await api.call('preferences')))},
  onHide(){this.setData({expanded:false,blocks:[],moreBlocks:false})},
  toggleBlocks(){
    const expanded=!this.data.expanded
    this.setData({expanded,blocks:[],moreBlocks:false})
    if(expanded) return this.loadBlocks()
  },
  loadBlocks(){
    const previous=this.data.error ? [] : this.data.blocks
    return ui.run(this,async()=>{
      const result=await api.call('blocked',{offset:previous.length})
      if(!this.data.expanded)return
      const list=result.items.map(b=>({...b,initial:b.name.slice(0,1),label:b.title || '暂无关联求助'}))
      this.setData({blocks:previous.concat(list),moreBlocks:result.more})
    })
  },
  showRoom(e){
    const row=this.data.blocks.find(b=>b.key===e.currentTarget.dataset.key)
    if(row?.room && !this.data.busy) ui.open('chat',row.room)
  },
  unblock(e){
    const row=this.data.blocks.find(b=>b.key===e.currentTarget.dataset.key)
    if(!row)return
    return ui.run(this,async()=>{
      if(!await ui.ask('解除拉黑','确定将「'+row.name+'」移出名单？'+(row.title?'关联求助《'+row.title+'》。':'')+'不会自动发送消息。')) return
      await api.call('unblock',{key:row.key})
      this.setData({blocks:this.data.blocks.filter(b=>b.key!==row.key)})
      ui.toast('已解除拉黑')
    })
  },
  async toggle(e){
    const row=this.data.items[e.currentTarget.dataset.index]
    if(!row.id) return
    const off=e.currentTarget.dataset.off
    return ui.run(this,async()=>{
      if(!off) {
        const answer=await new Promise((resolve,reject)=>wx.requestSubscribeMessage({
          tmplIds:[row.id],success:resolve,fail:()=>reject(Error('微信未能打开订阅，请检查服务通知设置'))
        }))
        if(!['accept','acceptWithAudio'].includes(answer[row.id])) return ui.toast('未订阅，仍可查看站内通知')
      }
      this.setData(await api.call('subscribe',{kind:row.kind,template:row.id,enable:!off}))
      ui.toast(off?'已停止此提醒':'已订阅一次')
    })
  },
  mailChange(){
    return ui.run(this,async()=>{
      if(!this.data.mail && !await ui.ask('接收管理待办邮件','将向已配置的运营邮箱发送待办提示，不包含求助正文、私聊或用户资料。')) return
      this.setData(await api.call('subscribe',{kind:'mail',enable:!this.data.mail}))
    })
  },
  openSettings(){wx.openSetting({withSubscriptions:true})}
})
