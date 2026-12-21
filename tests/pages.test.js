const test = require('node:test')
const assert = require('node:assert/strict')
const { fixture } = require('./memory')
const api = require('../miniprogram/utils/api')

test.beforeEach(t => {
  const config = require('../miniprogram/config')
  const env = config.cloudEnv
  config.cloudEnv = 'local-fixture'
  t.after(() => { config.cloudEnv = env })
})

function screen(name) {
  let page
  global.Page = config => { page = { ...config, data: structuredClone(config.data) } }
  const modulePath = require.resolve('../miniprogram/pages/' + name + '/index.js')
  delete require.cache[modulePath]
  require(modulePath)
  page.setData = function(patch) {
    for (const [key, value] of Object.entries(patch)) {
      const keys = key.replace(/\[(\d+)\]/g, '.$1').split('.')
      const last = keys.pop()
      keys.reduce((a, k) => a[k], this.data)[last] = value
    }
  }
  return page
}
const event = (dataset, value) => ({ currentTarget: { dataset }, detail: { value } })

function wxMock() {
  const paths = []
  global.wx = { pageScrollTo() {}, showToast() {}, showModal: ({ success }) => success({ confirm: true }),
  navigateTo: ({ url }) => paths.push(url), switchTab: ({ url }) => paths.push(url) }
  return paths
}
test('在所有求助取消与确认下架，详情入口和普通同学的旧页面同步失效',async t=>{
  const f=fixture()
  await f.setup()
  const task=await f.make(2)
  wxMock()
  let actor='访客',confirmed=false
  wx.showModal=({success})=>success({confirm:confirmed})
  t.mock.method(api,'call',(op,data)=>f.call(actor,op,data))
  const visitor=screen('demand')
  visitor.onLoad(task)
  await visitor.load()
  visitor.hideTask()
  assert.equal(visitor.data.sheet,null)
  actor='管理员'
  const admin=screen('admin')
  admin.switchTo('history')
  await admin.refresh()
  assert.ok(admin.data.items[0].canHide)
  await admin.action(event({index:0,op:'hideTask'}))
  assert.match(admin.data.sheet.hint,/只读/)
  const reply={detail:{reason:'求助事项违反公约'}}
  await admin.submit(reply)
  assert.equal((await f.call('访客','hall')).items.length,1)
  confirmed=true
  await admin.submit(reply)
  assert.equal(admin.data.items[0].status,'已下架')
  assert.equal(admin.data.sheet,null)
  actor='访客'
  await visitor.load()
  assert.equal(visitor.data.task,null)
  actor='管理员'
  const detail=screen('demand')
  detail.onLoad(await f.make(2))
  await detail.load()
  detail.hideTask()
  await detail.submit(reply)
  assert.equal(detail.data.task.status,'已下架')
  assert.equal(detail.data.task.canHide,false)
  assert.equal(detail.data.sheet,null)
})
test('不限校区保留原草稿下标，续写、发布确认、再发布与大厅筛选传递同一范围',async t=>{
  wxMock()
  const original=global.getApp,app={}
  global.getApp=()=>app
  t.after(()=>{if(original)global.getApp=original;else delete global.getApp})
  let draft={saved:Date.now(),campus:2,title:'一起学英语',body:'找同学一起练口语',place:'线上交流'}
  wx.getStorageSync=()=>draft
  wx.setStorageSync=(_,v)=>{draft=v}
  wx.removeStorageSync=()=>{draft=null}
  let modal='',post,filter
  wx.showModal=({content,success})=>{modal=content;success({confirm:true})}
  const form=screen('publish')
  form.onShow()
  form.chooseType(event({index:1}))
  assert.equal(form.data.campuses[form.data.campus],'河滨路校区')
  assert.deepEqual(form.data.campuses,['仙溪校区','江湾校区','河滨路校区','不限校区'])
  form.pick(event({key:'campus'},'3'))
  form.onHide()
  const resumed=screen('publish')
  resumed.onShow()
  resumed.chooseType(event({index:1}))
  assert.equal(resumed.data.campus,3)
  t.mock.method(api,'ready',async()=>true)
  t.mock.method(api,'call',async(action,data)=>{
    if(action==='publish'){post=data;return {id:'posted'}}
    if(action==='hall'){filter=data;return {items:[]}}
    throw Error(action)
  })
  await resumed.submit()
  assert.match(modal,/不限校区/)
  assert.equal(post.campus,'不限校区')
  assert.equal(post.place,'线上交流')
  const detail=screen('demand')
  detail.data.task=post
  await detail.repost()
  const copy=screen('publish')
  copy.onShow()
  assert.equal(copy.data.campus,3)
  const hall=screen('hall')
  const index=hall.data.campusLabels.indexOf('只看不限校区')
  assert.ok(index>0)
  await hall.pick(event({key:'campus'},index))
  assert.equal(filter.campus,'不限校区')
  await hall.reset()
  assert.equal(filter.campus,'')
})
test('发布页真实请求格式下，不限校区分段传图、第二张失败续传、最终回包丢失不重复建帖',async t=>{
  const {storage}=require('../cloudfunctions/mutual/media')
  const blobs=new Map()
  const files=storage({async uploadFile({cloudPath,fileContent}){
    blobs.set(cloudPath,fileContent)
    return {fileID:cloudPath}
  }})
  const f=fixture({files})
  await f.setup()
  t.mock.method(Date,'now',()=>f.now())
  const paths=wxMock()
  let active=false,saveLost=true,publishLost=true,parts=0
  const steps=[]
  wx.showLoading=({title})=>{active=true;steps.push(title)}
  wx.hideLoading=()=>{active=false}
  wx.getFileSystemManager=()=>({readFileSync:()=>Buffer.concat([Buffer.from('ffd8ff','hex'),Buffer.alloc(210000),Buffer.from('ffd9','hex')]).toString('base64')})
  wx.cloud={callFunction:async ({data:request})=>{
    const {action,data}=request
    assert.ok(Buffer.byteLength(JSON.stringify(request))<100000)
    if(action==='uploadPart')parts++
    if(action==='finishPhoto' && blobs.size===1 && saveLost){
      saveLost=false
      return {result:{ok:false,message:'云存储暂未保存照片，请稍后重试'}}
    }
    const value=await f.call('小林',action,data)
    if(action==='publish'&&publishLost){publishLost=false;throw {errCode:-1,errMsg:'timeout'}}
    return {result:{ok:true,data:value}}
  }}
  const page=screen('publish')
  page.chooseType(event({index:4}))
  page.pick(event({key:'campus'},'3'))
  page.setData({title:'寻找校园跑友',body:'周末一起慢跑一圈',place:'操场',photos:['abc','xyz']})
  await page.submit()
  assert.match(page.data.error,/照片 2\/2.*云存储/)
  assert.equal(active,false)
  assert.equal(page.data.photos.length,2)
  const before=parts
  await page.submit()
  assert.match(page.data.error,/未确认提交结果/)
  assert.equal(active,false)
  await page.submit()
  assert.equal(page.data.error,'')
  assert.equal(parts,before)
  assert.equal(paths.length,1)
  assert.equal((await f.call('管理员','queue')).items.length,1)
  const [task]=(await f.call('管理员','queue')).items
  assert.equal(task.campus,'不限校区')
  assert.equal(task.photoCount,2)
  await f.call('管理员','review',{id:task.id,approve:true})
  assert.equal((await f.call('访客','hall',{campus:'江湾校区'})).items[0].id,task.id)
  assert.equal(blobs.size,2)
  assert.ok(steps.includes('正在提交求助'))
  assert.equal(active,false)
})
test('管理中心打开运营微信，编辑、取消、换号、复制后台说明、并发冲突和清空', async t => {
  wxMock()
  const f = fixture()
  const {policy}=require('../miniprogram/utils/options')
  await f.call('管理员','login',{policy,name:'管理员'})
  t.mock.method(api,'call',(op,data)=>f.call('管理员',op,data))
  const admin=screen('admin')
  admin.switchTo('contact')
  await admin.refresh()
  assert.equal(admin.data.contact.wechat,'')
  let confirm=false
  wx.showModal=({success})=>success({confirm})
  admin.editContact()
  assert.equal(admin.data.sheet.fields[0].value,'')
  await admin.submit({detail:{wechat:'support@abc.test'}})
  assert.match(admin.data.error,/微信号/)
  await admin.submit({detail:{wechat:'Demo_123'}})
  assert.equal(admin.data.contact.wechat,'')
  confirm=true
  await admin.submit({detail:{wechat:'Demo_123'}})
  assert.equal(admin.data.contact.wechat,'Demo_123')
  admin.editContact()
  assert.equal(admin.data.sheet.fields[0].value,'Demo_123')
  await admin.submit({detail:{wechat:'Campus-New'}})
  const copied=[]
  wx.setClipboardData=({data})=>copied.push(data)
  await admin.copyContact(event({type:'note'}))
  assert.match(copied[0],/Campus-New/)
  assert.doesNotMatch(copied[0],/Demo_123|@/)
  await f.call('管理员','saveContact',{wechat:'OtherAdmin',revision:2,confirm:true})
  await admin.clearContact()
  assert.equal(admin.data.contact.wechat,'OtherAdmin')
  assert.match(admin.data.error,/已被修改/)
  await admin.clearContact()
  assert.equal((await f.call('访客','operatorContact')).wechat,'')
})

