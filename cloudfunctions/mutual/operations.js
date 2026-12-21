const { campuses, categories, policy } = require('./options')
const DAY = 86400000
const day = t => Math.floor((t + 28800000) / DAY)

// Only scan compact fields for small-campus statistics. Never read private messages into the dashboard.
async function rows(db, table, filter, fields, sort = 'created') {
  const out = []
  for (;;) {
    const part = await db.list(table, filter, sort, 'desc', out.length, 100, fields)
    out.push(...part)
    if (part.length < 100) return out
  }
}
function visibleState(task, time, state) {
  return task.hidden ? 'HIDDEN' : task.withdrawn ? 'WITHDRAWN' : state(task,time)
}
function canHide(task, status) {
  // 待审和已撤回的求助从未公开。已满员或截止的求助仍可能在进行对接。
  return !task.hidden && !task.withdrawn && ['OPEN','MATCHED'].includes(status)
}
const counts = (items, keys, field) => keys.map(name => ({ name, n: items.filter(i=>i[field]===name).length }))
const stats = (u, tasks, tickets) => ({
  published: tasks.filter(t=>t.owner===u.id).length,
  joined: tasks.filter(t=>t.members.includes(u.id)).length,
  reports: tickets.filter(t=>t.target===u.id).length,
  penalties: tickets.filter(t=>t.target===u.id && ['hide','suspend'].includes(t.penalty)).length
})
const taskFields = ['id','owner','members','created','chosen','category','campus','state','until','hidden','withdrawn']
// 与公告一样独立存储，不属于任何用户的收件箱。公开接口只返回当前号码和修订号。
const contactId = 'operator-contact'
const wechatId = /^[A-Za-z][A-Za-z0-9_-]{5,19}$/
async function readContact(db) {
  const row = await db.get('notices', contactId)
  return {
    wechat: typeof row?.wechat === 'string' && wechatId.test(row.wechat) ? row.wechat : '',
    revision: row?.revision || 0
  }
}

