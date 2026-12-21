const api = require('../../utils/api')
const ui = require('../../utils/ui')

Component({
  options: { addGlobalClass: true },
  data: { wechat: '', revision: -1, failed: false },
  lifetimes: {
    attached() { this.refresh() },
    detached() { this.hidden = true }
  },
  pageLifetimes: {
    hide() { this.hidden = true },
    show() {
      if (!this.hidden) return
      this.hidden = false
      this.refresh()
    }
  },
  methods: {
    receive(contact) {
      if (this.hidden || contact.revision < this.data.revision) return
      this.setData({ wechat: contact.wechat, revision: contact.revision, failed: false })
    },
    async refresh() {
      const request = this.request = (this.request || 0) + 1
      const revision = this.data.revision
      this.setData({ wechat: '', failed: false })
      try {
        const contact = await api.call('operatorContact')
        if (request === this.request) this.receive(contact)
      } catch {
        if (!this.hidden && request === this.request && revision === this.data.revision && !this.data.wechat)
          this.setData({ failed: true })
      }
    },
    async copyWechat() {
      if (!this.data.wechat || this.copying) return
      this.copying = true
      try {
        // 复制前复核，防止管理员刚换号或撤下时复制到旧号。
        this.receive(await api.call('operatorContact'))
        if (this.hidden) return
        if (!this.data.wechat) return ui.toast('运营微信已撤下，请使用意见反馈')
        wx.setClipboardData({ data: this.data.wechat, fail: () => ui.toast('请长按微信号复制') })
      } catch {
        ui.toast('暂时无法核对微信号，请稍后重试')
      } finally { this.copying = false }
    }
  }
})