test('管理概览保留全部筛选项，空趋势和零值分布也能切换展示', async t => {
  wxMock()
  const admin = screen('admin')
  const ui = require('../miniprogram/utils/ui')
  assert.deepEqual(admin.data.campusList, ['所有校区'].concat(ui.campuses))
  assert.deepEqual(admin.data.categoryList, ['所有分类'].concat(ui.categories))
  const report = { trend: [], campuses: [{ n: 1 }, { n: 4 }], categories: [{ n: 0 }] }
  t.mock.method(api, 'call', async op => {
    assert.equal(op, 'dashboard')
    return report
  })
  admin.onLoad()
  await admin.refresh()
  assert.equal(admin.data.error, '')
  assert.deepEqual(admin.data.chart, { max: 1, points: [] })
  assert.deepEqual(admin.data.campuses.map(item => item.width), [25, 100])
  assert.equal(admin.data.categories[0].width, 0)
  report.trend = [{ date: '12-11', active: 2, fresh: 0 }, { date: '12-12', active: 4, fresh: 0 }]
  await admin.refresh()
  assert.equal(admin.data.chart.max, 4)
  assert.deepEqual(admin.data.chart.points.map(point => point.y), [50, 0])
  admin.series(event({ series: 'fresh' }))
  assert.deepEqual(admin.data.chart.points.map(point => point.y), [100, 100])
})

