const config = require('./config')
const api = require('./utils/api')
App({
  onLaunch() {
    const fs=wx.getFileSystemManager()
    const dirPath=wx.env.USER_DATA_PATH, started=Date.now()
    // 启动时异步清理上次异常退出的副本，不能删掉本次正在写入的文件。
    fs.readdir({dirPath,success:({files})=>{
      for(const file of files){
        const match=/^mutual-[a-f0-9]{24,28}-([0-9]+)-[0-5][.]jpg$/.exec(file)
        if(match && Number(match[1])<started)fs.unlink({filePath:dirPath+'/'+file,fail:()=>{}})
      }
    },fail:()=>{}})
    if (config.cloudEnv && wx.cloud) wx.cloud.init({ env: config.cloudEnv })
  },
  onShow() {
    this.foreground=true
    this.refreshInbox()
    clearInterval(this.poll)
    this.poll=setInterval(()=>this.refreshInbox(true),20000)
  },
  onHide(){this.foreground=false;clearInterval(this.poll)},
  async refreshInbox(periodic=false){
    if(this.checking || !this.foreground) return
    this.checking=true
    try {
      // 只在展示联系方式时随现有轮询带回更新，不增加轮询或读取其他用户的资料。
      const active=periodic && getCurrentPages().slice(-1)[0]
      const card=active && active.selectComponent?.('#operator-contact')
      const box=await api.call('inbox',card ? {withContact:true} : {})
      const contact=box.contact
      delete box.contact
      const changed=JSON.stringify(this.box)!==JSON.stringify(box)
      this.box=box
      const stack=getCurrentPages(), page=stack[stack.length-1]
      if(contact && page===active) card?.receive?.(contact)
      if (box.closing || box.closedAt) {
        this.initial=''
        this.face=''
        this.repost=null
        const draft=wx.getStorageSync?.('mutual-draft-v1')
        if(draft && (box.closing || !(draft.saved>box.closedAt))) wx.removeStorageSync?.('mutual-draft-v1')
        for(const view of stack) view.accountClosed?.(box)
        page?.selectComponent?.('#brand')?.update()
      }
      page?.getTabBar?.()?.sync?.()
      page?.inboxChanged?.(box,changed)
    } catch {} finally {this.checking=false}
  }
})
