const config = require('../../config')
const { policy } = require('../../utils/options')
Page({
  data: { config, policy },
  privacy() { wx.openPrivacyContract({ fail: () => wx.showToast({ title: '暂无法查看，请联系运营方',
        icon: 'none' }) }) }
})
