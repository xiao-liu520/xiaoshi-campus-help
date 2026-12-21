const test=require('node:test')
const assert=require('node:assert/strict')
const {fixture}=require('./memory')
const {policy}=require('../cloudfunctions/mutual/options')
const admin='管理员'
async function setup(options){const f=fixture(options);await f.setup();return f}

test('截图复现：空私聊结束后列表和角标均为 0，真正未读的已结束私聊仍可读',async()=>{
  const f=await setup()
  const a=await f.make(1),b=await f.make(1)
  const empty=await f.choose(a,'小周'), real=await f.choose(b,'小周')
  await f.call('小林','send',{room:real.room,body:'你好'})
  await f.call('小林','send',{room:real.room,body:'图书馆门口见'})
  for(const [task,link] of [[a,empty],[b,real]]) await f.call('小林','solve',{id:task.id,room:link.room})
  async function check(expected) {
    const {items}=await f.call('小周','rooms')
    assert.ok(items.every(r=>!r.active))
    assert.equal(items.find(r=>r.id===empty.room).unreadCount,0)
    assert.equal(items.find(r=>r.id===real.room).unreadCount,expected)
    assert.equal((await f.call('小周','inbox')).chat,expected)
  }
  await check(2)
  await f.call('小周','thread',{room:empty.room})
  await check(2)
  await f.call('小周','clearUnread',{tab:'chat'})
  await check(0)
  assert.equal((await f.call('小周','thread',{room:real.room})).items.length,2)
  await check(0)
})

test('拉黑名单只属于本人，互相拉黑时单方解禁不会解除另一方限制',async()=>{
  const f=await setup()
  const task=await f.make(), {room}=await f.choose(task,'小周')
  await f.call('小周','block',{room,on:true})
  await f.call('小林','block',{room,on:true})
  const [item]=(await f.call('小周','blocked')).items
  assert.deepEqual(Object.keys(item).sort(),['face','key','name','room','title'])
  assert.equal(item.room,room)
  assert.equal(item.title,'一起测量树冠')
  assert.equal(item.name,'小林')
  assert.deepEqual((await f.call('小白','blocked',{id:f.who('小周')})).items,[])
  await assert.rejects(f.call('小林','unblock',item),/名单/)
  await assert.rejects(f.call('小白','unblock',item),/名单/)
  await f.call('小周','unblock',item)
  assert.equal((await f.call('小周','thread',{room})).canSend,false)
  await assert.rejects(f.call('小周','send',{room,body:'试试'}),/停止/)
  await f.call('小林','unblock',(await f.call('小林','blocked')).items[0])
  assert.equal((await f.call('小周','thread',{room})).canSend,true)
  await f.call('小林','solve',{id:task.id,room})
  await f.call('小林','block',{room,on:true})
  await f.call('小林','unblock',(await f.call('小林','blocked')).items[0])
  assert.equal((await f.call('小林','thread',{room})).canSend,false)
})

test('已拉黑名单兼容历史及失效账号，分页、空名单和同名互不干扰',async()=>{
  const f=await setup(),user=await f.store.get('people',f.who('小周'))
  user.blocks=Array.from({length:22},(_,i)=>f.who('历史'+i))
  await f.store.put('people',user)
  const first=await f.call('小周','blocked')
  assert.equal(first.items.length,20)
  assert.equal(first.more,true)
  const second=await f.call('小周','blocked',{offset:20})
  assert.equal(second.items.length,2)
  assert.equal(second.more,false)
  await f.call('小周','unblock',second.items[0])
  assert.equal((await f.call('小周','blocked',{offset:20})).items.length,1)
})

