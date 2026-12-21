const { HelpError } = require('./service')
const { rows } = require('./operations')
const { policy } = require('./options')
const { randomBytes } = require('node:crypto')
const names = {approved:'审核通过',rejected:'审核退回',apply:'有人报名',selected:'报名入选',progress:'互助进度',chat:'私聊留言',admin:'管理待办'}
const clock = n=>new Date(n+28800000).toISOString().slice(0,16).replace('T',' ')
function notifications({db, cloud, env, openid, admins, now=Date.now, templates=require('./templates.json'), mailer}) {
  const mailConfigured = Boolean(env.MAIL_USER && env.MAIL_AUTH && env.ADMIN_MAIL)
  if (mailConfigured && !mailer && Number(process.versions.node.split('.')[0]) >= 20) {
    try { mailer = require('nodemailer') }
    catch { console.warn('mutual: optional mail transport unavailable') }
  }
  const mailReady = mailConfigured && Boolean(mailer)
  const allowed=(kind,admin)=>Object.hasOwn(names,kind) && (kind!=='admin'||admin)
  async function settings(uid,admin,action,p) {
    const key='pref-'+uid
    if(action==='subscribe') {
      await db.atomic(async tx=>{
        const account=await tx.get('people',uid)
        if(!account || account.closing || account.suspended) throw new HelpError('账号状态已变化')
        const user=await tx.get('notices',key)||{id:key,enabled:{}}
        if(p.kind==='mail') {
          if(!admin||!mailReady) throw new HelpError('管理员邮件尚未配置')
          user.mail=p.enable===true
          user.mailAt=now()
        } else {
          if(!allowed(p.kind,admin)||!templates[p.kind]?.id) throw new HelpError('暂无可用模板')
          const current=user.enabled[p.kind]
          if(p.enable===true) {
            if(p.template!==templates[p.kind].id||!openid) throw new HelpError('订阅模板已更新')
            user.enabled[p.kind]={template:p.template,at:current?.at||now(),left:Math.min(99,(current?.left||0)+1)}
            user.openid=openid
          } else {
            delete user.enabled[p.kind]
            if(!Object.keys(user.enabled).length) delete user.openid
          }
        }
        await tx.put('notices',user)
      })
    }
    const pref=await db.get('notices',key)
    return {admin,mailReady:admin&&mailReady,mail:admin&&!!pref?.mail,items:Object.keys(names).filter(k=>allowed(k,admin)).map(k=>({
      kind:k,name:names[k],id:templates[k]?.id||'',left:pref?.enabled?.[k]?.left||0
    }))}
  }
  async function email() {
    const transport=mailer.createTransport({
      host:env.MAIL_HOST||'smtp.qq.com',port:465,secure:true,connectionTimeout:900,greetingTimeout:900,socketTimeout:1500,
      auth:{user:env.MAIL_USER,pass:env.MAIL_AUTH}
    })
    await transport.sendMail({from:env.MAIL_USER,to:env.ADMIN_MAIL,subject:'小狮搭把手 · 有新的管理待办',
      text:'请打开小狮搭把手，在「消息 → 管理通知」查看待处理事项。'})
  }
  async function deliver(item) {
    const job=await db.atomic(async tx=>{
      const row=await tx.get('notices',item.id)
      if(!row?.dispatch) return null
      const uid=row.to.replace(/^(admin|chat)-/,'')
      const admin=row.kind==='admin'&&admins.includes(uid)
      const user=await tx.get('people',uid)
      const pref=await tx.get('notices','pref-'+uid)
      let valid=!!user && !user.closing && !user.suspended && user.policy===policy && !row.read &&
        now()-row.at<86400000 && allowed(row.kind,admin)
      if(valid && row.kind==='chat') {
        const room=await tx.get('rooms',row.room)
        valid=room?.active && room.sender && room.seq>0 && room.sender!==uid && !(room.seen>=room.seq) && !user.blocks.includes(room.sender)
      }
      if(admin && row.tab==='avatars') valid=false
      if(valid && admin) {
        const doc=await tx.get(row.tab==='review'?'asks':'tickets',row.subject)
        valid=row.tab==='review'?doc?.state==='REVIEW'&&doc.until>now():doc?.pending
      }
      const sub=pref?.enabled?.[row.kind], tmpl=templates[row.kind]
      const wx=valid && sub?.left>0 && sub.at<=row.at && tmpl?.id===sub.template && pref.openid
      const mail=valid && admin && pref?.mail && pref.mailAt<=row.at && mailReady
      if(wx) {
        if(--sub.left===0) delete pref.enabled[row.kind]
        if(!Object.keys(pref.enabled).length) delete pref.openid
        await tx.put('notices',pref)
      }
      await tx.put('notices',{...row,dispatch:false,delivery:wx||mail?'claimed':'skipped'})
      return {row,wx,mail,tmpl}
    })
    if(!job||(!job.wx&&!job.mail)) return
    const {row,wx,mail,tmpl}=job
    let status='skipped'
    try {
      if(wx) {
        const data={}
        const value={title:'校园求助发布申请',status:row.kind==='approved'?'审核通过':row.kind==='rejected'?'未通过':names[row.kind],
          time:clock(row.at),tip:'请进入小程序查看详情',reason:'请在求助详情查看退回原因'}
        for(const [key,source] of Object.entries(tmpl.fields)) data[key]={value:value[source]}
        const page=row.room?'pages/chat/index?id='+row.room:row.ask?'pages/demand/index?id='+row.ask:
          'pages/admin/index?tab='+row.tab
        const result=await cloud.openapi.subscribeMessage.send({touser:wx,templateId:tmpl.id,page,
          miniprogramState:env.WX_STATE==='formal'?'formal':'trial',lang:'zh_CN',data})
        if(Number(result.errCode||result.errcode||0)!==0) throw Error('wx')
        status='sent'
      }
    } catch { status='failed' }
    if(mail && status!=='sent') {
      try { await email();status='mailed' } catch { status='failed' }
    }
    await db.atomic(async tx=>{
      const current=await tx.get('notices',row.id)
      if(current) await tx.put('notices',{...current,delivery:status})
    })
  }
  async function overdue(){
    const list=await rows(db,'asks',{state:'REVIEW',until:{gt:now()}},['id','created','reminded'])
    const task=list.reverse().find(t=>!t.reminded && t.created<now()-3600000)
    if(task) await db.atomic(async tx=>{
      const row=await tx.get('asks',task.id)
      if(!row||row.reminded||row.state!=='REVIEW'||row.until<=now()) return
      await tx.put('asks',{...row,reminded:true})
      for(const uid of new Set(admins)) if(uid!==row.owner) await tx.put('notices',{id:randomBytes(12).toString('hex'),
        to:'admin-'+uid,at:now(),read:false,kind:'admin',tab:'review',subject:row.id,dispatch:true,
        title:'有求助等待审核超过一小时',detail:row.campus+' · '+row.title})
    })
  }
  async function drain(filter={}) {
    const jobs=await db.list('notices',{dispatch:true,...filter},'at','asc',0,5,['id'])
    await Promise.all(jobs.map(deliver))
    return true
  }
  return {settings,drain,overdue}
}
module.exports={notifications}
