const api = require('./api')
const options = require('./options')
const tones = ['errand','study','parcel','borrow','team','help','activity','other']
const statuses = { OPEN: '征集中', MATCHED: '互助中', REVIEW: '审核中', SOLVED: '已解决', CLOSED: '已关闭', REJECTED: '未通过',
  EXPIRED:'已截止', WITHDRAWN:'已撤回', HIDDEN:'已下架' }

function date(n, short = false) {
  if (typeof n === 'string' && /^\d+$/.test(n)) n = Number(n)
  if (!Number.isFinite(n) || n <= 0) return ''
  const value = new Date(n + 28800000)
  return Number.isFinite(value.getTime()) ? value.toISOString().slice(short ? 5 : 0, 16).replace('T', ' ') : ''
}

function task(t) {
  return {
    ...t,
    status: t.hidden ? '已下架' : statuses[t.state],
    deadline: date(t.until, true) || '时间待核实',
    left: t.capacity - t.filled,
    tone: tones[options.categories.indexOf(t.category)],
    color: 't-' + tones[options.categories.indexOf(t.category)],
    initial: t.ownerName.slice(0,1),
    time: date(t.created, true) || '暂无时间',
    tilt: ((parseInt(t.id.slice(-4),16) % 13) - 6) / 16,
    pin: parseInt(t.id.slice(-4),16) % 3 === 0
  }
}

function toast(title) { wx.showToast({ title, icon: 'none', duration: 2000 }) }

function ask(title, content) {
  return new Promise(resolve => wx.showModal({ title, content, confirmColor: '#b8432f', success: r => resolve(
      r.confirm), fail: () => resolve(false) }))
}

function open(page, id) {
  wx.navigateTo({ url: '/pages/' + page + '/index' + (id ? '?id=' + encodeURIComponent(id) : '') })
}

function field(e) { this.setData({
    [e.currentTarget.dataset.key]: e.detail.value }) }

function closeSheet() { this.setData({ sheet: null }) }

function sheet(title, label, key = 'reason', maxlength = 400) {
  return { title, fields: [{ key, label, type: 'textarea', maxlength, required: true }], submit: '确认提交' }
}
function hideSheet(page,task) {
  if (!task?.canHide || page.data.busy) return
  const form=sheet('下架求助','下架原因（发布者可见）','reason',200)
  form.hint='《'+task.title+'》将停止招募，相关私聊转为只读。发布者和正在对接的同学将收到通知。'
  form.submit='下一步'
  page.pending={op:'hideTask',data:{id:task.id},title:task.title}
  page.setData({sheet:form})
}
function confirmHide(page, reason) {
  return run(page,async()=>{
    const {id}=page.pending.data
    if(!await ask('确认下架求助？','《'+page.pending.title+'》\n'+reason+'\n\n下架后无法直接恢复。'))return
    await api.call('hideTask',{id,reason,confirm:true})
    closeSheet.call(page)
    toast('求助已下架')
    await page.refresh()
  })
}
async function run(page, fn) {
  if (page.data.busy) return
  page.setData({ busy: true, error: '' })
  try { return await fn() } catch (e) {
    const message = e.message || '连接失败，请稍后再试'
    page.setData({ error: message })
    toast(message)
  } finally { page.setData({ busy: false }) }
}

function showTab(page) {
  const bar = page.getTabBar?.()
  if (bar && page.route) bar.setData({current:page.route})
  if(typeof getApp==='function') getApp().refreshInbox?.()
}

function listPage(defaults, fetch) {
  return {
    data: { items: [], more: false, loading: false, busy: false, error: '', ...defaults },
    onShow() { showTab(this); this.load(true) },
    onReachBottom() { if (this.data.more && !this.data.loading) this.load(false) },
    onPullDownRefresh() { this.load(true).finally(() => wx.stopPullDownRefresh()) },
    refresh() { return this.load(true) },
    tab(e) { this.setData({ tab: e.currentTarget.dataset.tab, items: [] });
      this.load(true) },
    async load(reset) {
      const ver = this.ver = (this.ver || 0) + 1
      const offset = reset ? 0 : this.offset
      this.setData({ loading: true, error: '' })
      try {
        const result = await fetch.call(this, offset)
        if (ver !== this.ver) return
        if (result.overview) this.showOverview(result.overview)
        this.offset = offset + 20
        const patch={more:result.more,loading:false}
        if(reset)patch.items=result.items
        else {
          const start=this.data.items.length
          result.items.forEach((row,i)=>{patch['items['+(start+i)+']']=row})
        }
        this.setData(patch)
      } catch (e) {
        if (this.ver === ver) this.setData({ loading:false, error: e.message || '暂时无法加载' })
      }
    },
    open(e) { open('demand', e.currentTarget.dataset.id) },
    login() { open('auth') },
    field,
    closeSheet
  }
}
async function privateList(action, offset, transform) {
  const session = await api.call('session')
  this.setData({ guest: !session.user, admin: session.admin })
  if (!session.user) return { items: [], more: false }
  const response = await api.call(action, { offset, tab: this.data.tab })
  return { ...response, items: response.items.map(transform) }
}
module.exports = { ...options, tones, showTab, open, field, task, date, toast, ask, sheet, closeSheet, run, listPage,
  privateList, hideSheet, confirmHide }
