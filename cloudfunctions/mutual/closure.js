const { discardPhoto } = require('./media')
// 注销工单沿用原来的编号。核对本次申请时间，避免旧页面处理已撤回后重提的申请。
const TYPE = '注销申请'
const routing = root => 'account-' + root

function closures({db, admins, id, digest, ensure, must, text, log, notice}) {
  const ref = uid => digest(TYPE + uid)
  async function identify(root) {
    const original = await db.get('people',root)
    if (original) return {uid:root, me:original}
    const link = await db.get('notices',routing(root))
    if (!link) return {uid:root,me:null}
    return {uid:link.next, me:await db.get('people',link.next), closedAt:link.closedAt}
  }
  async function validateLogin(tx,root,uid) {
    const link = await tx.get('notices',routing(root))
    ensure((link?.next || root)===uid,'账号已变化，请刷新再登录')
  }
  async function status(uid) {
    const row=await db.get('tickets',ref(uid))
    if(!row || row.from!==uid) return null
    if(row.pending) return {created:row.created,pending:true}
    if(row.penalty==='reply') return {legacy:true}
    if(row.penalty==='decline') return {declined:true,reason:row.reply}
    return null
  }
  function check(row,p) {
    ensure(row && row.pending && row.type===TYPE && row.id===ref(row.from) &&
      row.created===p.created, '注销申请已变化，请刷新后核实')
  }
  async function withdraw(uid,p,time) {
    return db.atomic(async tx=>{
      const row=await tx.get('tickets',ref(uid))
      check(row,p)
      ensure(row.from===uid && !row.processing,'注销已在办理，无法撤回')
      await tx.put('tickets',{...row,pending:false,handledAt:time,penalty:'withdraw',reply:'申请人已撤回'})
      return true
    })
  }
  function bindingOK(user,binding) {
    ensure(!user.phoneBinding || (/^[a-f0-9]{32}$/.test(user.phoneBinding) &&
      binding?.uid===user.id), '手机绑定记录不一致，请核对后再办理')
  }
  async function decide(admin,p,time) {
    ensure(admins.includes(admin),'仅运营管理员可操作')
    if(p.decision==='continue') return resume(admin,p,time)
    ensure(p.decision==='approve'||p.decision==='decline','请选择同意或退回')
    return db.atomic(async tx=>{
      const row=await must(tx,'tickets',p.id)
      check(row,p)
      ensure(row.from!==admin && !row.processing,'不能处理本人申请或重复办理')
      const user=await must(tx,'people',row.from)
      if(p.decision==='decline') {
        const reply=text(p.reason,240)
        await tx.put('tickets',{...row,pending:false,reply,penalty:'decline',handledAt:time,handledBy:admin})
        await notice(tx,user.id,'注销申请已退回',reply,time)
        await log(tx,admin,time,'退回注销申请',row.id,reply)
        return {more:false}
      }
      ensure(!admins.includes(row.from),'请先移交管理员权限')
      ensure(p.confirm===true,'请确认已核对注销申请和相关事项')
      bindingOK(user,user.phoneBinding && await tx.get('sms',user.phoneBinding))
      await tx.put('people',{...user,closing:row.id})
      await tx.put('tickets',{...row,processing:true,approvedBy:admin,approvedAt:time})
      await log(tx,admin,time,'同意注销申请',row.id)
      return {more:true}
    })
  }

  // 仅处理冻结账号。按关联字段从头取，办过的记录不再匹配，断线后可安全继续。
  async function resume(admin,p,time) {
    const first=await must(db,'tickets',p.id)
    check(first,p)
    const uid=first.from
    ensure(first.processing && !admins.includes(uid),'请先核对并同意注销')
    const sources=[
      ['asks','owner'], ['asks','members'], ['rooms','pair'],
      ['pictures','owner'], ['messages','from'], ['notices','to'],
      ['notices','to','chat-'+uid], ['people','blocks']
    ]
    const limit=6
    const groups=await Promise.all(sources.map(async ([table,field,value=uid])=>{
      const items=await db.list(table,{[field]:value},null,'asc',0,limit,['id'])
      return items.map(item=>({table,field,value,key:item.id}))
    }))
    const work=groups.flat().slice(0,limit)
    return db.atomic(async tx=>{
      const row=await must(tx,'tickets',p.id)
      check(row,p)
      const user=await tx.get('people',uid)
      ensure(row.processing && row.from===uid && user?.closing===row.id,'办理状态已变化，请刷新')
      if(work.length) {
        for (const {table,field,value,key} of work) {
          const item=await tx.get(table,key)
          if(!item || !(Array.isArray(item[field])?item[field].includes(value):item[field]===value)) continue
          if(table==='asks' && field==='owner') {
            if(item.photo && !item.photos?.length && await tx.get('pictures',item.id)) await tx.remove('pictures',item.id)
            await tx.put('asks',{...item,owner:id(),ownerName:'已注销同学',anonymous:true,
              title:'发布者已注销',body:'此求助已结束',search:'',place:'',reason:'',stopped:true,hidden:true,
              state:'CLOSED',photo:false,photos:[],photoCount:0,chosen:item.chosen.filter(c=>c.done)})
          } else if(table==='asks') {
            const pair=item.chosen.find(c=>c.user===uid)
            item.applicants=item.applicants.filter(a=>a.user!==uid)
            item.members=item.members.filter(k=>k!==uid)
            item.chosen=item.chosen.filter(c=>c.user!==uid)
            if(pair?.done) item.chosen.push({...pair,user:id(),thanks:''})
            if(pair && !pair.done && ['OPEN','MATCHED'].includes(item.state)) {
              item.state=!item.stopped && item.until>time?'OPEN':item.chosen.some(c=>!c.done)?'MATCHED':
                item.chosen.length?'SOLVED':'CLOSED'
              await notice(tx,item.owner,'帮手已退出互助',item.title,time,{ask:item.id})
            }
            await tx.put('asks',item)
          } else if(table==='rooms') {
            const peer=item.pair.find(k=>k!==uid)
            await tx.put('rooms',{...item,pair:peer?[peer]:[],retired:true,active:false,seen:item.seq,
              title:'对方已注销',last:'',sender:'',unreadCount:0,updated:time})
            if(item.active && item.pair[0]===uid && peer) await notice(tx,peer,'本次互助已结束','发布者已注销账号',time)
          } else if(table==='pictures') {
            // 当场移除文件解密材料。沿用定时清理删除密文，外部存储不参与数据库事务。
            await discardPhoto(tx,item)
            if(item.parts)break // 一张大图可能有 12 段，余下的记录留给下一批。
          } else if(table==='people') {
            await tx.put(table,{...item,blocks:item.blocks.filter(k=>k!==uid)})
          } else await tx.remove(table,key)
        }
        return {more:true}
      }
      if(user.phoneBinding) {
        bindingOK(user,await tx.get('sms',user.phoneBinding))
        await tx.remove('sms',user.phoneBinding)
      }
      if(await tx.get('pictures',uid)) await tx.remove('pictures',uid)
      if(await tx.get('notices','pref-'+uid)) await tx.remove('notices','pref-'+uid)
      // 只保留再次访问所需的下一编号和办结时间，新登录永远不复用旧编号。
      const root=user.root || uid
      await validateLogin(tx,root,uid)
      await tx.put('notices',{id:routing(root),next:digest(id()),closedAt:time})
      await tx.remove('people',uid)
      await tx.put('tickets',{...row,reason:'已核验',from:'已注销',pending:false,processing:false,
        reply:'账号已注销',penalty:'closed',handledAt:time,handledBy:admin})
      await log(tx,admin,time,'完成账号注销',row.id)
      return {more:false}
    })
  }
  return {identify,validateLogin,status,withdraw,decide}
}
module.exports={closures}
