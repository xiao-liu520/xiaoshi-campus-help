const cloud = require('wx-server-sdk')
const { storage, cleanup } = require('./media')
const { notifications } = require('./push')
const { service, HelpError, digest } = require('./service')
const { smsService } = require('./sms')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV, throwOnNotFound: false })
const database = cloud.database({ throwOnNotFound: false })
const cmd = database.command

function conditions(filter) {
  const where = {}
  for (const [k,v] of Object.entries(filter)) {
    if (typeof v !== 'object') where[k] = v
    else if ('gt' in v) where[k] = cmd.gt(v.gt)
    else if ('lt' in v) where[k] = cmd.lt(v.lt)
    else if ('oneOf' in v) where[k] = cmd.in(v.oneOf)
    else if ('exclude' in v) where[k] = cmd.nin(v.exclude)
    else where[k] = database.RegExp({ regexp:v.includes.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'), options:'i' })
  }
  return where
}

function store(client) {
  return {
    async get(table, id) {
      const { data } = await client.collection(table).doc(id).get()
      if (!data) return null
      const { _id, ...record } = data
      return record
    },
    async put(table, row) {
      await client.collection(table).doc(row.id).set({ data: row })
    },
    async remove(table,id) { await client.collection(table).doc(id).remove() },
    async list(table, filter, field, direction, offset, limit, fields) {
      // 服务层的 id 与文档主键相同，按主键批量查询内置头像。
      const where = conditions(filter)
      if(table==='people' && filter.id?.oneOf){
        where._id=where.id
        delete where.id
      }
      const base = client.collection(table).where(where)
      const query = (field ? base.orderBy(field,direction) : base).orderBy('_id',direction).skip(offset).limit(limit)
      const result = await (fields ? query.field(Object.fromEntries(fields.map(k=>[k,true]))) : query).get()
      return result.data
    },
    async overview(filter, midnight) {
      const $ = cmd.aggregate
      const asks = client.collection('asks')
      const {state,until,...scope} = filter
      const [groups, active] = await Promise.all([
        asks.aggregate().match(conditions(filter)).group({
          _id:{category:'$category',today:$.gte(['$created',midnight])},
          total:$.sum(1)
        }).end(),
        asks.where({...conditions(scope), 'chosen.done':false, state:cmd.in(['OPEN','MATCHED'])}).count()
      ])
      return {groups:groups.list, active:active.total}
    },
    atomic(fn) { return database.runTransaction(tx => fn(store(tx))) }
  }
}
exports.main = async event => {
  const { OPENID, APPID, SOURCE } = cloud.getWXContext()
  const db = store(database)
  const admins = (process.env.ADMIN_IDS || '').split(',').map(v=>v.trim()).filter(v=>/^[a-f0-9]{28}$/.test(v))
  const files=storage(cloud,async cloudPath=>{
    // 仅在回收未登记成功的文件时解析当前环境的文件编号，不上传、下载或透传签名。
    const tcb=require('@cloudbase/node-sdk')
    const app=tcb.init({env:tcb.SYMBOL_CURRENT_ENV})
    const result=await app.getUploadMetadata({cloudPath})
    return result.data?.fileId
  })
  const push=notifications({db,cloud,env:process.env,openid:OPENID,admins})
  if(!OPENID && process.env.TRIGGER_SRC==='timer' && event.TriggerName==='mutualTick') {
    await Promise.all([push.overdue(),cleanup(db,files,Date.now()),push.drain()])
    return {ok:true}
  }
  // 微信托管定时器由网关标识为 wx_trigger。只看可信上下文，不信任客户端传入的来源。
  // 此分支仅清理服务端已过期的文件，不执行通知、注销或其他业务请求。
  if(!OPENID && !event.action && (SOURCE==='wx_trigger' || process.env.TRIGGER_SRC==='timer')) {
    await cleanup(db,files,Date.now())
    return {ok:true,cleanup:true}
  }
  if (!OPENID || !APPID) return { ok: false, message: '请从微信小程序打开' }
  const run = service({
    db, sms: smsService(db, process.env), admins, files, push,
    async screen(content, scene) {
      const check = await cloud.openapi.security.msgSecCheck({ version: 2, scene, openid: OPENID,
        content })
      if (check.result?.suggest !== 'pass') throw new HelpError('内容暂未通过检查，请修改后重试')
    }
  })
  const {action,data}=event
  const uid=digest(APPID + ':' + OPENID)
  const photo=action==='uploadPart' || action==='finishPhoto'
  // 仅这两个操作带有可重放的上传标识。绝不自动重放普通提交、短信等写操作。
  for(let attempt=1; ;attempt++) {
    try {
      return {ok:true,data:await run(uid,action,data)}
    } catch (err) {
      if (err instanceof HelpError) return { ok: false, message: err.message }
      if(photo) {
        const value=String(err.errCode ?? err.code ?? '')
        const code=/^-?\d{1,8}$/.test(value)?value:''
        const offset=action==='uploadPart' && Number.isSafeInteger(data?.offset)?data.offset:null
        console.error('mutual',action,{offset,attempt,code:code||'unknown'})
        if(attempt===1 && code==='-501001')continue
        const stage=action==='uploadPart'?'照片分段上传失败':'照片保存失败'
        return {ok:false,message:stage+(code?'（'+code+'）':'')+'，请稍后重试'}
      }
      console.error('mutual', err.errCode || err.code || err.name)
      return { ok: false, message: '服务暂不可用，请稍后重试或联系运营方' }
    }
  }
}