test('从小程序发布页选 3 人，报名后在详情勾选两人继续招募', async t => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 11, 6))
  const f = fixture()
  await f.setup()
  const paths = wxMock()
  let who = '小林'
  wx.cloud = { callFunction: async ({ data: { action, data } }) => ({ result: { ok: true, data: await f
          .call(who, action, data) } }) }
  const publish = screen('publish')
  publish.chooseType(event({ index: 0 }))
  publish.pick(event({ key: 'capacity' }, '2'))
  publish.setData({ title: '招募校园摄影伙伴', body: '周末到东门集合拍照', place: '东门', day: '2026-12-12',
    hour: '16:00' })
  publish.changeType()
  assert.equal(publish.data.composing, false)
  publish.chooseType(event({ index: 4 }))
  assert.equal(publish.data.composing, true)
  assert.equal(publish.data.title, '招募校园摄影伙伴')
  assert.equal(publish.data.capacity, 3)
  await publish.submit()
  assert.equal(publish.data.composing, false)
  assert.equal(publish.data.error, '')
  assert.equal(paths.length, 1)
  const id = paths[0].split('=')[1]
  const admin = screen('admin')
  who = '管理员'
  await admin.load(true)
  assert.equal(admin.data.items[0].id, id)
  await admin.action(event({ index: 0, op: 'approve' }))
  const app = {}
  global.getApp = () => app
  global.getCurrentPages = () => []
  t.after(() => { delete global.getApp; delete global.getCurrentPages })
  const hall = screen('hall')
  hall.selectComponent = () => ({ update() {} })
  await hall.load(true)
  assert.equal(app.initial, '管', '页头显示当前浏览者')
  assert.equal(hall.data.items[0].left, 3)
  assert.equal(hall.data.items[0].tone, 'team')
  assert.equal(hall.data.items[0].initial, '小', '便签显示发布者')
  assert.equal(hall.data.counts[5], 1)
  await hall.pick(event({ key: 'group' }, '1'))
  assert.equal(hall.data.items.length, 0)
  await hall.pick(event({ key: 'group' }, '2'))
  assert.equal(hall.data.items[0].id, id)
  hall.onHide()
  const detail = screen('demand')
  detail.onLoad({ id })
  for (const user of ['小周', '小白']) {
    who = user
    await detail.load()
    await detail.action(event({ op: 'apply' }))
    await detail.submit({ detail: { note: '周末可以帮忙' } })
    assert.equal(detail.data.task.applied, true)
  }
  who = '小林'
  await detail.load()
  for (const a of detail.data.task.candidates) detail.pick(event({ application: a.application }))
  assert.equal(detail.data.picks.length, 2)
  await detail.selectGroup()
  assert.equal(detail.data.task.left, 1)
  assert.equal(detail.data.task.candidates.filter(a => a.selected).length, 2)
  const messages = screen('notice')
  await messages.load(true)
  assert.equal(messages.data.items.length, 2)
})
test('云函数尚未部署时，大厅不展示请求编号和调用栈', async t => {
  wxMock()
  const warn = t.mock.method(console, 'warn', () => {})
  wx.cloud = { callFunction: async () => {
    throw Object.assign(Error('cloud.callFunction:fail Error: errCode: -505005 | FUNCTIONS_NOT_FOUND (callId: sample)'), {errCode: -1})
  } }
  const hall = screen('hall')
  await hall.load(true)
  assert.equal(hall.data.error, '互助服务还未部署。')
  assert.deepEqual(warn.mock.calls[0].arguments, ['mutual', 'hall', -505005])
})

test('旧版管理员可直接确认新版指引，再次进入管理无需发送短信', async t => {
  const paths = wxMock()
  const f = fixture()
  const { policy } = require('../cloudfunctions/mutual/options')
  await f.call('管理员', 'login', { name:'小林', bio:'', policy })
  const old = await f.store.get('people', f.who('管理员'))
  await f.store.put('people', { ...old, policy:'old' })
  wx.navigateBack = t.mock.fn()
  wx.cloud = { callFunction: async ({data}) => ({
    result: { ok:true, data:await f.call('管理员', data.action, data.data) }
  }) }
  const me = screen('profile')
  await me.onShow()
  me.admin()
  const auth = screen('auth')
  await auth.onLoad()
  assert.equal(auth.data.renew, true)
  assert.equal(auth.data.verify, false)
  auth.setData({ agreed:true })
  await auth.save()
  await me.onShow()
  me.admin()
  assert.deepEqual(paths, ['/pages/auth/index','/pages/admin/index'])
  assert.equal(await f.store.get('sms','verification'), undefined)
})

test('普通登录不请求手机号，用户主动参与时才进入验证页，拒绝不会丢失资料', async t => {
  const paths = wxMock()
  const f = fixture()
  const back = t.mock.fn()
  wx.navigateBack = back
  wx.cloud = { callFunction: async ({data}) => ({
    result: { ok:true, data:await f.call('小徐', data.action, data.data) }
  }) }
  const auth = screen('auth')
  await auth.onLoad()
  auth.setData({ name:'小徐', agreed:true })
  assert.equal(auth.data.verify, false)
  await auth.save({})
  assert.equal(back.mock.callCount(), 1)
  assert.equal(await api.ready(false), true)
  assert.equal(await api.ready(), false)
  assert.deepEqual(paths, ['/pages/auth/index?verify=1'])
  const verify = screen('auth')
  await verify.onLoad({verify:'1'})
  verify.setData({ agreed:true })
  assert.equal(verify.data.name, '小徐')
  verify.phoneInput(event({}, '13000000009'))
  await verify.sendSms()
  assert.match(verify.data.error, /同意/)
  assert.equal((await f.call('小徐', 'session')).user.verified, false)
  verify.allowSms(event({}, ['sms']))
  await verify.sendSms()
  assert.equal(verify.data.countdown, 60)
  verify.setData({code:'052741'})
  await verify.save()
  verify.onUnload()
  assert.equal(verify.data.phone, '')
  assert.equal(verify.data.code, '')
  assert.equal(back.mock.callCount(), 2)
  assert.equal(await api.ready(), true)
})

test('短信未启用时，首次参与可以先登录，但不能获得已核验状态', async t => {
  wxMock()
  const f = fixture({limit:0})
  const calls = []
  wx.navigateBack = t.mock.fn()
  wx.cloud = { callFunction: async ({data}) => {
    calls.push(data.action)
    return {result:{ ok:true, data:await f.call('小徐', data.action, data.data) }}
  } }
  const guest = screen('auth')
  await guest.onLoad({verify:'1'})
  assert.equal(guest.data.smsPaused, true)
  assert.equal(guest.data.verify, false)
  guest.setData({ name:'小徐', agreed:true })
  await guest.sendSms()
  await guest.save()
  const account = screen('auth')
  await account.onLoad({verify:'1'})
  assert.equal(account.data.existing, true)
  assert.equal(account.data.smsPaused, true)
  assert.deepEqual(calls, ['session','login','session'])
  assert.equal(await api.ready(), false)
})