function operations({ db, sms, admins, screen, id, ensure, must, choice, text, state, summary, notice, publicText }) {
  const log = (tx, uid, at, title, subject, reason='') =>
    tx.put('notices',{id:id(),to:'log',at,title,subject,reason,by:uid})
  async function board(active, time) {
    const { items = [] } = await db.get('notices','bulletins') || {}
    if (!active) return items
    return items.filter(b=>b.live && b.start<=time && b.end>time)
      .sort((a,b)=>Number(b.pin)-Number(a.pin) || b.start-a.start)
      .map(({id,title,body,pin})=>({id,title,body,pin}))
  }
  async function adminPage(uid, action, p, time, offset) {
    const page = a=>({items:a.slice(offset,offset+20),more:a.length>offset+20})
    if (action === 'adminContact') return readContact(db)
    if (action === 'saveContact') {
      const wechat = typeof p.wechat === 'string' ? p.wechat.trim() : ''
      ensure(p.clear === true ? p.wechat === '' : wechatId.test(wechat),
        '微信号需为 6–20 位，以字母开头，可用字母、数字、下划线和短横线')
      ensure(p.confirm === true, '请先确认公开联系方式的变更')
      return db.atomic(async tx => {
        const user = await must(tx,'people',uid)
        ensure(!user.suspended && user.policy === policy, '账号状态已变更，请重新进入管理中心')
        const current = await readContact(tx)
        if (current.wechat === wechat) return current
        if (current.revision !== p.revision) return { ...current, conflict: true }
        const contact = { wechat, revision: current.revision + 1 }
        await tx.put('notices', { id: contactId, ...contact })
        await log(tx, uid, time, wechat ? '更新运营微信号' : '清空运营微信号', '联系运营方')
        return contact
      })
    }
    if (action==='dashboard') {
      const [users,tasks,tickets,ledger] = await Promise.all([
        rows(db,'people',{},['id','created','phoneBinding','suspended','activeDays']),
        rows(db,'asks',{},['created','chosen','category','campus','state','until','hidden','withdrawn']),
        rows(db,'tickets',{pending:true},['type']), db.get('sms','verification')
      ])
      const n = p.days===30 ? 30 : 7, now = day(time)
      const approved=tasks.filter(t=>['OPEN','MATCHED','SOLVED','CLOSED'].includes(t.state) && !t.hidden && !t.withdrawn)
      const solved=approved.filter(t=>state(t,time)==='SOLVED').length
      const trend = Array.from({length:n},(_,i)=>{
        const d=now-n+i+1
        return {date:new Date(d*DAY).toISOString().slice(5,10), active:users.filter(u=>u.activeDays?.includes(d)).length,
          fresh:users.filter(u=>day(u.created)===d).length, posts:tasks.filter(t=>day(t.created)===d).length}
      })
      const today=trend[n-1]
      const reports=tickets.filter(t=>t.type.endsWith('举报')).length
      const closing=tickets.filter(t=>t.type==='注销申请').length
      return { trend, campuses:counts(tasks,campuses,'campus'),categories:counts(tasks,categories,'category'),
        total:users.length, verified:users.filter(u=>u.phoneBinding).length, fresh:today.fresh, active:today.active,
        weekly:users.filter(u=>u.activeDays?.some(d=>d>=now-6)).length, suspended:users.filter(u=>u.suspended).length,
        asks:tasks.length, posted:today.posts, running:approved.filter(t=>t.chosen.some(c=>!c.done)).length,
        solved, rate:approved.length ? Math.round(100*solved/approved.length)+'%' : '—',
        pending:tasks.filter(t=>state(t,time)==='REVIEW').length, reports, feedback:tickets.length-reports-closing, closing,
        available:sms? Math.max(0,sms.limit-(ledger?.total||0)) : '未启用', used:ledger?.total||0 }
    }
    if(action==='people') {
      const q=text(p.q,32,0).toLowerCase()
      const filter = p.filter==='paused'?{suspended:true}:p.filter==='normal'?{suspended:false}:{}
      const [people,tasks,tickets]=await Promise.all([
        rows(db,'people',filter,['id','name','created','suspended','reason','closing','lastActive','phoneBinding','helped','thanks']),
        rows(db,'asks',{},['owner','members']),rows(db,'tickets',{},['target','penalty'])])
      const result=page(people.filter(u=>((u.name||'').toLowerCase().includes(q)||u.id.includes(q)) &&
        (p.filter!=='admin'||admins.includes(u.id)) && (p.filter!=='verified'||u.phoneBinding)))
      result.items=result.items.map(u=>({id:u.id,name:u.name,created:u.created,lastActive:u.lastActive||0,
        verified:!!u.phoneBinding,helped:u.helped,thanks:u.thanks,suspended:u.suspended,reason:u.suspended?u.reason:'',
        closing:!!u.closing, admin:admins.includes(u.id),...stats(u,tasks,tickets)}))
      return result
    }
    if(action==='history') {
      const filter={}
      if(p.q) filter.search={includes:text(p.q,32)}
      if(p.campus) filter.campus=choice(p.campus,campuses)
      if(p.category) filter.category=choice(p.category,categories)
      if(p.since) { ensure(Number.isSafeInteger(p.since),'请选择日期');filter.created={gt:p.since-1} }
      const tasks=await rows(db,'asks',filter,[...taskFields,'title','ownerName','place','capacity','photo','photoCount',
        'stopped','reason','reviewedAt','reviewedBy','applicants','anonymous'])
      return page(tasks.filter(t=>!p.filter||visibleState(t,time,state)===p.filter)
        .map(t=>({...summary(t,time),ownerName:t.ownerName, canHide:canHide(t,state(t,time)), reason:t.reason,reviewedAt:t.reviewedAt||0,
          reviewedBy:t.reviewedBy||'',state:visibleState(t,time,state)})))
    }
    if(action==='logbook') {
      const filter={to:'log'}
      if(p.id) filter.subject=text(p.id,32)
      const records=await db.list('notices',filter,'at','desc',offset,21)
      return {items:records.slice(0,20),more:records.length>20}
    }
    if(action==='boards') return page(await board(false,time))
    if(action==='bulletin') {
      const title=text(p.title,32),body=text(p.body,400)
      publicText(title+' '+body)
      ensure(Number.isSafeInteger(p.start)&&Number.isSafeInteger(p.end)&&p.start<p.end && (!p.live||p.end>time),'请核对展示时间')
      await screen(title+' '+body,3)
      return db.atomic(async tx=>{
        const doc=await tx.get('notices','bulletins') || {id:'bulletins',items:[]}
        const old=doc.items.find(a=>a.id===p.id)
        ensure(!p.id||old,'没有找到公告')
        const b={id:old?.id||id(),title,body,start:p.start,end:p.end,pin:p.pin===true,live:p.live===true}
        doc.items=[b,...doc.items.filter(a=>a.id!==b.id)]
        ensure(doc.items.length<=100,'已达 100 条，请编辑历史公告重复使用')
        await tx.put('notices',doc)
        await log(tx,uid,time,b.live?'发布或编辑公告':'撤下公告',b.id,b.title)
        return true
      })
    }
    if(action==='suspend') {
      const reason=text(p.reason,200)
      return db.atomic(async tx=>{
        const user=await must(tx,'people',p.id)
        ensure(!admins.includes(user.id)&&!user.suspended,'不能暂停该账号')
        await tx.put('people',{...user,suspended:true,suspendedAt:time,reason})
        await notice(tx,user.id,'账号已暂停，可在「我的」申诉',reason,time)
        await log(tx,uid,time,'暂停账号',user.id,reason)
        return true
      })
    }
    return undefined
  }
  return {board,adminPage, log}
}
module.exports={operations,day,rows,readContact,canHide}