async function applyClose(f,name='小林') {
  await f.call(name,'support',{type:'注销申请',reason:'本人申请注销'})
  const row=(await f.call(admin,'queue',{tab:'tickets',closures:true})).items.find(t=>t.from===f.who(name) || (name===admin && t.related))
  return {id:row.id,created:row.created}
}
const decide=(f,row,decision,reason)=>f.call(admin,'decideClosure',{...row,decision,confirm:true,reason})
async function finish(f,row) {
  for(let n=0;n<30;n++) if(!(await decide(f,row,'continue')).more)return
  assert.fail('清理未结束')
}
test('申请人能撤回、重新提交，管理员退回需说明原因，禁止旧回复冒充注销',async()=>{
  const f=await setup()
  const req=await applyClose(f)
  assert.equal((await f.call('小林','session',{withClosure:true})).cancellation.pending,true)
  await assert.rejects(f.call('小周','withdrawClosure',req),/变化/)
  await assert.rejects(f.call('小周','decideClosure',{...req,confirm:true,decision:'approve'}),/仅运营/)
  await assert.rejects(f.call(admin,'resolve',{...req,penalty:'reply',reason:'已回复'}),/同意注销/)
  await assert.rejects(f.call(admin,'decideClosure',{...req,decision:'approve'}),/请确认/)
  await assert.rejects(decide(f,req,'continue'),/先核对/)
  await f.call('小林','withdrawClosure',req)
  const second=await applyClose(f)
  await assert.rejects(decide(f,req,'approve'),/已变化/)
  await assert.rejects(decide(f,second,'decline'),/请填写/)
  await decide(f,second,'decline','请先确认本人申请')
  assert.equal((await f.call('小林','session',{withClosure:true})).cancellation.reason,'请先确认本人申请')
  assert.equal((await f.call('小林','session')).user.verified,true)
  assert.equal((await f.call('小林','notices')).items[0].title,'注销申请已退回')
  assert.equal((await f.call(admin,'queue',{tab:'tickets',closures:true})).items.length,0)
  const self=await applyClose(f,admin)
  await assert.rejects(decide(f,self,'approve'),/本人申请/)
})
test('旧版仅回复的注销工单不会自动执行，旧待处理工单可直接核对办理',async()=>{
  const f=await setup()
  const req=await applyClose(f)
  const ticket=await f.store.get('tickets',req.id)
  await f.store.put('tickets',{...ticket,pending:false,penalty:'reply',reply:'已收到'})
  assert.ok((await f.call('小林','session',{withClosure:true})).cancellation.legacy)
  await assert.rejects(decide(f,req,'approve'),/已变化/)
  const current=await applyClose(f)
  await decide(f,current,'approve')
  await finish(f,current)
  assert.equal((await f.call('小林','session')).user,null)
})
test('办理中可续办，清理资料、私聊、图片、绑定与订阅，保留对方记录，新账号不会继承数据',async()=>{
  const f=await setup({files:{upload:async key=>({fileID:key,secret:'secret'})}})
  const uid=f.who('小林'),peer=f.who('小周')
  const user=await f.store.get('people',uid)
  const pic=await f.call('小林','upload',{publicConsent:true,data:Buffer.from('ffd8ffe0ffd9','hex').toString('base64')})
  const partial=await f.call('小林','uploadPart',{token:'a'.repeat(24),offset:0,total:100000,
    publicConsent:true,data:'/9j/'+'A'.repeat(81920-4)})
  const [chunk]=(await f.store.get('pictures',partial.id)).parts
  const task=await f.make(2,true,{photos:[pic.id]})
  const {room}=await f.choose(task,'小周')
  await f.call('小周','send',{room,body:'保留我的留言'})
  for(let i=0;i<12;i++) await f.call('小林','send',{room,body:'删除我的留言'+i})
  await f.call('小周','block',{room,on:true})
  await f.store.put('notices',{id:'pref-'+uid,enabled:{}})
  await f.store.put('pictures',{id:uid,pending:true})
  const row=await applyClose(f)
  assert.ok((await decide(f,row,'approve')).more)
  await assert.rejects(decide(f,row,'approve'),/重复办理/)
  await assert.rejects(f.call('小林','withdrawClosure',row),/正在办理/)
  assert.ok((await f.call('小林','session')).closing)
  await assert.rejects(f.call('小林','login',{name:'小林',policy}),/正在办理/)
  await assert.rejects(f.call('小周','send',{room,body:'测试中'}),/注销/)
  assert.ok((await decide(f,row,'continue')).more)
  assert.ok((await f.call(admin,'queue',{tab:'tickets',closures:true})).items[0].processing)
  await finish(f,row)
  const guest=await f.call('小林','session')
  assert.equal(guest.user,null)
  assert.ok(guest.closedAt)
  assert.notEqual(guest.id,uid)
  for (const [table,key] of [['people',uid],['sms',user.phoneBinding],['pictures',uid],['pictures',partial.id],
    ['pictures',chunk.id],['notices','pref-'+uid]]) {
    assert.equal(await f.store.get(table,key),undefined)
  }
  const photo=await f.store.get('pictures',pic.id)
  assert.equal(photo.secret,undefined)
  assert.equal(photo.discard,true)
  assert.equal((await f.store.get('sms','verification')).total,5)
  assert.equal((await f.call(admin,'dashboard')).total,4)
  assert.equal((await f.call('小周','blocked')).items.length,0)
  assert.equal((await f.call('访客','hall')).items.length,0)
  const closed=await f.call('小周','thread',{room})
  assert.deepEqual(closed.items.map(m=>m.body),['保留我的留言'])
  assert.equal(closed.canSend,false)
  assert.equal(closed.name,'已注销同学')
  assert.equal((await f.call('小周','rooms')).items[0].unreadCount,0)
  assert.equal((await f.store.get('people',peer)).name,'小周')
  await assert.rejects(decide(f,row,'continue'),/变化/)
  await f.call('小林','login',{name:'新同学',policy})
  for(const op of ['rooms','mine','blocked','notices']) assert.equal((await f.call('小林',op)).items.length,0)
  await assert.rejects(f.call('小林','thread',{room}),/双方/)
  f.advance(61000)
  const input={phone:'13000000002',smsConsent:true,policy}
  await f.call('小林','sendSms',input)
  await f.call('小林','register',{...input,code:'052741'})
  assert.equal((await f.store.get('sms',user.phoneBinding)).uid,guest.id)
  const second=await applyCloseForNewId()
  await decide(f,second,'approve')
  await finish(f,second)
  assert.notEqual((await f.call('小林','session')).id,guest.id)
  async function applyCloseForNewId(){
    await f.call('小林','support',{type:'注销申请',reason:'再次申请注销'})
    const t=(await f.call(admin,'queue',{tab:'tickets',closures:true})).items[0]
    return {id:t.id,created:t.created}
  }
})
test('帮手注销只释放自己的名额，保留其他参与人的对接和聊天',async()=>{
  const f=await setup()
  const t=await f.make(2)
  await f.choose(t,'小白')
  const {room}=await f.choose(t,'小周')
  const row=await applyClose(f,'小白')
  await decide(f,row,'approve')
  await finish(f,row)
  const current=await f.call('小林','detail',t)
  assert.equal(current.state,'OPEN')
  assert.equal(current.count,1)
  assert.deepEqual(current.candidates.map(c=>c.name),['小周'])
  await f.call('小林','send',{room,body:'正在路上'})
  assert.equal((await f.call('小周','inbox')).chat,1)
})
test('号码索引不属于申请人时不放行，不误删其他账号绑定',async()=>{
  const f=await setup()
  const user=await f.store.get('people',f.who('小林'))
  await f.store.put('sms',{id:user.phoneBinding,uid:f.who('小白')})
  const req=await applyClose(f)
  await assert.rejects(decide(f,req,'approve'),/不一致/)
  assert.equal((await f.store.get('sms',user.phoneBinding)).uid,f.who('小白'))
  assert.equal((await f.call('小林','session')).user.name,'小林')
})

