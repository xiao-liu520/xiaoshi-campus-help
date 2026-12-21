const crypto = require('node:crypto')
const { categories, campuses, anyCampus, gratitude, policy, photoPart, faces: presets } = require('./options')

const { operations, day, rows, readContact, canHide } = require('./operations')
const { media, limitBytes } = require('./media')
const { closures } = require('./closure')
const { evidenceTools } = require('./evidence')
const SIZE = 20
const cardFields=['id','owner','title','campus','category','place','until','created','ownerName','anonymous',
  'hidden','photoCount','photo','state','capacity','chosen','applicants','stopped','body']
const id = () => crypto.randomBytes(12).toString('hex')
const digest = value => crypto.createHash('sha256').update(value).digest('hex').slice(0, 28)
class HelpError extends Error {}

function ensure(ok, message) { if (!ok) throw new HelpError(message) }

function text(value, max, min = 1) {
  const s = typeof value === 'string' ? value.trim() : ''
  ensure(s.length >= min && s.length <= max, '请填写 ' + min + ' 至 ' + max + ' 个字')
  return s
}

function choice(v, list) {
  ensure(list.includes(v), '请选择有效选项')
  return v
}

function key(v) {
  ensure(typeof v === 'string' && /^[a-f0-9]{24,28}$/.test(v), '记录编号有误')
  return v
}

function publicText(s) {
  ensure(!/(?:1[3-9]\d[ -]?\d{4}[ -]?\d{4}|微信号|加微信|加微|手机号码|取件码[:：]?\s*\d|[\w.+-]+@[\w.-]+\.\w{2,})/i.test(s),
    '请移除联系方式、取件码等私人信息')
  ensure(!/(?:付费|有偿|报酬|报价|收款|佣金|转账|代考|代写|刷单|兼职招聘|[¥￥]\s*\d|\d+(?:\.\d+)?\s*[元块])/i.test(s), '仅支持无偿校园互助，请调整内容')
}

function state(task, now) {
  if (['OPEN', 'REVIEW'].includes(task.state) && task.until <= now) {
    if (task.chosen.some(c => !c.done)) return 'MATCHED'
    return task.chosen.length ? 'SOLVED' : 'EXPIRED'
  }
  return task.state
}

function summary(task, now) {
  const { id, title, campus, category, place, until, created, ownerName } = task
  return {
    id,
    title,
    campus,
    category,
    place,
    until,
    created,
    ownerName: task.anonymous ? '匿名同学' : ownerName,
    anonymous: !!task.anonymous,
    hidden: !!task.hidden,
    photoCount: task.photoCount || (task.photo ? 1 : 0),
    state: state(task, now),
    capacity: task.capacity,
    filled: task.chosen.length,
    count: task.applicants.length,
    photo: !!task.photo,
    waiting: !task.stopped && task.until > now && task.state === 'MATCHED'
  }
}

// 只下发内置款式编号，旧版上传的图片不再显示。
function faceOf(user) {
  return typeof user?.face === 'string' && Object.prototype.hasOwnProperty.call(presets, user.face) ? user.face : ''
}

function badge(user) {
  const thanks = user.thanks || 0
  return {
    name: user.name,
    face: faceOf(user),
    bio: user.bio,
    helped: user.helped,
    thanks,
    badge: thanks >= 10 ? '校园热心同学' : thanks >= 3 ? '热心帮手' : ''
  }
}

const blockKey = (uid, peer) => digest('block:' + uid + ':' + peer)
function isBlocked(a, b) {
  return !!(a.blocks?.includes(b.id) || b.blocks?.includes(a.id))
}

// 会话列表、角标、全部已读和进入私聊共用条件。旧空会话没有 sender 和 seen。
function unreadCount(room, uid) {
  if (!room.sender || room.sender===uid || !(room.seq>0) || room.seen>=room.seq) return 0
  return room.unreadCount>0 ? room.unreadCount : 1
}

function page(rows) { return { items: rows.slice(0, SIZE), more: rows.length > SIZE } }

function notice(tx, to, title, detail, now, target = {}) {
  return tx.put('notices', { id: id(), to, title, detail, at: now, read: false,
    ...target, ...(target.kind ? {dispatch:true} : {}) })
}
async function must(db, collection, record) {
  const row = await db.get(collection, key(record))
  ensure(row, '记录不存在或已移除')
  ensure(collection!=='people' || !row.closing,'账号正在办理注销')
  return row
}
async function users(db, ids) {
  const records = await Promise.all([...new Set(ids)].map(k => db.get('people', k)))
  return new Map(records.filter(Boolean).map(u => [u.id, u]))
}

