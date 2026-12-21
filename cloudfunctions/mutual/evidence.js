// 举报内容由云端按原始消息取证。只保存举报人确认的固定片段，管理员没有按会话翻页的入口。
function evidenceTools({db,ensure,must,digest,notice,log}) {
  const allowed=(t,uid)=>t.type==='私聊举报' && t.pending && t.from!==uid && t.target!==uid
  const ticketFor=(uid,mid)=>digest(uid+mid)
  function present(t,uid) {
    if(t.from===uid || t.target===uid) return {id:t.id,type:t.type,created:t.created,related:true,reason:'本人相关事项，需由其他管理员处理'}
    const {context,source, ...card}=t
    return {...card,contextCount:context?.length||0}
  }
  async function original(uid,mid) {
    const message=await must(db,'messages',mid)
    const room=await must(db,'rooms',message.room)
    ensure(room.pair.includes(uid) && message.from!==uid && room.pair.includes(message.from),'仅可举报收到的消息')
    return {message,room}
  }
  async function preview(uid,mid,through) {
    const {message,room}=await original(uid,mid)
    const seq=message.seq
    const end=through===undefined?seq+3:through
    ensure(Number.isSafeInteger(end) && end>=seq && end<=seq+3,'请重新预览证据')
    const messages=await db.list('messages',{room:room.id,seq:{gt:seq-4}},'seq','asc',0,7)
    const rows=messages.filter(m=>m.seq<=end && m.seq>=seq-3 && room.pair.includes(m.from))
    ensure(rows.some(m=>m.id===mid),'原消息已变化，无法附加')
    const items=rows.map((m,index)=>({index,body:m.body,at:m.at,reporter:m.from===uid,anchor:m.id===mid}))
    return {items,through:rows[rows.length-1].seq,token:digest(JSON.stringify([uid,mid,items]))}
  }
  async function prepare(uid,mid) {
    const data=await preview(uid,mid)
    const prior=await db.get('tickets',ticketFor(uid,mid))
    if(prior) {
      ensure(prior.pending && prior.from===uid && prior.type==='私聊举报' && !prior.context,'该举报已处理或已附对话')
      ensure(data.items.length>1,'暂时没有可补充的其他消息')
    }
    return {...data,supplement:!!prior}
  }
  async function attachment(uid,p) {
    if(!p.attach) return {}
    ensure(p.attach===true && Number.isSafeInteger(p.through),'请先预览并确认附加范围')
    const data=await preview(uid,p.message,p.through)
    ensure(p.token===data.token && data.items.length>1,'对话有变化，请重新预览')
    return {context:data.items}
  }
  async function supplement(uid,p,time,management) {
    ensure(p.attach===true,'请确认补充对话')
    const extra=await attachment(uid,p)
    return db.atomic(async tx=>{
      await must(tx,'people',uid)
      const row=await must(tx,'tickets',ticketFor(uid,p.message))
      ensure(row.type==='私聊举报' && row.from===uid && row.pending && !row.context,'该举报已处理或已附对话')
      await tx.put('tickets',{...row,...extra,attachedAt:time})
      await management(tx,uid,'举报人已补充对话','请核对该举报的对话证据',time,'tickets',row.id,row.target)
      return true
    })
  }
  // 仅举报人打开自己的补充通知时匹配旧工单，必须与原消息编号摘要一致，不能靠相同文字猜测。
  async function origin(uid,ticket) {
    const row=await must(db,'tickets',ticket)
    ensure(row.from===uid && row.pending && row.type==='私聊举报' && !row.context && row.requestedAt,'此补充请求已失效')
    if(row.source) {
      const {room}=await original(uid,row.source)
      return {room:room.id,message:row.source}
    }
    const rooms=await db.list('rooms',{ask:row.ask,pair:uid},'updated','desc',0,20)
    for(const room of rooms.filter(r=>r.pair.includes(row.target)).slice(0,4)) {
      const messages=await db.list('messages',{room:room.id,from:row.target,body:row.evidence},'seq','desc',0,50,['id'])
      const hit=messages.find(m=>ticketFor(uid,m.id)===row.id)
      if(hit) return {room:room.id,message:hit.id}
    }
    ensure(false,'请回到原私聊，长按曾举报的消息补充对话')
  }
  async function manage(uid,action,p,time) {
    return db.atomic(async tx=>{
      const row=await must(tx,'tickets',p.id)
      ensure(allowed(row,uid),'仅可核对与本人无关的待处理私聊举报')
      if(action==='caseEvidence') {
        ensure(row.context?.length,'举报人尚未附上对话')
        await log(tx,uid,time,'查看举报对话',row.id)
        return {items:row.context}
      }
      ensure(!row.requestedAt && !row.context,'已请求补充或已有证据')
      await must(tx,'people',row.from)
      await tx.put('tickets',{...row,requestedAt:time})
      await log(tx,uid,time,'请求补充举报对话',row.id)
      await notice(tx,row.from,'可补充举报证据','如愿意，请预览并确认是否提供原消息前后各最多 3 条对话。也可不补充，原举报仍保留。',time,{caseId:row.id})
      return true
    })
  }
  return {present,prepare,origin,attachment,supplement,manage,original}
}
module.exports={evidenceTools}