async function makeConversation(f){
  const task=await f.make(2)
  const {room}=await f.choose(task,'小周')
  const other=await f.choose(task,'小白')
  for(let i=1;i<=9;i++) {
    await f.call(i%2?'小周':'小林','send',{room,body:'对话'+i})
  }
  await f.call('小白','send',{room:other.room,body:'另一位帮手的内容'})
  const rows=(await f.call('小林','thread',{room})).items
  return {task,room,other,rows,message:rows[4].id}
}
test('私聊举报只接受接收人确认的片段，前后最多各三条，禁止客户端篡改和跨会话读取',async()=>{
  const f=await setup()
  const {message,rows}=await makeConversation(f)
  for(const person of ['小白','小周',admin]) await assert.rejects(f.call(person,'prepareReport',{message}),/收到/)
  const preview=await f.call('小林','prepareReport',{message})
  assert.equal(preview.supplement,false)
  assert.deepEqual(preview.items.map(m=>m.body),rows.slice(1,8).map(m=>m.body))
  assert.equal(preview.items[3].anchor,true)
  assert.equal(preview.items[3].reporter,false)
  assert.equal(preview.items[2].reporter,true)
  const data={message,attach:true,reason:'请核实上下文',token:preview.token,through:preview.through}
  await assert.rejects(f.call('小林','report',{...data,token:'x'}),/预览/)
  await assert.rejects(f.call('小林','report',{...data,through:9}),/预览/)
  await f.call('小林','report',{...data,context:[{body:'伪造内容'}]})
  const row=(await f.call(admin,'queue',{tab:'tickets'})).items[0]
  assert.equal(row.evidence,'对话5')
  assert.equal(row.contextCount,7)
  for(const query of [{tab:'tickets'},{tab:'tickets',focus:row.id}]) {
    assert.doesNotMatch(JSON.stringify(await f.call(admin,'queue',query)),/对话2|伪造内容|另一位帮手的内容|source/)
  }
  const ref={id:row.id}
  await assert.rejects(f.call('小白','caseEvidence',ref),/仅运营/)
  await assert.rejects(f.call('小林','caseEvidence',ref),/仅运营/)
  const result=await f.call(admin,'caseEvidence',ref)
  assert.deepEqual(result.items,preview.items)
  const entry=(await f.call(admin,'logbook')).items[0]
  assert.equal(entry.title,'查看举报对话')
  assert.equal(entry.subject,row.id)
  assert.doesNotMatch(JSON.stringify(entry),/对话5|对话2/)
  await f.call(admin,'resolve',{...ref,penalty:'reply',reason:'已核对'})
  await assert.rejects(f.call(admin,'caseEvidence',ref),/待处理/)
  assert.equal((await f.store.get('tickets',row.id)).context,undefined)
  assert.equal((await f.call(admin,'queue',{tab:'resolved'})).items[0].contextCount,0)
})
test('单条举报可请求补充一次，已确认的预览范围不会夹带之后新发的消息',async()=>{
  const f=await setup()
  const {rows,room}=await makeConversation(f)
  const message=rows[8].id
  await f.call('小林','report',{message,reason:'原话',context:rows})
  const row=(await f.call(admin,'queue',{tab:'tickets'})).items[0]
  const ref={id:row.id}
  assert.equal(row.contextCount,0)
  await assert.rejects(f.call(admin,'caseEvidence',ref),/尚未/)
  await f.call(admin,'requestEvidence',ref)
  await assert.rejects(f.call(admin,'requestEvidence',ref),/已请求/)
  assert.ok((await f.call('小林','notices')).items.find(n=>n.caseId===row.id))
  await assert.rejects(f.call('小白','reportOrigin',ref),/失效/)
  assert.deepEqual(await f.call('小林','reportOrigin',ref),{room,message})
  const preview=await f.call('小林','prepareReport',{message})
  assert.equal(preview.supplement,true)
  await f.call('小周','send',{room,body:'未包含在已预览范围'})
  await f.call('小林','supplementReport',{...preview,attach:true,message})
  await assert.rejects(f.call('小林','supplementReport',{...preview,attach:true,message}),/已附/)
  assert.deepEqual((await f.call(admin,'caseEvidence',ref)).items,preview.items)
  await assert.rejects(f.call('小林','reportOrigin',ref),/失效/)
})
test('旧版重复原话按工单和消息编号精确定位，不能查看他人原始会话或让涉事管理员调取附件',async()=>{
  const f=await setup()
  const {room,message}=await makeConversation(f)
  await f.call('小周','send',{room,body:'对话5'})
  await f.call('小林','report',{message,reason:'核实'})
  const row=(await f.call(admin,'queue',{tab:'tickets'})).items[0]
  const ref={id:row.id}
  const old=await f.store.get('tickets',row.id)
  delete old.source
  delete old.messageAt
  await f.store.put('tickets',old)
  await f.call(admin,'requestEvidence',ref)
  assert.deepEqual(await f.call('小林','reportOrigin',ref),{room,message})
  await assert.rejects(f.call(admin,'thread',{room}),/双方/)
  const preview=await f.call('小林','prepareReport',{message})
  await f.call('小林','supplementReport',{...preview,attach:true,message})
  for(const key of ['target','from']){
    await f.store.put('tickets',{...old,[key]:f.who(admin),context:preview.items})
    const ticket=(await f.call(admin,'queue',{tab:'tickets',focus:row.id})).items[0]
    assert.ok(ticket.related)
    assert.equal(ticket.evidence,undefined)
    await assert.rejects(f.call(admin,'caseEvidence',ref),/本人无关/)
    await assert.rejects(f.call(admin,'requestEvidence',ref),/本人无关/)
  }
})

