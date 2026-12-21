const api = require('../../utils/api')
const ui = require('../../utils/ui')
const campuses = ['全部校区'].concat(ui.campuses)
const categories = ['全部'].concat(ui.categories)
const groups = ['开放中','单人互助','多人互助']
const orders = ['最新发布','即将截止']

function today() {
  const t = new Date(Date.now()+28800000)
  return (t.getUTCMonth()+1)+'月'+t.getUTCDate()+'日 星期'+'日一二三四五六'[t.getUTCDay()]
}

const list = ui.listPage({
  query:'', term:'', campuses, campus:0, category:0, categories,
  campusLabels:campuses.map(name=>name===ui.anyCampus?'只看不限校区':name),
  tones:['grid'].concat(ui.tones), groups, orders, group:0, order:0, expanded:false,
  showTop:false, counts:[], numbers:['—','—','—'], labels:['开放中','进行中','今日新帖'],
  filingNumber:require('../../config').filingNumber
}, async function(offset) {
  const {term,campus,category,group,order} = this.data
  const result = await api.call('hall',{
    q:term, campus:campus ? campuses[campus] : '', category:category ? categories[category] : '',
    size:['','solo','group'][group],sort:order ? 'until' : 'created',offset,overview:offset===0
  })
  return {...result,items:result.items.map(ui.task)}
})

Page({
  ...list,
  onShow() {
    ui.showTab(this)
    const rect = wx.getMenuButtonBoundingClientRect()
    const top = wx.getWindowInfo().statusBarHeight
    this.setData({date:today(),barHeight:top+Math.max(46,rect.height+2*(rect.top-top))})
    if(this.data.query.trim()!==this.data.term)return this.search()
    return this.load(true)
  },
  showOverview(info) {
    this.setData({counts:info.counts,bulletins:info.bulletins||[],numbers:[info.counts[0],info.active,info.fresh]})
    getApp().face = info.face || ''
    getApp().initial = info.initial
    this.selectComponent('#brand')?.update()
  },
  onHide(){clearTimeout(this.debounce)},
  onUnload(){clearTimeout(this.debounce);this.ver++},
  input(e) {
    this.setData({query:e.detail.value})
    clearTimeout(this.debounce)
    this.debounce=setTimeout(()=>this.search(),350)
  },
  search() {
    clearTimeout(this.debounce)
    this.setData({term:this.data.query.trim(),items:[],more:false})
    return this.refresh()
  },
  pick(e) { this.setData({[e.currentTarget.dataset.key]:Number(e.detail.value)});return this.search() },
  toggle(){this.setData({expanded:!this.data.expanded})},
  category(e) { this.setData({category:Number(e.currentTarget.dataset.index)});return this.search() },
  reset(){this.setData({query:'',group:0,order:0,category:0,campus:0,expanded:false});return this.search()},
  publish(){wx.switchTab({url:'/pages/publish/index'})},
  onPageScroll(e){
    const showTop = e.scrollTop > 520
    if (showTop !== this.data.showTop) this.setData({showTop})
  },
  toTop(){wx.pageScrollTo({scrollTop:0,duration:340})}
})
