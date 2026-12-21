const media = require('../../utils/media')
const draftKey='mutual-draft-v1'
const ui = require('../../utils/ui')
const api = require('../../utils/api')

const limits = {
  title: ['求助标题', 3, 36],
  body: ['详细说明', 5, 600],
  place: ['大致地点', 1, 36]
}
function issue(key, value) {
  const [label, min, max] = limits[key]
  const length = value.trim().length
  if (!length) return key === 'place' ? '请填写大致地点，例如图书馆门口' : '请填写' + label
  if (length < min) return label + '还差 ' + (min - length) + ' 个字'
  if (length > max) return label + '最多 ' + max + ' 个字'
  return ''
}
function defaults() {
  const next = ui.date(Date.now() + 24 * 3600000)
  return { saved:0, composing: false, started: false, issues: {}, error: '', title: '', body: '', place: '', capacity: 1, category: 0, campus: 0, day: next.slice(0, 10),
    hour: next.slice(11), photos: [], photoHint:'', anonymous:false }
}
Page({
  data: {
    ...defaults(), categories: ui.categories, campuses: ui.campuses, anyCampus: ui.anyCampus, tones: ui.tones,
    tips: ['顺路带物、搭把手', '答疑、分享学习经验', '寻找失物、归还物品', '临时借用校园用品',
      '运动、学习找伙伴', '问路、了解校园生活', '一起筹备校园活动', '其他需要帮忙的事'],
    examples: ['请帮忙搬两箱书到楼下', '一起复习高数期末考', '寻找遗落在操场的水杯', '借一把测绘用的卷尺',
      '周末校园摄影找搭子', '想了解图书馆自习室预约流程', '招募迎新活动志愿者', '想找人帮忙照顾绿植'],
    counts: Array.from({ length: 30 }, (_, i) => i + 1 + ' 人'), busy: false
  },
  onShow() {
    ui.showTab(this)
    const copy=typeof getApp==='function' && getApp().repost
    if(copy) {
      this.uploads=null
      this.submission=null
      getApp().repost=null
      this.setData({...defaults(),...copy,saved:Date.now(),composing:true,started:true})
    } else if(!this.data.started && wx.getStorageSync) {
      const draft=wx.getStorageSync(draftKey)
      if(draft?.saved>Date.now()-7*86400000) this.setData({...draft,started:true})
      else if(draft) wx.removeStorageSync(draftKey)
    }
    const now = Date.now()
    this.setData({ today: ui.date(now).slice(0, 10), maxDay: ui.date(now + 30 * 86400000).slice(0, 10) })
  },
  chooseType(e) {
    const draft = this.data.started ? {} : defaults()
    this.setData({ ...draft, saved:this.data.saved || Date.now(), category: Number(e.currentTarget.dataset.index), composing: true, started: true, error: '' })
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  changeType() {
    this.setData({ composing: false })
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  back() { wx.switchTab({ url: '/pages/hall/index' }) },
  field(e) {
    const key = e.currentTarget.dataset.key
    const value = e.detail.value
    const patch = {[key]:value, error:''}
    if (this.data.issues[key]) patch['issues.'+key] = issue(key, value)
    this.setData(patch)
  },
  pick(e) { const key = e.currentTarget.dataset.key;
    this.setData({
      [key]: Number(e.detail.value) + (key === 'capacity' ? 1 : 0) }) },
  accountClosed(box){
    if(!this.data.started)return
    if(box.closing || (this.data.saved && !(this.data.saved>box.closedAt))) {
      this.uploads=null
      this.submission=null
      this.setData({...defaults(),saved:0})
    }
  },
  onUnload(){this.onHide()},
  onHide() {
    const {started,title,body,place,capacity,category,campus,day,hour,anonymous}=this.data
    if(started && wx.setStorageSync) {
      if(title||body||place) wx.setStorageSync(draftKey,{title,body,place,capacity,category,campus,day,hour,anonymous,saved:Date.now()})
      else wx.removeStorageSync(draftKey)
    }
  },
  discard() { this.uploads=null;this.submission=null;wx.removeStorageSync(draftKey);this.setData(defaults()) },
  anonymous(e){this.setData({anonymous:e.detail.value})},
  choose(e) {
    const index=e?.currentTarget?.dataset?.index
    return ui.run(this,async()=>{
      const photos=this.data.photos.slice()
      let paths
      try { paths=await media.pick(index==null?6-photos.length:1) }
      catch (error) {
        if (error.code!=='PHOTO_DECLARATION') throw error
        this.setData({photoHint:'微信暂未开放选图'+(error.message.includes('112')?'（112）':'')+'。已填内容会保留，可先发文字或稍后再试。'})
        return
      }
      if(!paths.length) return
      let warning=''
      for(const path of paths.slice(0,index==null?6-photos.length:1)) {
        try {
          const photo=await media.compress(path)
          if(index==null) photos.push(photo)
          else photos[index]=photo
        } catch(e) { warning=e.message||'照片处理失败，请换一张' }
      }
      this.setData({photos, photoHint:warning?'已跳过未能处理的照片。'+warning:''})
      if(warning)ui.toast(warning)
    })
  },
  preview(e){media.preview(this.data.photos,e.currentTarget.dataset.index)},
  remove(e){this.setData({photos:this.data.photos.filter((_,i)=>i!==e.currentTarget.dataset.index)})},
  submit(e) {
    return ui.run(this, async () => {
      // 同步原生表单最终值，保留刚刚在输入法中确认的内容。
      const values = e?.detail?.value
      const fields = {}, issues = {}
      for (const key of Object.keys(limits)) {
        fields[key] = typeof values?.[key] === 'string' ? values[key] : this.data[key]
        const message = issue(key, fields[key])
        if (message) issues[key] = message
      }
      this.setData({...fields, issues})
      const first = Object.keys(issues)[0]
      if (first) {
        const top = wx.getWindowInfo?.().statusBarHeight || 0
        wx.pageScrollTo({selector:'#field-'+first, offsetTop:-(top+64), duration:220})
        return
      }
      const { title, body, capacity, day, hour, place, category, campus, photos, anonymous } = this.data
      const until = Date.parse(day + 'T' + hour + ':00+08:00')
      if (!(until > Date.now())) throw Error('请选择未来的截止时间')
      if (until > Date.now() + 30 * 86400000) throw Error('报名截止时间需在未来 30 天内')
      if (!await api.ready()) return
      const range=ui.campuses[campus]
      if(!range)throw Error('请重新选择发布范围')
      const disclosure='发布范围为「'+range+'」。'+(anonymous?'将隐藏你的公开昵称和头像。入选同学可在私聊看到资料。':'你的昵称、头像、')+
        '求助内容、照片、大致地点和截止时间经审核后可由访客查看。'
      if(!await ui.ask('同意公开并提交审核',disclosure)) return
      const data={ title,body,until,place,capacity,anonymous,publicConsent:true,
        category:ui.categories[category],campus:range,photos:[] }
      // 临时路径和续传进度只留在当前页面，不把图片或标识写进文字草稿。
      if(!this.uploads)this.uploads=new Map()
      let result
      try {
        for(const photo of photos) {
          const label=(data.photos.length+1)+'/'+photos.length
          const saved=this.uploads.get(photo)
          const state=saved && saved.started>Date.now()-55*60000 ? saved : {started:Date.now()}
          this.uploads.set(photo,state)
          try {
            const key=await media.upload(photo,state,pct=>{
              wx.showLoading({title:pct===100?'保存照片 '+label:label+' 上传 '+pct+'%',mask:true})
            },true)
            data.photos.push(key)
          } catch(error) {
            if(/过期|失效|重新选/.test(error.message))this.uploads.delete(photo)
            throw Error('照片 '+label+' · '+error.message)
          }
        }
        const content=JSON.stringify(data)
        if(this.submission?.content!==content)this.submission={content,request:media.token()}
        data.request=this.submission.request
        if(photos.length)wx.showLoading({title:'正在提交求助',mask:true})
        try { result=await api.call('publish', data) }
        catch(error) {
          if(error.transport)throw Error('未确认提交结果，可直接重试或在「互助」查看。'+error.message)
          if(/图片已过期|照片还未上传/.test(error.message))this.uploads=null
          throw error
        }
      } finally { if(photos.length) wx.hideLoading() }
      this.uploads=null
      this.submission=null
      wx.removeStorageSync?.(draftKey)
      this.setData(defaults())
      ui.open('demand', result.id)
    })
  }
})