test('撤回与审批同时发生只能成功一项，中断后重复继续不会误删其他人',async()=>{
  for (const withdrawFirst of [true,false]){
    const f=await setup()
    const req=await applyClose(f)
    const withdraw=()=>f.call('小林','withdrawClosure',req)
    const approve=()=>decide(f,req,'approve')
    const result=await Promise.allSettled(withdrawFirst?[withdraw(),approve()]:[approve(),withdraw()])
    assert.equal(result.filter(r=>r.status==='fulfilled').length,1)
    if((await f.call('小林','session')).closing){
      await finish(f,req)
      await assert.rejects(decide(f,req,'continue'),/变化/)
    }else assert.ok((await f.call('小林','session')).user.verified)
    assert.equal((await f.call('小白','session')).user.name,'小白')
  }
})
test('已暂停同学仍可申请注销，丢失的网络回执不会导致重复冻结',async()=>{
  const f=await setup()
  await f.call(admin,'suspend',{id:f.who('小林'),reason:'核对情况'})
  const req=await applyClose(f)
  await decide(f,req,'approve')
  await assert.rejects(f.call(admin,'restore',{id:f.who('小林')}),/注销/)
  await finish(f,req)
  assert.equal((await f.call(admin,'queue',{tab:'suspended'})).items.length,0)
  assert.equal((await f.call(admin,'queue',{tab:'resolved'})).items[0].penalty,'closed')
})
test('空会话被保留、历史已读字段缺失和错误的残余数字不能强行产生未读',async()=>{
  const f=await setup()
  const {room}=await f.choose(await f.make(1),'小周')
  const old=await f.store.get('rooms',room)
  await f.store.put('rooms',{...old,seq:0,unreadCount:1,sender:f.who('小林')})
  assert.equal((await f.call('小周','rooms')).items[0].unreadCount,0)
  assert.equal((await f.call('小周','inbox')).chat,0)
  await f.store.put('rooms',old)
  await f.call('小林','send',{room,body:'第一条真实留言'})
  assert.equal((await f.call('小周','inbox')).chat,1)
  await f.call('小周','thread',{room})
  assert.equal((await f.call('小周','rooms')).items[0].unreadCount,0)
})
