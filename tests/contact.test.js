const test = require('node:test')
const assert = require('node:assert/strict')
const { fixture } = require('./memory')
const { policy } = require('../cloudfunctions/mutual/options')
const api = require('../miniprogram/utils/api')

const first = 'Campus_01'
const second = 'School-02'
const write = (wechat, revision) => ({ wechat, revision, confirm:true, clear:wechat === '' })
const admin = '管理员'
const login = (f, name) => f.call(name, 'login', { name, policy })

test('访客、普通用户、暂停和注销办理中的账号可见公开号，均不能修改', async () => {
  const f = fixture()
  const guest = () => f.call('访客','operatorContact')
  assert.deepEqual(await guest(), {wechat:'',revision:0})
  await assert.rejects(f.call(admin,'saveContact',write(first,0)), /登录/)
  await login(f,admin)
  await login(f,'小林')
  const contact = await f.call(admin,'saveContact',write(first,0))
  assert.deepEqual(contact, {wechat:first,revision:1})
  assert.deepEqual(await guest(),contact)
  for(const who of ['访客','小林']) {
    await assert.rejects(f.call(who,'adminContact'), /登录|管理员/)
    await assert.rejects(f.call(who,'saveContact',{...write(second,1),admin:true}), /登录|管理员/)
  }
  const actor=await f.store.get('people',f.who(admin))
  for(const patch of [{suspended:true},{closing:true},{policy:'旧版'}]) {
    await f.store.put('people',{...actor,...patch})
    await assert.rejects(f.call(admin,'saveContact',write(second,1)), /暂停|注销|协议/)
    assert.deepEqual(await f.call(admin,'operatorContact'),contact)
    assert.deepEqual((await f.call(admin,'inbox',{withContact:true})).contact,contact)
  }
  assert.equal(await f.store.get('sms','verification'),undefined)
})

test('运营微信格式、显式确认、并发修改、清空及日志脱敏',async()=>{
  const f=fixture()
  await login(f,admin)
  const save=data=>f.call(admin,'saveContact',data)
  for(const wechat of ['','  ','123456','w@e.net','a_b-1','a'.repeat(21),'A space','小狮搭把手',true,{}]) {
    await assert.rejects(save({wechat,revision:0,confirm:true}),/微信号/)
  }
  await assert.rejects(save({wechat:first,revision:0}),/确认/)
  const changes=await Promise.all([save(write(' '+first+' ',0)),save(write(second,0))])
  const contact=await f.call(admin,'adminContact')
  assert.deepEqual(contact,{wechat:first,revision:1})
  assert.deepEqual(changes[1],{...contact,conflict:true})
  assert.deepEqual(await save(write(first,0)),contact)
  assert.equal((await save(write(second,1))).revision,2)
  assert.equal((await save(write('',1))).conflict,true)
  assert.deepEqual(await save(write('',2)),{wechat:'',revision:3})
  assert.deepEqual(await f.call('访客','operatorContact'),{wechat:'',revision:3})
  const logs=(await f.call(admin,'logbook')).items
  assert.equal(logs.length,3)
  assert.equal(logs[0].title,'清空运营微信号')
  assert.doesNotMatch(JSON.stringify(logs),/Campus_01|School-02/)
  assert.deepEqual((await f.call(admin,'notices')).items,[])
})

function mountCard() {
  let component
  global.Component = options => {component=options}
  const path = require.resolve('../miniprogram/components/operator-contact/index')
  delete require.cache[path]
  require(path)
  return {
    ...component.methods, ...component.pageLifetimes,
    data:structuredClone(component.data),
    setData(patch) { Object.assign(this.data,patch) }
  }
}

test('两个联系入口自动更新，慢响应不会覆盖新号码，复制时再次检查是否已撤下',async t=>{
  const f=fixture()
  await login(f,admin)
  const copied=[]
  global.wx={showToast(){},setClipboardData({data}){copied.push(data)}}
  t.mock.method(api,'call',(op,data)=>f.call('访客',op,data))
  const me=mountCard(), policyPage=mountCard()
  await me.refresh()
  assert.equal(me.data.wechat,'')
  await f.call(admin,'saveContact',write(first,0))
  await policyPage.refresh()
  const old=await f.call('访客','operatorContact')
  const box=await f.call('访客','inbox')
  assert.equal(box.contact,undefined)
  const stack=[{selectComponent:id=>id==='#operator-contact'?me:null}]
  global.getCurrentPages=()=>stack
  let app
  global.App=config=>{app=config}
  require('../miniprogram/app')
  app.foreground=true
  await app.refreshInbox(true)
  assert.deepEqual(app.box,box)
  assert.equal(me.data.wechat,first)
  assert.equal(policyPage.data.wechat,first)
  await f.call(admin,'saveContact',write(second,1))
  await app.refreshInbox(true)
  me.receive(old)
  assert.equal(me.data.wechat,second)
  await policyPage.copyWechat()
  assert.deepEqual(copied,[second])
  assert.equal(policyPage.data.wechat,second)
  await f.call(admin,'saveContact',write('',2))
  await me.copyWechat()
  assert.equal(me.data.wechat,'')
  assert.deepEqual(copied,[second])
  policyPage.hide()
  policyPage.show()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(policyPage.data.wechat,'')
})

test('网络异常时不给出旧号码或邮箱，重新读取后可恢复',async t=>{
  const card=mountCard()
  card.receive({wechat:first,revision:1})
  t.mock.method(api,'call',async()=>{throw Error('断网')})
  await card.refresh()
  assert.equal(card.data.failed,true)
  assert.equal(card.data.wechat,'')
  card.receive({wechat:second,revision:2})
  assert.equal(card.data.failed,false)
  assert.equal(card.data.wechat,second)
})