test('切回小程序按实际时间恢复倒计时，换号后移除旧验证码', async t => {
  wxMock()
  let clock = 100000
  t.mock.method(Date, 'now', () => clock)
  const f = fixture()
  wx.cloud = { callFunction: async ({data}) => ({
    result:{ ok:true, data:await f.call('小徐', data.action, data.data) }
  }) }
  const page = screen('auth')
  t.after(() => page.onUnload())
  await page.onLoad({verify:'1'})
  page.setData({ name:'小徐', agreed:true, smsConsent:true, phone:'13000000009' })
  await page.sendSms()
  page.onHide()
  clock += 41000
  page.onShow()
  assert.equal(page.data.countdown, 19)
  page.setData({code:'052741'})
  page.phoneInput(event({}, '13000000008'))
  assert.equal(page.data.sent, false)
  assert.equal(page.data.code, '')
  page.onHide()
  clock += 20000
  page.onShow()
  assert.equal(page.data.countdown, 0)
})

test('未验证手机号先跳转，返回时保留多人求助，用户再次确认才提交', async t => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 11, 6))
  const paths = wxMock()
  const f = fixture()
  const calls = []
  wx.cloud = { callFunction: async ({ data: {action, data} }) => {
    calls.push(action)
    return {result: {ok: true, data: await f.call('小徐', action, data)}}
  } }
  const form = screen('publish')
  form.chooseType(event({ index: 4 }))
  form.setData({ title: '招募摄影伙伴', body: '一起在图书馆前拍照', capacity: 3, place: '图书馆前' })
  await form.submit()
  assert.deepEqual(paths, ['/pages/auth/index?verify=1'])
  assert.deepEqual(calls, ['session'])
  await f.register('小徐')
  form.onShow()
  assert.equal(form.data.capacity, 3)
  assert.equal(form.data.title, '招募摄影伙伴')
  assert.equal(form.data.composing, true)
  assert.deepEqual(calls, ['session'])
  await form.submit()
  assert.equal(calls.filter(action => action === 'publish').length, 1)
  assert.equal(form.data.title, '')
  assert.equal(form.data.composing, false)
  const result = await f.call('小徐', 'mine', {tab: 'owned'})
  assert.equal(result.items[0].state, 'REVIEW')
  assert.equal(result.items[0].capacity, 3)
})
test('跨天开始填写时按北京时间刷新默认截止时间，超过三十天不发起验证', async t => {
  let now = Date.UTC(2026, 11, 11, 15, 58)
  t.mock.method(Date, 'now', () => now)
  const paths = wxMock()
  const form = screen('publish')
  now += 4 * 60000
  form.onShow()
  form.chooseType(event({index: 0}))
  assert.equal(form.data.day, '2026-12-13')
  assert.equal(form.data.hour, '00:02')
  form.setData({title: '周末搬书', body: '想找同学一起搬书', place: '校门口', day: form.data.maxDay, hour: '00:03'})
  await form.submit()
  assert.match(form.data.error, /30 天/)
  assert.deepEqual(paths, [])
})
test('审核中撤回求助和公开后停止招募使用对应提示，点击取消不改变状态', async () => {
  wxMock()
  const prompts = []
  wx.showModal = ({title, success}) => { prompts.push(title); success({ confirm: false }) }
  const detail = screen('demand')
  for (const state of ['REVIEW','OPEN']) {
    detail.setData({task: {state}})
    await detail.action(event({op:'end'}))
    assert.equal(detail.data.task.state, state)
    assert.equal(detail.data.error, '')
  }
  assert.deepEqual(prompts, ['撤回求助','停止招募'])
})
test('消息回执不会清空新草稿，正常发送会清空当前内容', async () => {
  wxMock()
  const chat = screen('chat')
  chat.id = 'session'
  let ack
  const sent = []
  api.call = async (action, data) => {
    if (action === 'send') {
      await new Promise(resolve => { ack = resolve })
      sent.push({ id: 'm' + sent.length, seq: sent.length + 1, body: data.body, at: Date.now() })
    }
    return { items: sent, canSend: true, more: false }
  }
  await chat.load()
  chat.input(event({}, '第一句'))
  const sending = chat.send()
  chat.input(event({}, '第二句'))
  ack()
  await sending
  assert.equal(chat.data.draft, '第二句')
  const sendingNext = chat.send()
  ack()
  await sendingNext
  assert.equal(chat.data.draft, '')
  assert.equal(chat.data.messages.length, 2)
})
test('勾选人数不会超过可用名额', () => {
  wxMock()
  const page = screen('demand')
  page.setData({ task: { left: 1, candidates: [{ application: 'A' }, { application: 'B' }] } })
  page.pick(event({ application: 'A' }))
  page.pick(event({ application: 'B' }))
  assert.deepEqual(page.data.picks, ['A'])
  page.pick(event({ application: 'A' }))
  page.pick(event({ application: 'B' }))
  assert.deepEqual(page.data.picks, ['B'])
})
test('长按收到的消息可举报，不能举报自己的消息', async t => {
  wxMock()
  t.mock.method(api,'call',async()=>({items:[{anchor:true,body:'收到的消息',at:1000}]}))
  const page = screen('chat')
  page.report(event({ id: 'one', mine: true }))
  assert.equal(page.data.sheet, null)
  await page.report(event({ id: 'two', mine: false }))
  assert.equal(page.message, 'two')
  assert.ok(page.data.sheet)
})

