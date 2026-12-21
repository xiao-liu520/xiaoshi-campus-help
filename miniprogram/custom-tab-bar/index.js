const items = [
  { path:'pages/hall/index', label:'大厅', icon:'compass' },
  { path:'pages/workbench/index', label:'互助', icon:'activity' },
  { path:'pages/publish/index', label:'发布', icon:'post' },
  { path:'pages/notice/index', label:'消息', icon:'bell' },
  { path:'pages/profile/index', label:'我的', icon:'user' }
]

Component({
  data: { items, current:'', hidden:false },
  lifetimes: { ready() { this.sync() } },
  pageLifetimes: { show() { this.sync() } },
  methods: {
    sync() {
      const stack = getCurrentPages()
      const page = stack[stack.length-1]
      const box=getApp().box || {}
      const count=(box.chat||0)+(box.system||0)+(box.admin||0)
      if(page?.route) this.setData({current:page.route,count:count>99?'99+':count})
    },
    switchPage(e) {
      const path = e.currentTarget.dataset.path
      if (path !== this.data.current) wx.switchTab({url:'/'+path})
    }
  }
})
