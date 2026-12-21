const ui = require('../../utils/ui')
Page({
  ...ui.listPage({ tab: 'owned' }, function(offset) { return ui.privateList.call(this, 'mine', offset, ui
      .task) }),
  publish() { wx.switchTab({ url: '/pages/publish/index' }) },
  hall() { wx.switchTab({ url: '/pages/hall/index' }) }
})