const media = require('../miniprogram/utils/media')
test('发布选图仅在点击后请求微信隐私授权，同意后按剩余数量选图或替换', async t => {
  wxMock()
  const steps = []
  wx.requirePrivacyAuthorize = ({success}) => { steps.push('privacy'); success() }
  wx.showActionSheet = ({success}) => { steps.push('source'); success({tapIndex:0}) }
  wx.chooseMedia = function({count,sourceType,mediaType,success}) {
    assert.equal(this,wx)
    assert.deepEqual(mediaType,['image'])
    steps.push([count,...sourceType])
    success({tempFiles:[{tempFilePath:'local'}]})
  }
  t.mock.method(media,'compress',async path => path + '-small')
  const page=screen('publish')
  page.setData({photos:['first']})
  assert.deepEqual(steps,[])
  await page.choose(event({}))
  assert.deepEqual(steps,['privacy','source',[5,'album']])
  assert.deepEqual(page.data.photos,['first','local-small'])
  await page.choose(event({index:0}))
  assert.deepEqual(steps.at(-1),[1,'album'])
  assert.equal(page.data.photos.length,2)
})
test('隐私指引被拒绝时不打开相册或强制跳设置，重新点击可继续', async () => {
  wxMock()
  let chosen=0, settings=0
  wx.requirePrivacyAuthorize=({fail})=>fail({errno:104})
  wx.openAppAuthorizeSetting=()=>{settings++}
  wx.chooseMedia=({fail})=>{chosen++;fail({errMsg:'chooseMedia:fail cancel'})}
  wx.showActionSheet=({success})=>success({tapIndex:0})
  const page=screen('publish')
  await page.choose(event({}))
  assert.equal(chosen,0)
  assert.equal(page.data.busy,false)
  wx.requirePrivacyAuthorize=({success})=>success()
  await page.choose(event({}))
  assert.equal(chosen,1)
  assert.equal(settings,0)
  assert.equal(page.data.error,'')
})
test('iPhone 相册权限明确被拒绝后才引导，用户确认才打开微信的系统设置', async () => {
  wxMock()
  let opened=0, confirm=false, modals=0
  wx.getAppAuthorizeSetting=()=>({albumAuthorized:'denied', cameraAuthorized:'authorized'})
  wx.showModal=({success,title})=>{modals++;assert.equal(title,'照片权限已关闭');success({confirm})}
  wx.openAppAuthorizeSetting=({success})=>{opened++;success()}
  wx.chooseMedia=({fail})=>fail({errMsg:'chooseMedia:fail auth deny'})
  await media.pick(1,'album')
  assert.equal(opened,0)
  confirm=true
  await media.pick(1,'album')
  assert.equal(opened,1)
  assert.equal(modals,2)
  await assert.rejects(media.pick(1,'camera'),/拍照未能打开/)
  assert.equal(modals,2)
})
test('相机被小程序单独拒绝才打开小程序设置，已允许的选图不被其他权限拦截', async () => {
  wxMock()
  let opened=0
  wx.getAppAuthorizeSetting=()=>({albumAuthorized:'authorized',cameraAuthorized:'authorized'})
  wx.getSetting=({success})=>success({authSetting:{'scope.camera':false,'scope.writePhotosAlbum':false}})
  wx.openSetting=({success})=>{opened++;success()}
  wx.showActionSheet=({success})=>success({tapIndex:1})
  wx.chooseMedia=({sourceType,count,fail,success})=>{
    if(sourceType[0]==='camera') {
      assert.equal(count,1)
      return fail({errMsg:'chooseMedia:fail auth deny'})
    }
    success({tempFiles:[{tempFilePath:'image'}]})
  }
  await media.pick(6)
  assert.equal(opened,1)
  assert.deepEqual(await media.pick(1,'album'),['image'])
  assert.equal(opened,1)
})
test('隐私声明缺项、取消及其他微信错误不会误报为手机拒绝权限',async()=>{
  wxMock()
  let modals=0
  wx.showModal=({success})=>{modals++;success({confirm:false})}
  wx.getAppAuthorizeSetting=()=>({albumAuthorized:'denied'})
  wx.chooseMedia=({fail})=>fail({errMsg:'chooseMedia:fail api scope is not declared in the privacy agreement',errno:112})
  await assert.rejects(media.pick(1,'album'),/隐私声明（112）/)
  wx.chooseMedia=({fail})=>fail({errMsg:'chooseMedia:fail cancel'})
  assert.deepEqual(await media.pick(1,'album'),[])
  wx.getAppAuthorizeSetting=()=>({albumAuthorized:'not determined'})
  wx.chooseMedia=({fail})=>fail({errno:522,errMsg:'internal: private/path'})
  await assert.rejects(media.pick(1,'album'),{message:'相册选图未能打开（522），请稍后重试'})
  assert.equal(modals,0)
})
test('九款头像可预览、取消、保存和恢复昵称首字，未触发相机、相册或图片上传',async t=>{
  wxMock()
  const page=screen('profile'), calls=[]
  const {policy} = require('../miniprogram/utils/options')
  page.setData({user:{policy,face:''},initial:'小'})
  t.mock.method(api,'call',async (op,p)=>{calls.push([op,p]);return {face:p.face||''}})
  let requested=0
  wx.requirePrivacyAuthorize=wx.chooseMedia=()=>{requested++;throw Error('头像不能调用选图')}
  assert.equal(page.data.faces.length,9)
  page.showAvatar()
  page.pickFace(event({face:'lion'}))
  assert.equal(page.data.picked,'lion')
  assert.equal(page.data.user.face,'')
  page.showAvatar()
  assert.equal(calls.length,0)
  page.showAvatar()
  assert.equal(page.data.picked,'')
  page.pickFace(event({face:'kitten'}))
  await page.saveAvatar()
  assert.equal(page.data.user.face,'kitten')
  assert.equal(page.data.choosing,false)
  page.showAvatar()
  page.pickFace(event({face:''}))
  await page.saveAvatar()
  assert.equal(page.data.user.face,'')
  assert.deepEqual(calls,[['avatar',{face:'kitten',publicConsent:true}],['avatar',{reset:true}]])
  assert.equal(requested,0)
})

