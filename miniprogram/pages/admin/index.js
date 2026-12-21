const ui=require('../../utils/ui')
const api=require('../../utils/api')
const media=require('../../utils/media')
const sections={dashboard:'概览',review:'求助审核',tickets:'待处理',people:'用户',history:'所有求助',boards:'公告',resolved:'处理记录',logbook:'操作日志',suspended:'已暂停',contact:'运营微信'}
// 微信开发者工具的部分编译版本未打包数组展开所需的 SWC 模块。
const campusList=['所有校区'].concat(ui.campuses),categoryList=['所有分类'].concat(ui.categories)
const filters={
  people:{'':'全部用户',admin:'管理员',verified:'已绑定手机号',normal:'正常',paused:'已暂停'},
  history:{'':'所有状态',REVIEW:'待审核',OPEN:'招募中',MATCHED:'互助中',SOLVED:'已解决',EXPIRED:'已截止',CLOSED:'已关闭',WITHDRAWN:'已撤回',REJECTED:'已退回',HIDDEN:'已下架'}
}
const metrics=[
  ['pending','待审求助','review'],['reports','待处理举报','tickets'],['feedback','反馈与申诉','tickets'],['closing','注销申请','tickets'],
  ['total','注册人数','people'],['fresh','今日新增'],['verified','已绑定手机','people'],['suspended','已暂停','suspended'],
  ['active','今日活跃'],['weekly','七日活跃'],['posted','今日发布'],['asks','累计求助','history'],
  ['running','进行中'],['solved','已解决'],['rate','解决率'],['available','剩余短信']
]
function chart(data,key){
  const max=data.trend.reduce((top,t)=>Math.max(top,t[key]),1)
  const step=100/Math.max(1,data.trend.length-1)
  const points=data.trend.map((t,i)=>({date:t.date,n:t[key],x:i*step,y:100-t[key]*100/max}))
  return {max,points:points.map((t,i)=>{
    const next=points[i+1]
    if(!next)return t
    const dy=(next.y-t.y)/3
    return {...t,width:Math.sqrt(step*step+dy*dy),angle:Math.atan2(dy,step)*180/Math.PI}
  })}
}
function distribution(list){
  const max=list.reduce((top,x)=>Math.max(top,x.n),1)
  return list.map(x=>({...x,width:100*x.n/max}))
}
const base=ui.listPage({tab:'review',sheet:null,contact:null,sections:Object.keys(sections).map(key=>({key,name:sections[key]})),
  days:7,series:'active',campusList,categoryList,campus:0,category:0,filter:0,filters:[],q:'',date:'',focus:''},
  async function(offset){
    const {tab,days,series,focus,q,category,campus,date,filter,closures}=this.data
    if(tab==='contact'){
      const ver=this.ver
      const contact=await api.call('adminContact')
      if(this.ver===ver && this.data.tab===tab) this.setData({contact})
      return {items:[],more:false}
    }
    if(tab==='dashboard'){
      const ver=this.ver
      const report=await api.call('dashboard',{days})
      if(this.data.days===days && this.data.tab===tab && ver===this.ver){
        this.report=report
        this.setData({metrics:metrics.map(([k,name,to])=>({key:k,name,to:to||'',n:report[k]})),
          chart:chart(report,series),used:report.used,campuses:distribution(report.campuses),categories:distribution(report.categories)})
      }
      return {items:[],more:false}
    }
    const action=['incidents','people','history','logbook','boards'].includes(tab)?tab:'queue'
    const result=await api.call(action,{tab,offset,focus,closures:tab==='tickets' && !!closures,id:tab==='incidents'?this.data.person:'',q,filter:Object.keys(filters[tab]||{})[filter]||'',
      category:category?categoryList[category]:'',campus:campus?campusList[campus]:'',since:date?Date.parse(date+'T00:00:00+08:00'):0})
    return {...result,items:result.items.map(t=>{
      if(tab==='review'||tab==='history')return {...ui.task(t),reviewed:t.reviewedAt?ui.date(t.reviewedAt):''}
      if(tab==='boards') return {...t,when:ui.date(t.start)+' 至 '+ui.date(t.end),status:!t.live?'已撤下':t.end<=Date.now()?'已结束':t.start>Date.now()?'定时展示':'展示中'}
      if(tab==='suspended') return {...t,time:ui.date(t.suspendedAt)}
      return {...t,messageTime:ui.date(t.messageAt),time:ui.date(t.at||t.handledAt||t.created)||'暂无时间',last:ui.date(t.lastActive)||'暂无记录'}
    })}
  })
