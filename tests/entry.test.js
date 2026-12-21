const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { policy } = require('../cloudfunctions/mutual/options')
const domain = require('../cloudfunctions/mutual/service')
const { smsService } = require('../cloudfunctions/mutual/sms')

function localEntry(limit = '10') {
  const docs = new Map()
  const context = { APPID: 'app-one', OPENID: 'account-a' }
  const reviews = []
  const db = {
    command:{lt:n=>n},
    collection(table) {
      return {
        doc(id) {
          const key = table + ':' + id
          return {
            async get() { return { data: docs.get(key) || null } },
            async set({ data }) { docs.set(key, structuredClone(data)) },
            async remove() { docs.delete(key) }
          }
        }
      }
    },
    async runTransaction(fn) { return fn(db) }
  }
  const cloud = {
    init() {},
    database: () => db,
    getWXContext: () => context,
    openapi: {
      security: {
        async msgSecCheck(params) {
          reviews.push(params)
          return { result: { suggest: params.content.includes('复核样本') ? 'review' : 'pass' } }
        }
      }
    }
  }
  const mod = {}
  const source = fs.readFileSync(require.resolve('../cloudfunctions/mutual/index'), 'utf8')
  const sms = { smsService: (db, env) => smsService(db, env, Date.now, () => ({
    send: async () => {}, check: async (_, code) => code === '052741'
  })) }
  const dependencies = { 'wx-server-sdk': cloud, './media':require('../cloudfunctions/mutual/media'), './push':require('../cloudfunctions/mutual/push'), './service': domain, './sms': sms }
  vm.compileFunction(source, ['require', 'exports', 'process'])(name => dependencies[name], mod,
    { env: { ADMIN_IDS: domain.digest('app-one:account-b'), PNVS_KEY_ID: 'local',
      PNVS_KEY_SECRET: 'fixture', PNVS_SIGN_NAME: 'mock', PNVS_TEMPLATE_CODE: '100001', SMS_MAX_SENDS: limit } })
  const call = (action, data = {}) => mod.main({ action, data })
  return { call, context, docs, reviews, db, cloud, main:mod.main, dependencies }
}

test('云函数入口按微信上下文识别账号，未授权用户保持访客状态', async () => {
  const { call, context } = localEntry()
  assert.equal((await call('session')).data.admin, false)
  context.OPENID = 'account-b'
  const operator = await call('session')
  assert.equal(operator.data.admin, true)
  assert.equal(operator.data.user, null)
  context.OPENID = ''
  assert.equal((await call('session')).ok, false)
})

const proof = { phone: '13000000009', smsConsent: true, code: '052741', policy }
test('微信托管触发器只能按过期记录清理，客户端伪造来源和文件名无效',async()=>{
  const {main,context,docs,cloud,db,dependencies}=localEntry()
  const event={SOURCE:'wx_trigger',TriggerName:'mutualTick',cleanupPath:'other'}
  const removed=[]
  const id='a'.repeat(24),path='part-'+'b'.repeat(24)
  docs.set('pictures:'+id,{id,stage:true,discard:true,expires:0,cleanupPath:path})
  const collection=db.collection
  db.collection=table=>({...collection(table),where(filter){
    assert.equal(table,'pictures')
    assert.equal(filter.stage,true)
    return {orderBy(){return this},skip(){return this},limit(){return this},
      async get(){return {data:[docs.get('pictures:'+id)]}}}
  }})
  dependencies['@cloudbase/node-sdk']={SYMBOL_CURRENT_ENV:'test',init:({env})=>{
    assert.equal(env,'test')
    return {async getUploadMetadata({cloudPath}){return {data:{fileId:'cloud://test/'+cloudPath}}}}
  }}
  cloud.deleteFile=async({fileList})=>{removed.push(...fileList);return {fileList:[{status:0}]}}
  context.OPENID=''
  assert.equal((await main(event)).ok,false)
  context.SOURCE='wx_client'
  assert.equal((await main(event)).ok,false)
  context.SOURCE='wx_trigger'
  assert.equal((await main({...event,action:'hideTask'})).ok,false)
  assert.equal(removed.length,0)
  assert.equal((await main(event)).cleanup,true)
  assert.deepEqual(removed,['cloud://test/mutual/'+path+'.bin'])
  assert.equal(docs.has('pictures:'+id),false)
})
test('照片分段和保存遇到 -501001 仅重试一次，丢失事务回执也不会重复写入和计数',async t=>{
  const {call,db,docs,cloud}=localEntry()
  await call('sendSms',proof)
  assert.ok((await call('register',{...proof,name:'小林'})).ok)
  const log=[]
  t.mock.method(console,'error',(...args)=>log.push(args))
  let writes=0,failures=1,attempts=0
  cloud.uploadFile=async({cloudPath})=>{writes++;return {fileID:cloudPath}}
  const transaction=db.runTransaction
  db.runTransaction=async fn=>{
    attempts++
    const result=await transaction(fn)
    if(failures>0){
      failures--
      throw Object.assign(Error('测试敏感字段'),{errCode:-501001})
    }
    return result
  }
  const input={publicConsent:true,token:'a'.repeat(24),total:8,offset:0,data:'/9j/4P/Z'}
  const first=await call('uploadPart',input)
  assert.equal(attempts,2)
  assert.ok(first.ok)
  failures=1
  const saved=await call('finishPhoto',{id:first.data.id,publicConsent:true})
  assert.ok(saved.ok)
  assert.equal(writes,1)
  assert.equal([...docs.keys()].filter(k=>k.startsWith('pictures:')).length,1)
  assert.equal(docs.get('people:'+domain.digest('app-one:account-a')).imageCount,1)
  failures=3
  attempts=0
  const error=await call('uploadPart',{...input,token:'b'.repeat(24)})
  assert.equal(attempts,2)
  assert.equal(error.ok,false)
  assert.match(error.message,/分段上传失败.*-501001/)
  assert.deepEqual(log.map(l=>l[1]),['uploadPart','finishPhoto','uploadPart','uploadPart'])
  assert.doesNotMatch(JSON.stringify([log,error]),/测试敏感字段|account-a|aaaaaaaa|9j\/4P/)
})
test('云函数入口核对微信应用、处理文字复核结果，不保存手机号和验证码', async () => {
  const { call, docs, reviews, context } = localEntry()
  const registration = { name: '小李', ...proof }
  assert.equal((await call('register', { ...registration, name: '复核样本' })).ok, false)
  assert.equal(docs.size, 0)
  assert.equal((await call('sendSms', proof)).ok, true)
  context.APPID = 'another-app'
  assert.equal((await call('register', registration)).ok, false)
  context.APPID = 'app-one'
  assert.equal((await call('register', registration)).ok, true)
  assert.equal(docs.size, 3)
  assert.equal(reviews.at(-1).openid, 'account-a')
  assert.equal(reviews.at(-1).version, 2)
  assert.equal((await call('session')).data.user.name, '小李')
  assert.doesNotMatch(JSON.stringify([...docs.values()]), /13000000009|account-a|"052741"/)
})