test('标题、详细说明、地点逐项提示，首尾空白不计入，改对即消失，校区不代替地点',async t=>{
  wxMock()
  const page=screen('publish'), targets=[]
  page.chooseType(event({index:0}))
  wx.pageScrollTo=({selector})=>targets.push(selector)
  const ready=t.mock.method(api,'ready',async()=>false)
  const fill=(key,value)=>page.field(event({key},value))
  fill('title',' 搬书 ')
  fill('body','搬两箱书')
  fill('place','   ')
  await page.submit()
  assert.deepEqual(page.data.issues,{title:'求助标题还差 1 个字',body:'详细说明还差 1 个字',place:'请填写大致地点，例如图书馆门口'})
  assert.equal(page.data.error,'')
  fill('title','帮搬书')
  assert.equal(page.data.issues.title,'')
  await page.submit()
  assert.deepEqual(Object.keys(page.data.issues),['body','place'])
  fill('body','帮搬两箱书')
  assert.equal(page.data.issues.body,'')
  await page.submit()
  assert.deepEqual(Object.keys(page.data.issues),['place'])
  assert.deepEqual(targets,['#field-title','#field-body','#field-place'])
  assert.equal(ready.mock.callCount(),0)
  fill('place','东')
  assert.equal(page.data.issues.place,'')
  await page.submit()
  assert.deepEqual(page.data.issues,{})
  assert.equal(ready.mock.callCount(),1)
})
test('发布按原生表单的最终值核对，单项说明太短不提示补标题，隐私确认前不上传',async t=>{
  wxMock()
  const form=screen('publish')
  form.chooseType(event({index:0}))
  const ready=t.mock.method(api,'ready',async()=>true)
  const call=t.mock.method(api,'call',async()=>({id:'ok'}))
  wx.showModal=({success})=>success({confirm:false})
  const value={title:'周六帮忙搬书',body:'搬书',place:'图书馆门口'}
  await form.submit({detail:{value}})
  assert.deepEqual(form.data.issues,{body:'详细说明还差 3 个字'})
  assert.equal(ready.mock.callCount(),0)
  value.body='周六下午搬两箱书'
  await form.submit({detail:{value}})
  assert.deepEqual(form.data.issues,{})
  assert.equal(form.data.body,value.body)
  assert.equal(ready.mock.callCount(),1)
  assert.equal(call.mock.callCount(),0)
  await form.submit({detail:{value:{...value,place:'地'.repeat(37)}}})
  assert.deepEqual(form.data.issues,{place:'大致地点最多 36 个字'})
})

test('管理中心已暂停兼容没有时间的历史账号，新旧都能从列表恢复',async t=>{
  const f=fixture()
  await f.setup()
  wxMock()
  t.mock.method(api,'call',(op,p)=>f.call('管理员',op,p))
  const admin=screen('admin')
  await f.call('管理员','suspend',{id:f.who('小周'),reason:'检查历史数据'})
  const old=await f.store.get('people',f.who('小周'))
  delete old.suspendedAt
  await f.store.put('people',old)
  await f.call('管理员','suspend',{id:f.who('小白'),reason:'新记录'})
  admin.switchTo('suspended')
  await admin.refresh()
  assert.equal(admin.data.error,'')
  assert.equal(admin.data.items.length,2)
  assert.equal(admin.data.items.find(u=>u.name==='小周').time,'')
  assert.match(admin.data.items.find(u=>u.name==='小白').time,/2026-12-11/)
  for(let i=0;i<2;i++)await admin.action(event({index:0,op:'restore'}))
  assert.equal(admin.data.items.length,0)
  assert.equal((await f.call('管理员','dashboard')).suspended,0)
  admin.setData({person:f.who('小白')})
  admin.switchTo('logbook')
  await admin.refresh()
  assert.equal(admin.data.items.filter(i=>i.title==='恢复账号').length,2)
  const {date}=require('../miniprogram/utils/ui')
  for(const val of [null,undefined,'unknown',NaN,0,-1,Infinity,Number.MAX_VALUE]) assert.equal(date(val),'')
})

test('从「我的」申请和撤回，管理中心筛选、退回、取消确认及最终办结',async t=>{
  const f=fixture()
  await f.setup()
  wxMock()
  const profile=screen('profile')
  profile.getTabBar=()=>({setData(){}})
  const admin=screen('admin')
  let actor='小林'
  t.mock.method(api,'call',(op,p)=>f.call(actor,op,p))
  await f.call('小白','support',{type:'反馈',reason:'另一个待办'})
  async function request(){
    actor='小林'
    await profile.onShow()
    profile.support(event({type:'注销申请'}))
    await profile.submit({detail:{reason:''}})
    assert.ok(profile.data.cancellation.pending)
  }
  await request()
  await profile.withdrawClosure()
  assert.equal(profile.data.cancellation,null)
  await request()
  actor='管理员'
  admin.switchTo('tickets')
  await admin.toggleClosures()
  assert.equal(admin.data.items.length,1)
  await admin.action(event({index:0,op:'decline'}))
  assert.equal(admin.data.sheet.title,'退回注销申请')
  await admin.submit({detail:{reason:'请核对申请'}})
  assert.equal(admin.data.items.length,0)
  actor='小林'
  await profile.onShow()
  assert.equal(profile.data.cancellation.reason,'请核对申请')
  await request()
  actor='管理员'
  await admin.refresh()
  wx.showModal=({success})=>success({confirm:false})
  await admin.action(event({index:0,op:'closeAccount'}))
  assert.ok((await f.call('小林','session')).user)
  wxMock()
  await admin.action(event({index:0,op:'closeAccount'}))
  assert.equal(admin.data.error,'')
  assert.equal(admin.data.items.length,0)
  await admin.toggleClosures()
  assert.equal(admin.data.items[0].type,'反馈')
  actor='小林'
  await profile.onShow()
  assert.equal(profile.data.user,null)
  assert.ok(profile.data.closedAt)
})