Page({
  ...base,
  onLoad({tab,focus}={}){this.switchTo(['review','tickets'].includes(tab)?tab:'dashboard',focus||'')},
  onShow(){
    ui.showTab(this)
    if(this.viewer && Date.now()-this.viewer<120000){this.viewer=0;return}
    return this.refresh()
  },
  onPullDownRefresh(){return this.refresh().finally(()=>wx.stopPullDownRefresh())},
  release(){
    this.photoRev=(this.photoRev||0)+1
    this.decoded=new Set()
    this.viewer=0
    for(const row of this.data.items)media.release(row.preview)
  },
  onHide(){
    this.proofRev=(this.proofRev||0)+1
    this.setData({evidenceId:'',evidence:[]})
    if(this.data.tab==='review' && !this.viewer){
      this.ver++
      this.release()
      this.setData({items:[],more:false})
    }
  },
  onUnload(){this.ver++;this.proofRev=(this.proofRev||0)+1;this.release()},
  refresh(){
    this.release()
    const patch={evidenceId:'',evidence:[]}
    if(this.data.tab==='review')Object.assign(patch,{items:[],more:false})
    this.setData(patch)
    return this.load(true)
  },
  switchTo(tab,focus=''){
    this.release()
    this.setData({evidenceId:'',evidence:[],tab,focus,contact:null,closures:false,items:[],more:false,person:'',q:'',date:'',campus:0,category:0,filter:0,filters:Object.values(filters[tab]||{})})
  },
  tab(e){
    const tab=e.currentTarget.dataset.tab
    if(!tab||this.data.busy)return
    this.switchTo(tab)
    if(e.currentTarget.dataset.key==='closing')this.setData({closures:true})
    if(e.currentTarget.dataset.key==='verified')this.setData({filter:2})
    this.refresh()
    wx.pageScrollTo({scrollTop:0,duration:0})
  },
  incidents(e){
    this.switchTo('incidents')
    this.setData({person:e.currentTarget.dataset.id,personName:e.currentTarget.dataset.name})
    this.refresh()
    wx.pageScrollTo({scrollTop:0,duration:0})
  },
  settings(){ui.open('settings')},
  editContact(){
    const {contact,busy,loading}=this.data
    if(!contact || busy || loading)return
    this.pending={op:'saveContact',data:{revision:contact.revision}}
    this.setData({sheet:{
      title:contact.wechat?'修改运营微信号':'设置运营微信号',
      hint:'保存后所有访客都能查看和复制，请填写用于接收咨询的微信号。',
      fields:[{key:'wechat',label:'微信号',value:contact.wechat,placeholder:'6–20 位，字母开头',maxlength:64,required:true}],
      submit:'确认号码'
    }})
  },
  clearContact(){
    const contact=this.data.contact
    if(contact?.wechat)return this.saveContact({wechat:'',revision:contact.revision,clear:true})
  },
  saveContact(data){
    return ui.run(this,async()=>{
      const wechat=data.wechat.trim()
      if(!data.clear && !/^[A-Za-z][A-Za-z0-9_-]{5,19}$/.test(wechat))
        throw Error('微信号需为 6–20 位，以字母开头，可用字母、数字、下划线和短横线')
      const ok=data.clear
        ? await ui.ask('清空运营微信号？','小程序将停止展示该号码，仍保留意见反馈和账号申诉。')
        : await ui.ask('确认公开这个微信号？',wechat+'\n\n将在「我的」和「用户协议与隐私指引」中公开。')
      if(!ok)return
      const {revision}=data
      const result=await api.call('saveContact',{wechat,revision,clear:!!data.clear,confirm:true})
      this.ver++
      this.closeSheet()
      this.setData({loading:false,contact:{wechat:result.wechat,revision:result.revision}})
      if(result.conflict)throw Error('微信号已被修改，已显示最新设置，请重新核对')
      ui.toast(wechat?'运营微信号已更新':'已清空运营微信号')
    })
  },
  copyContact(e){
    if(!this.data.contact?.wechat || this.data.loading)return
    const note=e.currentTarget.dataset.type==='note'
    return ui.run(this,async()=>{
      const contact=await api.call('adminContact')
      this.setData({contact})
      if(!contact.wechat)return ui.toast('运营微信号已清空')
      const data=note
        ? '可通过小程序「我的 → 意见反馈」或运营微信号 '+contact.wechat+' 联系运营方，申请查阅、复制、更正、删除个人信息或咨询账号注销。'
        : contact.wechat
      wx.setClipboardData({data,fail:()=>ui.toast('复制失败，请稍后重试')})
    })
  },
  period(e){this.setData({days:Number(e.currentTarget.dataset.days)});this.refresh()},
  series(e){const series=e.currentTarget.dataset.series;this.setData({series,chart:chart(this.report,series)})},
  pick(e){
    const k=e.currentTarget.dataset.key
    this.setData({[k]:k==='date'?e.detail.value:Number(e.detail.value)})
    this.refresh()
  },
  photo(e){
    const index=e.currentTarget.dataset.index
    const row=this.data.items[index]
    if(!row?.photo || this.data.busy || this.data.loading || this.data.tab!=='review')return
    if(!this.decoded)this.decoded=new Set()
    const rev=this.photoRev
    const active=()=>this.photoRev===rev && this.data.items[index]?.id===row.id && this.data.tab==='review'
    const key='items['+index+'].'
    return ui.run(this,async()=>{
      media.release(row.preview)
      for(const src of row.preview||[])this.decoded.delete(src)
      this.setData({[key+'preview']:[],[key+'reviewReady']:false,[key+'reading']:true})
      try {
        await media.photos(row,{active,onProgress:paths=>this.setData({[key+'preview']:paths})})
      }catch(e){
        if(active())this.setData({[key+'preview']:[],[key+'reviewReady']:false})
        throw e
      }finally{
        if(active())this.setData({[key+'reading']:false})
      }
    })
  },
  imageState(e){
    const {index,pic,src}=e.currentTarget.dataset
    const row=this.data.items[index]
    if(!src || row?.preview?.[pic]!==src)return
    if(e.type==='load')this.decoded.add(src)
    else {
      this.decoded.delete(src)
      ui.toast('照片未能显示，请重新核对')
    }
    const ready=row.preview.length===(row.photoCount||1) && row.preview.every(path=>this.decoded.has(path))
    if(ready!==row.reviewReady)this.setData({['items['+index+'].reviewReady']:ready})
  },
  preview(e){
    const {index,pic}=e.currentTarget.dataset
    const paths=this.data.items[index]?.preview
    if(!paths?.[pic])return
    this.viewer=Date.now()
    media.preview(paths,pic,()=>{this.viewer=0})
  },  bulletin(e){
    const b=this.data.items[e.currentTarget.dataset.index]||{}
    const start=ui.date(b.start||Date.now()),end=ui.date(b.end||Date.now()+7*86400000)
    const fields=[{key:'title',label:'标题',value:b.title||'',required:true,maxlength:32},
      {key:'body',label:'正文',type:'textarea',value:b.body||'',required:true,maxlength:400},
      {key:'pin',label:'位置',type:'select',value:b.pin?'yes':'no',options:[{value:'no',label:'普通'},{value:'yes',label:'置顶'}]}]
    for(const [k,label,v] of [['start','开始',start],['end','结束',end]]) {
      fields.push({key:k+'Day',type:'date',label:label+'日期',value:v.slice(0,10)},{key:k+'Time',type:'time',label:label+'时间',value:v.slice(11)})
    }
    this.pending={op:'bulletin',data:{id:b.id||'',live:true}}
    this.setData({sheet:{title:b.id?'编辑公告':'新建公告',hint:'按北京时间在大厅展示',fields,submit:'保存并发布'}})
  },
  evidenceAction(e){
    const {id}=e.currentTarget.dataset
    const row=this.data.items.find(t=>t.id===id)
    if(!row || row.related || this.data.tab!=='tickets')return
    if(this.data.evidenceId===id) return this.setData({evidenceId:'',evidence:[]})
    return ui.run(this,async()=>{
      if(!row.contextCount){
        if(!await ui.ask('请举报人补充对话？','只发送一次站内请求。由举报人确认附上相关对话，也可不补充。'))return
        await api.call('requestEvidence',{id})
        ui.toast('已请求补充')
        return this.refresh()
      }
      const rev=this.proofRev=(this.proofRev||0)+1
      const data=await api.call('caseEvidence',{id})
      if(rev!==this.proofRev || this.data.tab!=='tickets' || !this.data.items.some(t=>t.id===id))return
      this.setData({evidenceId:id,evidence:data.items.map(m=>({...m,time:ui.date(m.at)}))})
    })
  },
  toggleClosures(){
    if(this.data.busy)return
    this.setData({evidenceId:'',evidence:[],focus:'',closures:!this.data.closures,items:[],more:false})
    return this.refresh()
  },
  async action(e) {
    const {op,index}=e.currentTarget.dataset
    const row=this.data.items[index]
    if(!row || this.data.busy)return
    if(row.related)return
    if(op==='hideTask')return ui.hideSheet(this,row)
    if(row.type==='注销申请') {
      const data={id:row.id,created:row.created}
      if(op==='decline'){
        this.pending={op:'decideClosure',data:{...data,decision:'decline'}}
        const sheet=ui.sheet('退回注销申请','退回原因（申请人可见）','reason',240)
        sheet.submit='确认退回'
        this.setData({sheet})
        return
      }
      if(!['closeAccount','resume'].includes(op))return
      const resume=op==='resume'
      if(!resume && !await ui.ask('确认同意注销？','申请人编号尾号 '+row.from.slice(-6)+'。请先核对本人申请和未结投诉。将停止账号、结束对接、清理个人资料和本人消息、解除手机绑定。确认后无法撤销。')) return
      return this.change('decideClosure',{...data,decision:resume?'continue':'approve',confirm:true})
    }
    if(op==='off'){
      if(await ui.ask('撤下公告',row.title))return this.change('bulletin',{id:row.id,title:row.title,body:row.body,start:row.start,end:row.end,pin:row.pin,live:false})
      return
    }
    if(op==='suspend'){
      this.pending={op:'suspend',data:{id:row.id}}
      this.setData({sheet:ui.sheet('暂停账号','请填写原因，对方可见','reason',200)})
      return
    }
    if (op === 'approve' || op === 'restore') {
      const approve = op === 'approve'
      const allowed=()=>this.data.tab==='review' && !this.data.loading && this.data.items[index]?.id===row.id &&
        (!row.photo || this.data.items[index].reviewReady)
      if(approve && !allowed())return ui.toast('请先核对全部照片')
      if (!await ui.ask(approve ? '同意发布' : '恢复账号', approve ? '已核对正文、照片、公开信息和互助用途？' : '确认解除暂停状态？'))
        return
      if(approve && !allowed())return
      return this.change(approve ? 'review' : 'restore', { id: row.id, approve })
    }
    if (op === 'reject') {
      this.pending = { op: 'review', data: { id: row.id, approve: false } }
      this.setData({ sheet: ui.sheet('退回求助', '给发布者的具体原因', 'reason', 200) })
      return
    }
    const form = ui.sheet('处理' + row.type, row.target?'处理结果（举报人可见，请勿包含隐私）':'回复内容（申请人可见）', 'reason', 240)
    const options = [{ label: '回复处理结果', value: 'reply' }]
    if (row.type === '求助举报') options.push({ label: '下架求助并关闭相关会话', value: 'hide' })
    if (row.target) options.push({ label: '暂停被举报账号', value: 'suspend' })
    if(row.target) {
      form.fields.unshift({ key: 'penalty', label: '处理方式', type: 'select', options, required: true })
      form.hint = '请按证据处理，说明同时可能发给被处理人。'
    }
    this.pending = { op: 'resolve', data: { id: row.id, penalty:'reply' } }
    this.setData({ sheet: form })
  },
  submit(e) {
    const data={...this.pending.data,...e.detail}
    if(this.pending.op==='hideTask')return ui.confirmHide(this,data.reason)
    if(this.pending.op==='saveContact')return this.saveContact(data)
    if(this.pending.op==='bulletin'){
      data.pin=data.pin==='yes'
      for(const k of ['start','end'])data[k]=Date.parse(data[k+'Day']+'T'+data[k+'Time']+':00+08:00')
    }
    return this.change(this.pending.op,data)
  },
  change(op,data){
    return ui.run(this,async()=>{
      const closing=op==='decideClosure' && data.decision!=='decline'
      let result
      if(closing){
        wx.showLoading?.({title:'正在办理注销',mask:true})
        try {
          result=await api.call(op,data)
          for(let n=0;result.more && n<20;n++) {
            result=await api.call(op,{id:data.id,created:data.created,decision:'continue'})
          }
        }catch(error){
          await this.refresh()
          throw error
        }finally{wx.hideLoading?.()}
      }else await api.call(op,data)
      if(op==='review')api.call('deliverReview',{id:data.id}).catch(()=>{})
      this.closeSheet()
      ui.toast(closing?(result.more?'已保存进度，请点继续办理':'账号已注销'):'处理结果已保存')
      if(typeof getApp==='function') getApp().refreshInbox?.()
      this.setData({focus:''})
      await this.refresh()
    })
  }
})