function service({ db, sms, screen, admins, files, push, now = Date.now }) {
  const {board,adminPage,log}=operations({db,sms,admins,screen,id,ensure,must,choice,text,state,summary,notice,publicText})
  async function management(tx, from, title, detail, time, tab, subject, target='') {
    for(const admin of new Set(admins)) {
      if(admin===from || admin===target) continue
      await notice(tx,'admin-'+admin,title,detail,time,{kind:'admin',tab,subject})
    }
  }
  const reports=evidenceTools({db,ensure,must,digest,notice,log})
  const close=closures({db,admins,id,digest,ensure,must,text,log,notice})
  const images=media({db,files,ensure,id,must})
  // 直接下架和举报处理共用一条事务路径，避免只从大厅移除、私聊却还能发送。
  async function hideTask(tx, actor, task, reason, time) {
    const user=await must(tx,'people',actor)
    ensure(admins.includes(actor) && !user.suspended && user.policy===policy,'仅有效管理员可下架')
    ensure(!task.hidden,'该求助已下架，请刷新')
    const active=task.chosen.filter(c=>!c.done)
    const rooms=[]
    for(const c of active) {
      const room=await must(tx,'rooms',c.room)
      ensure(room.ask===task.id,'对接记录不一致，请核实')
      rooms.push(room)
    }
    for(const room of rooms)await tx.put('rooms',{...room,active:false,updated:time})
    await tx.put('asks',{...task,hidden:true,stopped:true,state:'CLOSED',reason,
      hiddenAt:time,hiddenBy:actor,chosen:task.chosen.filter(c=>c.done)})
    await notice(tx,task.owner,'求助已下架','《'+task.title+'》'+reason,time,{ask:task.id})
    for(const c of active)await notice(tx,c.user,'参与的求助已下架','对接已结束，可查看聊天记录。',time,{room:c.room})
    await log(tx,actor,time,'下架求助',task.id,reason)
  }
  async function avatars(list) {
    const ids=[...new Set(list.filter(t=>!t.anonymous && t.owner).map(t=>t.owner))]
    const rows=ids.length ? await db.list('people',{id:{oneOf:ids}},null,'asc',0,ids.length,['id','face']) : []
    const people=new Map(rows.map(row=>[row.id,row]))
    return list.map(t=>t.anonymous?'':faceOf(people.get(t.owner)))
  }
  return async (root, action, p = {}) => {
    key(root)
    if (action === 'operatorContact') return readContact(db)
    if (action === 'inbox' && p.withContact === true) {
      const [box, contact] = await Promise.all([run(root, action, p), readContact(db)])
      return { ...box, contact }
    }
    return run(root, action, p)
  }
  async function run(root, action, p) {
    const time = now()
    const {uid,me,closedAt}=await close.identify(root)
    const admin = admins.includes(uid)
    if(me?.closing && action!=='hall') {
      if(action==='session') return {id:uid,admin:false,user:null,closing:true,closedAt:0,cancellation:null,policy}
      if(action==='inbox') return {system:0,chat:0,admin:0,canManage:false,closing:true}
      throw new HelpError('注销正在办理，请在「我的」查看进度')
    }
    const offset = Number.isSafeInteger(p.offset) && p.offset >= 0 ? p.offset : 0
    const list = (table, filter, sort = 'created', direction = 'desc', fields) =>
      db.list(table, filter, sort, direction, offset, SIZE + 1, fields)
    if (action === 'session') {
      return { id: uid, admin, closing:false, closedAt:closedAt||0,
        cancellation:p.withClosure && me ? await close.status(uid) : null, user: me ? { ...badge(me), suspended: me.suspended, policy: me.policy,
        verified: !!me.phoneBinding, legacy: !!me.verifiedAt && !me.phoneBinding } :
          null, policy, smsAvailable: !!sms }
    }
    if (action === 'hall') {
      const filter = { state: 'OPEN', until: { gt: time } }
      // 大厅按具体校区浏览时也显示不限校区的求助。管理端按原始发布范围精确筛选。
      if (p.campus) {
        const campus=choice(p.campus,campuses)
        filter.campus=campus===anyCampus?anyCampus:{oneOf:[campus,anyCampus]}
      }
      if (p.q) filter.search = { includes: text(p.q, 32) }
      if (me?.blocks?.length) filter.owner = {exclude:me.blocks}
      if (p.size === 'solo') filter.capacity = 1
      if (p.size === 'group') filter.capacity = {gt:1}
      const feed = { ...filter }
      if (p.category) feed.category = choice(p.category, categories)
      const soon = p.sort === 'until'
      const midnight = Math.floor((time + 28800000) / 86400000) * 86400000 - 28800000
      const [result, stats, bulletins] = await Promise.all([
        list('asks', feed, soon ? 'until' : 'created', soon ? 'asc' : 'desc',cardFields).then(async rows=>{
          const feedPage=page(rows)
          const faces=await avatars(feedPage.items)
          feedPage.items=feedPage.items.map((t,i)=>({face:faces[i],
            ...summary(t,time),excerpt:t.body.slice(0,88),own:t.owner===uid
          }))
          return feedPage
        }),
        offset === 0 && p.overview ? db.overview(filter,midnight) : null,
        offset === 0 && p.overview ? board(true,time) : []
      ])
      if (stats) {
        const counts = categories.map(() => 0)
        let open = 0, fresh = 0
        for (const {_id,total} of stats.groups) {
          counts[categories.indexOf(_id.category)] += total
          open += total
          if (_id.today) fresh += total
        }
        result.overview = {bulletins,counts:[open,...counts], active:stats.active, fresh, face:me?.closing?'':faceOf(me), initial:me?.closing?'':me?.name?.slice(0,1) || ''}
      }
      return result
    }
    if (action === 'sendSms' || action === 'register') {
      ensure(!me?.suspended, '账号已暂停使用，请联系运营方')
      ensure(!me?.phoneBinding, '此账号已经验证，请返回上一页')
      ensure(p.policy === policy && p.smsConsent === true, '请先同意当前隐私指引及短信验证用途')
      ensure(sms, '短信验证暂未启用，仍可使用微信登录和浏览大厅')
      if (action === 'sendSms') return sms.send(uid, p.phone)
    }
    if (action === 'login' || action === 'register' || action === 'edit') {
      ensure(!me?.suspended, '账号已暂停使用，请联系运营方')
      ensure(p.policy === policy, '请先阅读并同意当前用户协议与隐私指引')
      if (action === 'edit') ensure(me, '请先完成微信登录')
      if (action === 'login') ensure(!me, '已登录，请返回个人中心')
      const verify = action === 'register'
      // 已登录账号只更新核验状态，不重审或覆盖已保存的昵称与简介。
      let profile
      if (!verify || !me) {
        const name = text(p.name, 16, 2)
        const bio = text(p.bio, 80, 0)
        publicText(name + ' ' + bio)
        await screen(name + ' ' + bio, 1)
        profile = { name, bio }
      }
      const consume = verify ? await sms.check(uid, p.phone, p.code) : null
      return db.atomic(async tx => {
        const old = await tx.get('people', uid)
        ensure(!old?.suspended && !old?.closing && !!old === !!me, '账号状态已发生变化')
        if(!old) await close.validateLogin(tx,root,uid)
        const user = { ...(old || { id: uid, ...(root!==uid?{root}:{}), created: time, blocks: [], helped: 0, thanks: 0,
            suspended: false }), ...profile, policy, accepted: time }
        if (verify) {
          ensure(!old?.phoneBinding, '此账号已经验证，请返回上一页')
          user.phoneBinding = await consume(tx)
          user.verifiedAt = now()
        }
        await tx.put('people', user)
        return badge(user)
      })
    }
    if (action === 'detail' || action === 'picture') {
      const task = await must(db, 'asks', p.id)
      const owner = task.owner === uid
      const mine = task.applicants.find(a => a.user === uid)
      const status = state(task, time)
      const pair = task.chosen.find(c => c.user === uid)
      const helper = !!pair
      const manager=!!(admin && me && !me.suspended && me.policy===policy)
      ensure(manager || owner || mine || helper || status === 'OPEN', '该求助已停止公开')
      if(task.hidden && !owner && !manager) {
        ensure(action!=='picture','该求助已下架')
        return {...summary(task,time),title:'求助已下架',ownerName:'校园同学',place:'',body:'本次互助已结束。',
          photo:false,photoCount:0,applied:!!mine,done:!!pair?.done,candidates:[]}
      }
      if (action === 'picture') {
        const index=p.index??0
        ensure(Number.isInteger(index) && index>=0 && index<(task.photos?.length||1),'图片序号错误')
        const maxChars=Math.ceil(limitBytes/3)*4
        if(p.start!==undefined)ensure(Number.isInteger(p.start) && p.start>=0 && p.start<maxChars &&
          p.start%photoPart===0,'照片读取位置有误')
        let data
        if(task.photos?.length){
          const pic=await must(db,'pictures',task.photos[index])
          ensure(pic.task===task.id && !pic.stage && !pic.discard,'照片不可用')
          data=await files.download(pic)
        } else {
          ensure(task.photo, '没有照片')
          data=(await must(db, 'pictures', task.id)).data
        }
        // 保持旧版整图响应；仅在大响应失败后按段读取，每段重新检查查看权限。
        ensure(typeof data==='string' && data.length>0 && data.length<=maxChars,'照片不可用')
        if(p.start===undefined)return data
        ensure(p.start<data.length,'照片读取位置有误')
        return {data:data.slice(p.start,p.start+photoPart),total:data.length}
      }
      const result = {
        ...summary(task, time),
        body: task.body,
        face: (await avatars([task]))[0],
        owner,
        helper,
        applied: !!mine,
        myNote: mine?.note || '',
        room: pair?.room || '',
        done: !!pair?.done,
        stopped: task.stopped,
        canHide: manager && canHide(task,status),
        reason: owner || manager ? task.reason : '',
        thanks: pair?.thanks || '',
        candidates: []
      }
      if (owner && !task.hidden) {
        const candidates = task.applicants
        const profiles = await users(db, candidates.map(a => a.user))
        result.candidates = candidates.map(a => {
          const person = profiles.get(a.user)
          const selected = task.chosen.find(c => c.user === a.user)
          if (!person || person.closing || (!selected && (person.suspended || isBlocked(me, person)))) return null
          return {
            ...badge(person),
            thanksCount: person.thanks,
            note: a.note,
            application: a.id,
            selected: !!selected,
            room: selected?.room || '',
            done: !!selected?.done,
            thanks: selected?.thanks || ''
          }
        }).filter(Boolean)
      }
      return result
    }
    if(action==='inbox'&&!me) return {system:0,chat:0,admin:0,canManage:false,closedAt:closedAt||0}
    ensure(me, '请先完成微信登录')
    const canManage=admin && !me.suspended && me.policy===policy
    const mineNotice=to=>to===uid || (canManage && to==='admin-'+uid)
    if(action==='notices') {
      if(p.tab==='admin') ensure(canManage,'仅运营管理员可操作')
      const result=page(await list('notices',{to:p.tab==='admin'?'admin-'+uid:uid},'at'))
      result.items=result.items.map(({id,title,detail,at,read,room,ask,tab,subject,caseId})=>
        ({id,title,detail,at,read,caseId:caseId||'',room:room||'',ask:ask||'',tab:tab||'',subject:subject||''}))
      return result
    }
    if (action==='inbox') {
      const d=day(time)
      if(me.policy===policy && !me.suspended && (!me.lastActive || time-me.lastActive>=300000 || day(me.lastActive)!==d)) {
        await db.atomic(async tx=>{
          const user=await must(tx,'people',uid)
          const days=(user.activeDays||[]).filter(v=>v>d-30)
          if(!days.includes(d)) days.push(d)
          await tx.put('people',{...user,lastActive:time,activeDays:days})
        })
      }
      const unread=to=>db.list('notices',{to,read:false},'at','desc',0,100,['id','at'])
      const [normal,ops,rooms]=await Promise.all([unread(uid),canManage?unread('admin-'+uid):[],
        me.suspended?[]:rows(db,'rooms',{pair:uid},['sender','seen','seq','updated','unreadCount'],'updated')])
      const pending=rooms.filter(r=>unreadCount(r,uid)>0)
      return {system:normal.length,admin:ops.length,canManage,chat:pending.reduce((n,r)=>n+unreadCount(r,uid),0),
        latest:Math.max(normal[0]?.at||0,ops[0]?.at||0,rooms[0]?.updated||0)}
    }
    if(action==='clearUnread') {
      const tab=choice(p.tab,['chat','admin','system'])
      ensure(tab!=='admin'||canManage,'仅运营管理员可操作')
      const chat=tab==='chat'
      const pending=chat?(await rows(db,'rooms',{pair:uid},['id','seen','sender','seq'],'updated'))
        .filter(r=>unreadCount(r,uid)>0):
        await db.list('notices',{to:tab==='admin'?'admin-'+uid:uid,read:false},'at','desc',0,11)
      await Promise.all(pending.slice(0,10).map(r=>db.atomic(async tx=>{
        const table=chat?'rooms':'notices'
        const item=await must(tx,table,r.id)
        if(chat && item.pair.includes(uid) && item.seq===r.seq) await tx.put(table,{...item,seen:item.seq,unreadCount:0})
        if(!chat && mineNotice(item.to)) await tx.put(table,{...item,read:true})
      })))
      return {more:pending.length>10}
    }
    if (action === 'read') {
      return db.atomic(async tx=>{
        const item=await must(tx,'notices',p.id)
        ensure(mineNotice(item.to),'仅收件人可读')
        if(!item.read) await tx.put('notices',{...item,read:true})
        return true
      })
    }
    if(action==='withdrawClosure') return close.withdraw(uid,p,time)
    if (action === 'support') {
      const type = choice(p.type, ['反馈', '注销申请', '申诉'])
      const reason = text(p.reason, 400)
      await screen(reason, 3)
      return db.atomic(async tx => {
        await must(tx,'people',uid)
        const k = digest(type + uid)
        const previous=await tx.get('tickets',k)
        ensure(!previous?.pending, '同类申请正在处理')
        if(previous) await tx.put('tickets',{...previous,id:id()})
        await tx.put('tickets', { id: k, type, reason, from: uid, pending: true, created: time,
          evidence: '', target: '' })
        await management(tx,uid,'新的'+type,'请查看并处理',time,'tickets',k)
        return true
      })
    }
    ensure(!me.suspended, '账号已暂停，可在「我的」联系运营方或申诉')
    ensure(me.policy === policy, '请重新阅读并同意用户协议与隐私指引')
    if (['publish', 'apply', 'select', 'send'].includes(action)) {
      ensure(me.phoneBinding, '参与互助前请先验证手机号')
    }
    if (action === 'upload') return images.upload(uid,me,p,time)
    if (action === 'uploadPart') return images.part(uid,me,p,time)
    if (action === 'finishPhoto') return images.finish(uid,me,p,time)
    if (action === 'avatarReview') throw new HelpError('头像已改为内置款式，无需审核')
    if (action === 'avatar') {
      const reset = p.reset === true
      ensure(p.data === undefined && (reset ? p.face === undefined : !!faceOf(p)), '请在新版小程序中选择内置头像')
      ensure(reset || p.publicConsent === true, '请确认头像展示范围')
      const face = reset ? '' : p.face
      return db.atomic(async tx => {
        const user = await must(tx, 'people', uid)
        ensure(!user.suspended && user.policy === policy, '账号状态已发生变化')
        if (user.avatarPending) await tx.put('pictures', {id:uid, pending:false})
        await tx.put('people', {...user, face, avatar:'', avatarPending:false})
        return {face}
      })
    }
    if(['preferences','subscribe'].includes(action)) return push.settings(uid,admin,action,p)
    if (action === 'mine') {
      const filter = p.tab === 'joined' ? { members: uid } : { owner: uid }
      const result = page(await list('asks', filter))
      result.items = result.items.map(t => ({ ...summary(t, time),
        ...(t.hidden && t.owner!==uid ? {title:'求助已下架',place:'',ownerName:'校园同学',photo:false,photoCount:0} : {}),
        selected: t.chosen.some(c => c.user === uid), done: t.chosen.some(c => c.user === uid && c.done) }))
      return result
    }
    if (action === 'publish') {
      ensure(p.publicConsent === true, '请确认同意公开求助信息')
      const title = text(p.title, 36, 3),
        body = text(p.body, 600, 5),
        place = text(p.place, 36)
      const campus = choice(p.campus, campuses),
        category = choice(p.category, categories)
      const until = p.until
      ensure(Number.isSafeInteger(until) && until > time && until <= time + 30 * 86400000,
        '求助截止时间应在未来 30 天内')
      const search = [title, body, campus, place, category].join(' ')
      publicText(search)
      const photos=p.photos??[]
      ensure(Array.isArray(photos)&&photos.length<=6&&new Set(photos).size===photos.length&&!(photos.length&&p.photo),'最多选择 6 张不同的照片')
      if (p.photo) {
        const error = '请使用 200 KB 以内的 JPG 照片'
        ensure(typeof p.photo === 'string' && p.photo.length <= 273068 && p.photo.startsWith('/9j/'),
          error)
        const photo = Buffer.from(p.photo, 'base64')
        ensure(photo.length <= 204800 && photo.toString('base64') === p.photo && photo.subarray(-2)
          .toString('hex') === 'ffd9', error)
      }
      ensure(Number.isInteger(p.capacity) && p.capacity >= 1 && p.capacity <= 30, '需要 1 至 30 位同学')
      // 同一次提交即使落库后断网，重试也只创建一条求助和一组待审通知。
      const request=p.request
      if(request!==undefined) ensure(typeof request==='string' && /^[a-f0-9]{24}$/.test(request),'提交编号有误')
      const taskId=request ? digest('ask:'+uid+':'+request).slice(0,24) : id()
      const mark=request && digest(JSON.stringify([title,body,campus,category,place,until,p.capacity,p.anonymous===true,photos,p.photo||'']))
      function replay(old) {
        ensure(old.owner===uid && old.mark===mark,'上一次提交已收到，请到「互助」查看')
        return {id:old.id}
      }
      const existing=request && await db.get('asks',taskId)
      if(existing)return replay(existing)
      await screen(search, 3)
      const task = {
        id: taskId,
        ...(request?{mark}:{}),
        title,
        body,
        campus,
        category,
        place,
        search,
        until,
        created: time,
        publicConsent: true, consentAt: time, policy,
        owner: uid,
        ownerName: me.name,
        state: 'REVIEW',
        photo: !!p.photo || photos.length>0, photos, photoCount:photos.length || (p.photo?1:0),
        anonymous:p.anonymous===true,
        applicants: [],
        members: [],
        capacity: p.capacity,
        chosen: [],
        stopped: false,
        reason: ''
      }
      return db.atomic(async tx => {
        const current=await must(tx,'people',uid)
        ensure(!current.suspended && current.phoneBinding && current.policy===policy,'账号状态已发生变化')
        const previous=request && await tx.get('asks',taskId)
        if(previous)return replay(previous)
        task.ownerName=current.name
        await images.attach(tx,uid,task.id,photos,time)
        if (p.photo) await tx.put('pictures', { id: task.id, data: p.photo })
        await tx.put('asks', task)
        await management(tx,uid,'新的求助待审核',task.campus+' · '+title,time,'review',task.id)
        return { id: task.id }
      })
    }
    if (action === 'apply' || action === 'withdraw' || action === 'select' || action === 'rematch' ||
      action === 'end' || action === 'solve') {
      const note = action === 'apply' ? text(p.note, 150) : ''
      if (note) { publicText(note);
        await screen(note, 3) }
      return db.atomic(async tx => {
        const actor = await must(tx,'people',uid)
        ensure(!actor.suspended,'账号已暂停')
        const task = await must(tx, 'asks', p.id)
        const owner = task.owner === uid
        const pair = task.chosen.find(c => c.room === p.room)
        const helper = task.chosen.some(c => c.user === uid)
        let newRoom = ''
        const current = state(task, now())
        const mine = task.applicants.find(a => a.user === uid)
        const link = { ask: task.id }
        ensure(!['CLOSED', 'SOLVED', 'REJECTED'].includes(current), '该求助已结束')
        const drop = u => {
          task.applicants = task.applicants.filter(a => a.user !== u)
          task.members = task.members.filter(k => k !== u)
        }
        if (action === 'apply') {
          ensure(!owner && current === 'OPEN' && !mine, '目前不能报名，请刷新详情')
          const publisher = await must(tx, 'people', task.owner)
          ensure(!publisher.suspended && !isBlocked(actor, publisher), '当前不能与该同学互动')
          ensure(task.applicants.length < 60, '本次报名人数已满')
          task.applicants.push({ id: id(), user: uid, note, at: time })
          task.members.push(uid)
          await notice(tx, task.owner, '有同学愿意帮忙', me.name+' 报名了《'+task.title+'》，已有 '+task.applicants.length+' 人报名', time, {...link,kind:'apply'})
        } else if (action === 'withdraw') {
          ensure(mine && !helper && ['OPEN', 'MATCHED'].includes(current), '当前不能撤回报名')
          drop(uid)
          await notice(tx,task.owner,'有同学撤回报名',me.name+' · '+task.title,time,link)
        } else if (action === 'select') {
          ensure(owner && current === 'OPEN', '这条求助已不能选人')
          const ids = Array.isArray(p.applications) ? p.applications : [p.application]
          ensure(ids.length && new Set(ids).size === ids.length && ids.length + task.chosen
            .length <= task.capacity, '请按剩余名额选择不同同学')
          const self = actor
          const group = []
          for (const applicationId of ids) {
            const application = task.applicants.find(a => a.id === applicationId)
            ensure(application, '有同学已撤回报名，请刷新')
            const person = await must(tx, 'people', application.user)
            ensure(!self.suspended && !person.suspended && !isBlocked(self, person), '已无法选择该同学')
            ensure(!task.chosen.some(c => c.user === person.id), '该同学已被选中')
            group.push({ user: person.id, room: id(), done: false, thanks: '' })
          }
          for (const match of group) {
            task.chosen.push(match)
            await tx.put('rooms', { id: match.room, ask: task.id, title: task.title, pair: [uid,
                match.user
              ], active: true, seq: 0, updated: time })
            await notice(tx, match.user, '你被选中了，可进入私聊', task.title, time, { ...link, kind:'selected', room: match
                .room })
          }
          if (group.length === 1) newRoom = group[0].room
        } else if (action === 'end') {
          ensure(owner && ['OPEN', 'REVIEW', 'MATCHED'].includes(current), '当前不能结束招募')
          task.withdrawn = current==='REVIEW'
          task.stopped = true
        } else {
          ensure(pair && !pair.done && (owner || pair.user === uid), '这次互助已结束或已更换人选')
          const room = await must(tx, 'rooms', pair.room)
          if (action === 'solve') {
            ensure(owner, '仅发布者可标记解决')
            const person = await must(tx, 'people', pair.user)
            pair.done = true
            pair.thanks = p.thanks ? choice(p.thanks, gratitude) : ''
            person.helped++
            if (pair.thanks) person.thanks++
            await tx.put('people', person)
            await notice(tx, pair.user, '互助已完成', pair.thanks || task.title, time, {...link,kind:'progress'})
          } else {
            ensure(action === 'rematch', '操作不适用于当前状态')
            drop(pair.user)
            task.chosen = task.chosen.filter(c => c !== pair)
            await notice(tx, owner ? pair.user : task.owner, '本次对接已结束', task.title,
            time, { room: room.id,kind:'progress' })
          }
          await tx.put('rooms', { ...room, active: false, updated: time })
        }
        if (task.stopped || task.chosen.length === task.capacity || task.until <= time) {
          task.state = task.chosen.some(c => !c.done) ? 'MATCHED' : task.chosen.length ? 'SOLVED' :
            'CLOSED'
        } else task.state = 'OPEN'
        await tx.put('asks', task)
        return { state: state(task, time), room: newRoom }
      })
    }
    if (action === 'blocked') {
      const ids = [...new Set(me.blocks)].reverse().slice(offset,offset+SIZE+1)
      if(!ids.length) return page([])
      // 只查本人参加的会话标题，不读取消息内容。同名同头像时可凭求助分辨。
      const [profiles,rooms]=await Promise.all([users(db,ids.slice(0,SIZE)),
        rows(db,'rooms',{pair:uid},['id','pair','title'],'updated')])
      return {more:ids.length>SIZE, items:ids.slice(0,SIZE).map(peer=>{
        const person = profiles.get(peer)
        const last=rooms.find(r=>r.pair.includes(peer))
        return {key:blockKey(uid,peer), name:person?.name || '已注销同学', face:faceOf(person),
          title:last?.title||'', room:last?.id||''}
      })}
    }
    if (action === 'unblock') {
      const token = key(p.key)
      return db.atomic(async tx=>{
        const user = await must(tx,'people',uid)
        const next = (user.blocks||[]).filter(peer=>blockKey(uid,peer)!==token)
        ensure(next.length<(user.blocks||[]).length, '名单已变化，请刷新')
        await tx.put('people',{...user,blocks:next})
        return true
      })
    }
    if (action === 'rooms') {
      const result = page(await list('rooms', { pair: uid }, 'updated'))
      const profiles = await users(db, result.items.map(r => r.pair.find(v => v !== uid)).filter(Boolean))
      result.items = result.items.map(r => ({
        id: r.id,
        ask: r.ask,
        title: r.title,
        active: r.active,
        updated: r.updated,
        name: r.retired?'已注销同学':profiles.get(r.pair.find(v => v !== uid))?.name || '校园同学',
        retired:!!r.retired,
        face: faceOf(profiles.get(r.pair.find(v=>v!==uid))),
        blocked:!!me.blocks?.includes(r.pair.find(v=>v!==uid)),
        unreadCount:unreadCount(r,uid),
        last: r.last || '',
        unread: unreadCount(r,uid)>0
      }))
      return result
    }
    if (action === 'thread' || action === 'send' || action === 'block') {
      const room = await must(db, 'rooms', p.room)
      ensure(room.pair.includes(uid), '仅本次互助的双方可以查看')
      const peer = room.pair.find(a => a !== uid)
      ensure(!room.retired || action==='thread','对方已注销')
      const other = room.retired ? {name:'已注销同学',suspended:true} : await must(db, 'people', peer)
      if (action === 'thread') {
        const filter = { room: room.id }
        if (Number.isSafeInteger(p.before) && p.before > 0) filter.seq = { lt: p.before }
        const messages = await db.list('messages', filter, 'seq', 'desc', 0, 31)
        if (!p.before && unreadCount(room,uid)>0) {
          await db.atomic(async tx => {
            const current = await must(tx, 'rooms', room.id)
            if (current.seq === room.seq) await tx.put('rooms', { ...current, seen: room.seq, unreadCount:0 })
          })
        }
        return {
          name: other.name, face:faceOf(other), retired:!!room.retired,
          title: room.title,
          ask: room.ask,
          active: room.active,
          blocked: !!me.blocks?.includes(peer),
          canSend: room.active && !other.suspended && !isBlocked(me, other),
          more: messages.length > 30,
          items: messages.slice(0, 30).reverse().map(m => ({ id: m.id, mine: m.from === uid, seq: m.seq,
            at: m.at, body: m.body }))
        }
      }
      if (action === 'block') {
        ensure(typeof p.on === 'boolean','请确认拉黑操作')
        return db.atomic(async tx => {
          const user = await must(tx, 'people', uid)
          if(p.on) {
            await must(tx,'people',peer)
            const current=await must(tx,'rooms',room.id)
            ensure(current.pair.includes(uid) && current.pair.includes(peer),'当前会话已变化')
          }
          user.blocks = (user.blocks||[]).filter(a => a !== peer)
          if (p.on === true) user.blocks.push(peer)
          await tx.put('people', user)
          return true
        })
      }
      const body = text(p.body, 500)
      await screen(body, 4)
      return db.atomic(async tx => {
        const current = await must(tx, 'rooms', room.id)
        const sender = await must(tx, 'people', uid)
        const receiver = await must(tx, 'people', peer)
        const task = await must(tx, 'asks', room.ask)
        ensure(current.active && task.chosen.some(c => c.room === room.id && !c.done) && !sender
          .suspended &&
          !receiver.suspended && !isBlocked(sender, receiver), '当前会话已停止发送')
        const seq = current.seq + 1
        await tx.put('messages', { id: id(), room: room.id, seq, from: uid, body, at: time })
        await tx.put('rooms', { ...current, seq, updated: time, last: body.slice(0, 48),
          sender: uid, unreadCount:unreadCount(current,peer)+1 })
        if(current.sender!==uid||current.seen===current.seq) await tx.put('notices',{
          id:id(),to:'chat-'+peer,kind:'chat',room:current.id,at:time,dispatch:true,title:'有新的互助留言',detail:'请进入私聊查看'})
        return { seq }
      })
    }
    if(action==='prepareReport') return reports.prepare(uid,p.message)
    if(action==='reportOrigin') return reports.origin(uid,p.id)
    if(action==='supplementReport') return reports.supplement(uid,p,time,management)
    if (action === 'report') {
      const reason = text(p.reason, 400)
      let target, evidence, type, ask, source
      let extra={}
      if (p.message) {
        const {message,room}=await reports.original(uid,p.message)
        extra={source:message.id,messageAt:message.at, ...await reports.attachment(uid,p)}
        if(extra.context) extra.attachedAt=time
        target = message.from;
        evidence = message.body;
        ask = room.ask;
        type = '私聊举报';
        source = message.id
      } else {
        const task = await must(db, 'asks', p.id)
        ask = task.id
        if (p.application) {
          const a = task.applicants.find(v => v.id === p.application)
          ensure(task.owner === uid && a, '无法举报该报名')
          target = a.user;
          evidence = a.note;
          source = a.id;
          type = '报名举报'
        } else {
          ensure(task.owner !== uid && (state(task, time) === 'OPEN' || task.members.includes(uid)),
            '无法举报该求助')
          target = task.owner;
          evidence = task.title + ' ' + task.body;
          source = ask;
          type = '求助举报'
        }
      }
      await screen(reason, 3)
      return db.atomic(async tx => {
        await must(tx,'people',uid)
        const k = digest(uid + source)
        ensure(!await tx.get('tickets', k), '已提交过这条举报')
        await tx.put('tickets', { id: k, ask, from: uid, reason, target, type, evidence, ...extra,
          pending: true, created: time })
        await management(tx,uid,'新的'+type,'请核对举报内容',time,'tickets',k,target)
        return true
      })
    }
    ensure(admin, '仅运营管理员可操作')
    if(action==='hideTask') {
      const reason=text(p.reason,200)
      ensure(p.confirm===true,'请确认下架该求助')
      return db.atomic(async tx=>{
        const task=await must(tx,'asks',p.id)
        ensure(canHide(task,state(task,now())),'求助已下架或不在招募、互助中，请刷新')
        await hideTask(tx,uid,task,reason,time)
        return true
      })
    }
    if(['caseEvidence','requestEvidence'].includes(action)) return reports.manage(uid,action,p,time)
    if(action==='decideClosure') return close.decide(uid,p,time)
    if(action==='deliverReview') return push.drain({ask:key(p.id)})
    if(action==='incidents'){
      const user=await must(db,'people',p.id)
      ensure(user.id!==uid,'本人相关事项交其他管理员处理')
      const tickets=await list('tickets',{target:user.id})
      return page(tickets.map(t=>({id:t.id,ask:t.ask,type:t.type,created:t.created,
        reason:t.reason,reply:t.reply||'',penalty:t.penalty||'',pending:t.pending})))
    }
    const managed=await adminPage(uid,action,p,time,offset)
    if(managed!==undefined) return managed
    if (action === 'queue') {
      if(p.tab==='avatars') return page([])
      if(p.focus) {
        const collection=p.tab==='tickets'?'tickets':'asks'
        const entry=await db.get(collection,key(p.focus))
        const found=collection==='asks'?entry && state(entry,time)==='REVIEW':entry?.pending
        if(!found)return page([])
        return page([collection==='asks'?{...summary(entry,time),ownerName:entry.ownerName,body:entry.body}:reports.present(entry,uid)])
      }
      if(p.tab==='resolved') return page((await list('tickets',{pending:false},'handledAt')).map(t=>reports.present(t,uid)))
      if (p.tab === 'tickets') {
        const filter={pending:true}
        if(p.closures) filter.type='注销申请'
        return page((await list('tickets',filter,'created','asc')).map(t=>reports.present(t,uid)))
      }
      if (p.tab === 'suspended') {
        const result = page(await list('people', { suspended: true }))
        result.items = result.items.map(u => ({ id: u.id, name: u.name, reason: u.reason || '', suspendedAt: u.suspendedAt || 0, closing: !!u.closing }))
        return result
      }
      const result = page(await list('asks', { state: 'REVIEW', until: { gt: time } }, 'created', 'asc',cardFields))
      result.items = result.items.map(t => ({ ...summary(t, time),ownerName:t.ownerName, body: t.body }))
      return result
    }
    if (action === 'review') {
      return db.atomic(async tx => {
        const task = await must(tx, 'asks', p.id)
        const reviewer=await must(tx,'people',uid)
        ensure(!reviewer.suspended && !reviewer.closing && reviewer.policy===policy,'账号状态已变更，请重新进入管理中心')
        ensure(task.owner !== uid, '请另一位管理员审核本人发布的求助')
        ensure(state(task, now()) === 'REVIEW', '已处理或已截止')
        if (p.approve === true) {
          const publisher = await must(tx, 'people', task.owner)
          ensure(!publisher.suspended && !publisher.closing, '发布者账号已暂停或正在注销，请退回求助')
        }
        task.state = p.approve === true ? 'OPEN' : 'REJECTED'
        task.reason = p.approve === true ? '' : text(p.reason, 200)
        await log(tx,uid,time,p.approve===true?'通过求助':'退回求助',task.id,task.reason)
        task.reviewedBy = uid
        task.reviewedAt = time
        await tx.put('asks', task)
        await notice(tx, task.owner, task.state === 'OPEN' ? '求助已发布' : '求助未通过', task.reason || task
          .title, time, { ask: task.id,kind:p.approve===true?'approved':'rejected' })
        return true
      })
    }
    if (action === 'resolve') {
      const reason = text(p.reason, 240)
      return db.atomic(async tx => {
        const ticket = await must(tx, 'tickets', p.id)
        ensure(ticket.pending && ticket.target !== uid && ticket.from !== uid,
          '本人相关事项请交其他管理员处理，或已处理')
        ensure(ticket.type!=='注销申请','请使用新版的同意注销或退回申请')
        if (p.penalty === 'hide') {
          ensure(ticket.type === '求助举报', '仅可下架被举报的求助')
          const task = await must(tx, 'asks', ticket.ask)
          // 管理员可能已先从详情下架。仍可办结举报，但不重复通知或改写首次原因。
          if(!task.hidden) await hideTask(tx,uid,task,reason,time)
        } else if (p.penalty === 'suspend') {
          ensure(ticket.target && !admins.includes(ticket.target), '不能对该账号执行此操作')
          const u = await must(tx, 'people', ticket.target)
          await tx.put('people', { ...u, suspended: true, suspendedAt: time, reason })
          await notice(tx, u.id, '账号已暂停，请联系运营方', reason, time)
        } else ensure(p.penalty === 'reply', '请选择处理方式')
        await log(tx,uid,time,'处理'+ticket.type,ticket.target||ticket.from,reason)
        delete ticket.context
        delete ticket.source
        await tx.put('tickets', { ...ticket, pending: false, reply: reason, penalty: p.penalty,
          handledBy: uid, handledAt: time })
        await notice(tx, ticket.from, ticket.type + '处理结果', reason, time)
        return true
      })
    }
    if (action === 'restore') {
      return db.atomic(async tx => {
        const user = await must(tx, 'people', p.id)
        ensure(user.suspended, '账号已经恢复')
        await tx.put('people', { ...user, suspended: false, suspendedAt: 0, reason: '', restoredBy: uid, restoredAt: time })
        await log(tx,uid,time,'恢复账号',user.id)
        await notice(tx, user.id, '账号已恢复', '你可以重新参与互助。', time)
        return true
      })
    }
    throw new HelpError('未知操作')
  }
}
module.exports = { service, HelpError, digest }