test('误触拉黑后从通知与隐私找回，取消时名单保留，无需重新发消息',async t=>{
  const f=fixture()
  await f.setup()
  const {room}=await f.choose(await f.make(1),'小周')
  await f.call('小林','block',{room,on:true})
  wxMock()
  t.mock.method(api,'call',(op,p)=>f.call('小林',op,p))
  const p=screen('settings')
  await p.toggleBlocks()
  assert.equal(p.data.blocks[0].name,'小周')
  const e=event({key:p.data.blocks[0].key})
  wx.showModal=({success})=>success({confirm:false})
  await p.unblock(e)
  assert.equal(p.data.blocks.length,1)
  wxMock()
  await p.unblock(e)
  assert.equal(p.data.blocks.length,0)
  assert.equal((await f.call('小林','thread',{room})).canSend,true)
  assert.equal((await f.call('小周','thread',{room})).items.length,0)
  p.onHide()
  assert.equal(p.data.expanded,false)
})

test('选图 112 仅在照片旁提示，保留原图和标题，可继续纯文字发布',async t=>{
  const f=fixture()
  await f.setup()
  t.mock.method(Date,'now',()=>f.now())
  t.mock.method(api,'call',(op,p)=>f.call('小林',op,p))
  t.mock.method(api,'ready',async()=>true)
  const paths=wxMock()
  let settings=0
  wx.showActionSheet=({success})=>success({tapIndex:0})
  wx.requirePrivacyAuthorize=({success})=>success({})
  wx.chooseMedia=({fail})=>fail({errno:112,errMsg:'chooseMedia:fail api scope is not declared in the privacy agreement'})
  wx.openSetting=wx.openAppAuthorizeSetting=()=>settings++
  const pub=screen('publish')
  pub.chooseType(event({index:1}))
  pub.setData({title:'想找羽毛球搭子',body:'周末一起打羽毛球',place:'体育馆',photos:['old.jpg']})
  await pub.choose(event({index:0}))
  assert.match(pub.data.photoHint,/112/)
  assert.equal(pub.data.error,'')
  assert.equal(settings,0)
  assert.deepEqual(pub.data.photos,['old.jpg'])
  assert.equal(pub.data.title,'想找羽毛球搭子')
  pub.remove(event({index:0}))
  await pub.submit()
  assert.equal(pub.data.error,'')
  assert.equal(paths.length,1)
  assert.equal((await f.call('小林','mine')).items[0].photo,false)
})

test('消息列表里结束的空私聊没有小红点，全部已读之后仍为零',async t=>{
  const f=fixture()
  await f.setup()
  const task=await f.make(1)
  const {room}=await f.choose(task,'小周')
  await f.call('小林','rematch',{room,id:task.id})
  wxMock()
  const app={refreshInbox(){}}
  global.getApp=()=>app
  t.after(()=>{delete global.getApp})
  t.mock.method(api,'call',(op,p)=>f.call('小周',op,p))
  const page=screen('notice')
  await page.onShow()
  assert.equal(page.data.items[0].unreadCount,0)
  assert.equal(page.data.items[0].active,false)
  await page.clear()
  assert.equal(page.data.items[0].unreadCount,0)
})

test('私聊举报预览后先取消再确认，管理端按工单展开和收起，返回时清除证据',async t=>{
  wxMock()
  const f=fixture()
  await f.setup()
  const {room}=await f.choose(await f.make(1),'小周')
  await f.call('小林','send',{room,body:'你现在有空吗'})
  await f.call('小周','send',{room,body:'现在出发'})
  let actor='小林'
  t.mock.method(api,'call',(op,p)=>f.call(actor,op,p))
  const chat=screen('chat')
  chat.id=room
  await chat.load()
  await chat.report(event({mine:false,id:chat.data.messages[1].id}))
  assert.equal(chat.data.sheet.transcript.length,2)
  assert.equal(chat.data.sheet.fields[0].value,'single')
  const payload={detail:{scope:'context',reason:'请核对'}}
  wx.showModal=({success})=>success({confirm:false})
  await chat.submit(payload)
  assert.equal((await f.call('管理员','queue',{tab:'tickets'})).items.length,0)
  wxMock()
  await chat.submit(payload)
  actor='管理员'
  const admin=screen('admin')
  admin.switchTo('tickets')
  await admin.refresh()
  assert.equal(admin.data.items[0].contextCount,2)
  const e=event({id:admin.data.items[0].id})
  await admin.evidenceAction(e)
  assert.ok(admin.data.evidence[1].anchor)
  assert.equal(admin.data.evidence[0].reporter,true)
  await admin.evidenceAction(e)
  assert.equal(admin.data.evidence.length,0)
  await admin.evidenceAction(e)
  admin.onHide()
  assert.equal(admin.data.evidence.length,0)
})

test('选图边界、等比例压缩、超限重试与混合选图保留成功项',async t=>{
  wxMock()
  const sizes={ok:5*1024*1024,big:5*1024*1024+1,first:240*1024+1,second:240*1024}
  const output=[]
  const canvas={
    createImage:()=>({width:3200,height:1600,set src(_){this.onload()}}),
    getContext:()=>({fillRect(){},drawImage(){}})
  }
  wx.getImageInfo=({success})=>success({width:3200,height:1600})
  wx.getFileSystemManager=()=>({statSync:path=>({size:sizes[path]})})
  wx.createSelectorQuery=()=>({select(){return this},node(cb){cb({node:canvas});return this},exec(){}})
  wx.canvasToTempFilePath=({destWidth,destHeight,success})=>{
    output.push([destWidth,destHeight])
    success({tempFilePath:output.length===1?'first':'second'})
  }
  t.mock.method(media,'pick',async()=>['big','ok'])
  const page=screen('publish')
  await page.choose(event({}))
  assert.deepEqual(page.data.photos,['second'])
  assert.match(page.data.photoHint,/5 MB/)
  assert.deepEqual(output,[[1280,640],[1080,540]])
  assert.equal(canvas.width,1)
  sizes.second++
  await assert.rejects(media.compress('ok'),/裁剪/)
  assert.equal(canvas.height,1)
})