test('微信登录和账号编辑不调用手机接口，只有成功核验后才能参与', async () => {
  const { call, docs } = localEntry()
  const info = { name: '小李', verifiedAt: 12, admin: true, policy }
  assert.equal((await call('edit', info)).ok, false)
  assert.equal((await call('login', { ...info, policy: 'old' })).ok, false)
  assert.equal((await call('login', { ...info, name: '复核样本' })).ok, false)
  assert.equal(docs.size, 0)
  assert.equal((await call('login', info)).ok, true)
  assert.equal((await call('edit', { ...info, code: 'valid' })).ok, true)
  const session = (await call('session')).data
  assert.equal(session.admin, false)
  assert.equal(session.user.verified, false)
  for (const op of ['publish', 'apply', 'send', 'select']) {
    assert.match((await call(op, info)).message, /验证手机号/)
  }
  assert.equal((await call('sendSms', proof)).ok, true)
  assert.equal((await call('register', { ...info, ...proof, code: '111111' })).ok, false)
  assert.equal((await call('session')).data.user.verified, false)
  assert.equal((await call('register', { ...info, ...proof })).ok, true)
  assert.equal((await call('edit', { name: '小李同学', policy })).ok, true)
  assert.equal((await call('session')).data.user.verified, true)
  assert.equal(docs.size, 3)
  assert.doesNotMatch(JSON.stringify([...docs.values()]), /13000000009|account-a|"052741"/)
})

test('已登录用户只核验手机号，不重复审核文字或从旧页面覆盖新资料', async () => {
  const { call, reviews } = localEntry()
  await call('login', { name: '小李', policy })
  await call('sendSms', proof)
  await call('edit', { name: '小李同学', bio: '课后有空', policy })
  const count = reviews.length
  assert.equal((await call('register', { ...proof, name: '旧昵称', bio: '复核样本' })).ok, true)
  const { user } = (await call('session')).data
  assert.equal(user.verified, true)
  assert.equal(user.name, '小李同学')
  assert.equal(user.bio, '课后有空')
  assert.equal(reviews.length, count)
})

test('未设置正数总额度时可登录，云函数拒绝发信和伪造验证', async () => {
  const { call, docs } = localEntry('0')
  assert.equal((await call('session')).data.smsAvailable, false)
  assert.equal((await call('login', { name: '小李', policy })).ok, true)
  assert.equal((await call('sendSms', proof)).ok, false)
  assert.equal((await call('register', { ...proof, name: '小李', verifiedAt: 1 })).ok, false)
  assert.equal((await call('session')).data.user.verified, false)
  assert.equal(docs.size, 1)
})

test('大厅按文档主键合并整页头像查询，匿名和下一页不取头像',async()=>{
  const {db,call}=localEntry()
  const collection=db.collection,queries=[]
  db.command.in=ids=>({ids})
  db.command.gt=n=>({gt:n})
  db.collection=table=>({...collection(table),where(filter){
    let fields
    return {
      orderBy(){return this},skip(){return this},limit(){return this},
      field(value){fields=value;return this},
      async get(){
        queries.push({table,filter,fields})
        const rows=table==='asks'?Array.from({length:21},(_,i)=>({
          id:String(i+1),owner:'owner'+i,ownerName:'同学'+i,anonymous:i===0,capacity:2,chosen:[],
          applicants:[],body:'正文',until:Date.now()+30000,state:'OPEN',search:'查询内容'
        })):filter._id.ids.map(id=>({id,face:'lion',phoneBinding:'不要返回'}))
        return {data:rows.map(t=>Object.fromEntries(Object.entries(t).filter(([k])=>fields[k])))}
      }
    }
  }})
  const res=await call('hall')
  assert.ok(res.ok)
  assert.equal(res.data.items.length,20)
  assert.equal(res.data.more,true)
  assert.equal(res.data.items[0].face,'')
  assert.equal(res.data.items[0].ownerName,'匿名同学')
  assert.ok(res.data.items.slice(1).every(row=>row.face==='lion'))
  assert.deepEqual(queries.map(q=>q.table),['asks','people'])
  assert.deepEqual(Object.keys(queries[1].fields),['id','face'])
  assert.deepEqual(Array.from(queries[1].filter._id.ids),Array.from({length:19},(_,i)=>'owner'+(i+1)))
  assert.ok(!JSON.stringify(res).includes('不要返回'))
})
