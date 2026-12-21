Component({
  data:{ top:0, height:48, right:98, initial:'', face:'' },
  lifetimes:{
    attached(){
      const menu = wx.getMenuButtonBoundingClientRect()
      const info = wx.getWindowInfo()
      const top = info.statusBarHeight
      this.setData({top,height:Math.max(46,menu.height+2*(menu.top-top)),right:info.windowWidth-menu.left+10})
      this.update()
    }
  },
  pageLifetimes:{show(){ this.update() }},
  methods:{
    update(){ this.setData({initial:getApp().initial || '', face:getApp().face || ''}) },
    home(){ wx.switchTab({url:'/pages/hall/index'}) },
    account(){
      if (this.data.initial) wx.switchTab({url:'/pages/profile/index'})
      else wx.navigateTo({url:'/pages/auth/index'})
    }
  }
})