test('审核入口跳过概览，逐张核对，错误、过期回调和未解码均不放行',async t=>{
  const nav=wxMock()
  const profile=screen('profile')
  profile.setData({admin:true,user:{policy:require('../miniprogram/utils/options').policy}})
  profile.reviewQueue()
  assert.deepEqual(nav,['/pages/admin/index?tab=review'])
  const queue=screen('admin')
  const id='a'.repeat(24)
  let approved=0
  const cleaned=[]
  wx.env={USER_DATA_PATH:'local'}
  wx.getFileSystemManager=()=>({writeFile:({success})=>success(),unlinkSync:path=>cleaned.push(path)})
  t.mock.method(api,'call',async op=>{
    if(op==='queue')return {items:approved?[]:[{id,photo:true,photoCount:2,ownerName:'林',state:'REVIEW'}],more:false}
    if(op==='review'){approved++;return true}
    if(op==='picture')return 'abcd'
    if(op!=='deliverReview')throw Error('不应发起 '+op)
  })
  queue.onLoad({tab:'review'})
  await queue.onShow()
  const approve=()=>queue.action(event({index:0,op:'approve'}))
  const click=()=>queue.photo(event({index:0}))
  await click()
  const row=()=>queue.data.items[0]
  const decoded=(pic,type='load',src=row().preview[pic])=>queue.imageState({...event({index:0,pic,src}),type})
  const old=row().preview.slice()
  assert.equal(old.length,2)
  decoded(0);decoded(0)
  await approve()
  assert.equal(approved,0)
  decoded(1)
  assert.equal(row().reviewReady,true)
  decoded(1,'error')
  await approve()
  assert.equal(approved,0)
  await click()
  assert.deepEqual(cleaned,old)
  decoded(1,'load',old[1])
  decoded(0)
  assert.equal(row().reviewReady,false)
  decoded(1)
  await approve()
  assert.equal(approved,1)
  assert.equal(cleaned.length,4)
})

test('大厅翻页只发送新增卡片，统计一次更新，筛选重置无旧卡片',async t=>{
  wxMock()
  global.getApp=()=>({})
  t.after(()=>{delete global.getApp})
  const hall=screen('hall'),patches=[]
  hall.selectComponent=()=>null
  const set=hall.setData.bind(hall)
  hall.setData=p=>{patches.push(p);set(p)}
  t.mock.method(api,'call',async(_,p)=>({
    items:[{id:p.offset?'bbb':'aaa',ownerName:'同学'}],more:!p.offset,
    overview:!p.offset?{counts:[21],active:2,fresh:1}:null
  }))
  await hall.load(true)
  await hall.load(false)
  assert.deepEqual(hall.data.numbers,[21,2,1])
  assert.deepEqual(hall.data.items.map(x=>x.id),['aaa','bbb'])
  assert.equal(patches.filter(p=>'items' in p).length,1)
  assert.equal(patches.filter(p=>'numbers' in p).length,1)
  assert.equal(patches.at(-1)['items[1]'].id,'bbb')
  await hall.reset()
  assert.deepEqual(hall.data.items.map(x=>x.id),['aaa'])
})

test('从预览返回先复核详情权限，已加载照片复用，失去权限即清理',async t=>{
  wxMock()
  const removed=[], id='b'.repeat(24)
  let count=0,blocked=false
  wx.env={USER_DATA_PATH:'temp'}
  wx.getFileSystemManager=()=>({writeFile:({success})=>success(),unlink:({filePath})=>removed.push(filePath)})
  t.mock.method(api,'call',async op=>{
    if(blocked)throw Error('已停止公开')
    if(op==='picture'){count++;return 'abcd'}
    return {id,ownerName:'小李',photo:true,photoCount:1,state:'OPEN'}
  })
  const page=screen('demand')
  page.onLoad({id})
  await page.load()
  const original=page.data.photos.slice()
  await page.load()
  assert.equal(count,1)
  assert.equal(original.length,1)
  assert.deepEqual(removed,[])
  blocked=true
  await page.load()
  assert.deepEqual(removed,original)
  assert.deepEqual(page.data.photos,[])
  assert.equal(page.data.task,null)
})

test('启动清理只删除上次遗留的求助图，异步返回时保留新图及其他文件',t=>{
  wxMock()
  const removed=[], prefix='mutual-'+'a'.repeat(24)+'-'
  let app,done
  global.App=value=>{app=value}
  t.after(()=>{delete global.App})
  wx.env={USER_DATA_PATH:'temp'}
  wx.getFileSystemManager=()=>({
    readdir:({success})=>{done=success},unlink:({filePath})=>removed.push(filePath)
  })
  const path=require.resolve('../miniprogram/app')
  delete require.cache[path]
  require(path)
  app.onLaunch()
  done({files:[prefix+'123-0.jpg',prefix+Date.now()+'-1.jpg','other.jpg',prefix+'12-9.jpg']})
  assert.deepEqual(removed,['temp/'+prefix+'123-0.jpg'])
})
test('审核刷新后旧照片回调不能恢复预览或放开同意按钮',async t=>{
  wxMock()
  const page=screen('admin')
  page.onLoad({tab:'review'})
  let finish
  const task={id:'d'.repeat(24),ownerName:'同学',photo:true,photoCount:1}
  t.mock.method(api,'call',async op=>{
    if(op==='picture')return new Promise(resolve=>{finish=resolve})
    return {items:[task],more:false}
  })
  await page.onShow()
  const pending=page.photo(event({index:0}))
  await page.refresh()
  finish('abcd')
  await pending
  assert.ok(!page.data.items[0].preview)
  assert.ok(!page.data.items[0].reviewReady)
  assert.equal(page.data.busy,false)
  page.onHide()
  assert.deepEqual(page.data.items,[])
})
