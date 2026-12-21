const test=require('node:test')
const assert=require('node:assert/strict')
const crypto=require('node:crypto')
const { fixture }=require('./memory')
const { storage,cleanup }=require('../cloudfunctions/mutual/media')
const { photoPart }=require('../miniprogram/utils/options')
const media=require('../miniprogram/utils/media')
const api=require('../miniprogram/utils/api')

const admin='管理员', owner='小林'
const jpg=size=>Buffer.concat([Buffer.from('ffd8ff','hex'),crypto.randomBytes(size-5),Buffer.from('ffd9','hex')]).toString('base64')
async function setup(){
  const disk=new Map()
  const files=storage({
    async uploadFile({cloudPath,fileContent}){disk.set(cloudPath,fileContent);return {fileID:cloudPath}},
    async downloadFile({fileID}){return {fileContent:disk.get(fileID)}},
    async deleteFile({fileList}){disk.delete(fileList[0]);return {fileList:[{status:0}]}}
  })
  const f=fixture({files})
  await f.setup()
  return {...f,files,disk}
}
function first(data){
  return {token:media.token(),publicConsent:true,offset:0,total:data.length,data:data.slice(0,photoPart)}
}
function wire(t,f,images,hook){
  global.wx={getFileSystemManager:()=>({readFileSync:path=>images[path]})}
  t.mock.method(api,'call',async (op,p)=>{
    assert.ok(Buffer.byteLength(JSON.stringify({action:op,data:p}))<100000)
    if(hook)return hook(op,p)
    return f.call(owner,op,p)
  })
}
test('1.0.9 客户端发送第三段及后续段时，数据库读写也保持小包，提交后无临时分段',async t=>{
  const f=await setup(), image=jpg(700*1024)
  const read=f.store.get,write=f.store.put
  let largest=0
  const check=(table,row)=>{
    if(table!=='pictures'||!row)return
    // 模拟受限的数据库请求。此阈值用于回归测试，不代表云端公布的限额。
    const size=Buffer.byteLength(JSON.stringify(row))
    largest=Math.max(largest,size)
    if(size>200*1024)throw Object.assign(Error('单次数据库请求过大 '+size),{errCode:-501001})
  }
  f.store.get=async(table,key)=>{const row=await read(table,key);check(table,row);return row}
  f.store.put=async(table,row)=>{check(table,row);return write(table,row)}
  const offsets=[]
  wire(t,f,[image],async(op,p)=>{
    if(op==='uploadPart')offsets.push(p.offset)
    return f.call(owner,op,p)
  })
  const id=await media.upload(0,{},()=>{})
  assert.deepEqual(offsets.slice(0,3),[0,81920,163840])
  assert.equal(offsets.length,12)
  const task=await f.make(1,false,{photos:[id]})
  assert.equal(await f.call(admin,'picture',task),image)
  assert.ok(largest<90*1024)
  t.diagnostic('最大单条照片记录 '+largest+' 字节')
  assert.deepEqual((await f.store.list('pictures',{},null,'asc',0,50)).map(r=>r.id),[id])
})
test('更新前已收到两段的草稿从第三段继续，旧版已传完的照片也能直接保存',async t=>{
  const f=await setup()
  const images=[jpg(265000),jpg(61441)]
  wire(t,f,images)
  for(const [index,image] of images.entries()){
    const token=media.token(),uid=f.who(owner)
    const id=crypto.createHash('sha256').update('photo:'+uid+':'+token).digest('hex').slice(0,24)
    const next=Math.min(image.length,2*photoPart)
    const {fileID,secret}=await f.files.upload(id,Buffer.from(image.slice(0,next),'base64'))
    const partial=f.disk.get(fileID).toString('base64')
    f.disk.delete(fileID)
    await f.store.put('pictures',{id,owner:uid,total:image.length,stage:true,next,secret,partial,expires:f.now()+3600000})
    const state={id,token,next}
    assert.equal(await media.upload(index,state,()=>{}),id)
    const task=await f.make(1,false,{photos:[id]})
    assert.equal(await f.call(admin,'picture',task),image)
    assert.equal((await f.store.get('pictures',id)).parts,undefined)
  }
  assert.equal(f.disk.size,2)
  assert.equal((await f.store.get('people',f.who(owner))).imageCount,undefined)
})
test('保存中断后重试密文保持一致，两个并发保存请求只生成一个文件',async()=>{
  const f=await setup(),image=jpg(180000),input=first(image)
  let id
  for(let offset=0;offset<image.length;offset+=photoPart) {
    const r=await f.call(owner,'uploadPart',{...input,offset,data:image.slice(offset,offset+photoPart)})
    id=r.id
  }
  const commit=()=>f.call(owner,'finishPhoto',{id,publicConsent:true})
  const put=f.store.put
  f.store.put=async (table,row)=>{
    if(table==='pictures' && row.fileID)throw Error('提交暂时中断')
    return put(table,row)
  }
  await assert.rejects(commit(),/中断/)
  const [path,ciphertext]=[...f.disk][0]
  f.store.put=put
  assert.deepEqual(await Promise.all([commit(),commit()]),[{id},{id}])
  assert.equal(f.disk.size,1)
  assert.deepEqual(f.disk.get(path),ciphertext)
  const task=await f.make(1,true,{photos:[id]})
  assert.equal(await f.call('访客','picture',task),image)
})
test('9 段照片落盘后事务回滚，过期回收不会误删已发布的图，删除失败可重试',async t=>{
  const f=await setup(),image=jpg(519435),state={}
  wire(t,f,[image])
  const active=await media.upload(0,{},()=>{})
  const task=await f.make(1,true,{photos:[active]})
  const put=f.store.put
  f.store.put=async(table,row)=>{
    if(table==='pictures' && row.fileID)throw Object.assign(Error('TransactionBusy'),{errCode:-501001})
    return put(table,row)
  }
  await assert.rejects(media.upload(0,state,()=>{}),/TransactionBusy/)
  f.store.put=put
  const row=await f.store.get('pictures',state.id)
  assert.equal(row.parts.length,9)
  assert.equal(row.next,row.total)
  assert.equal(row.fileID,undefined)
  assert.equal(f.disk.size,2)
  await cleanup(f.store,f.files,f.now())
  assert.equal(f.disk.size,2)
  f.advance(3600001)
  const remove=f.files.remove
  f.files.remove=async()=>{throw Error('网络中断')}
  t.mock.method(console,'warn',()=>{})
  await cleanup(f.store,f.files,f.now())
  const pending=await f.store.get('pictures',state.id)
  assert.equal(pending.discard,true)
  assert.equal(pending.cleanupPath,row.parts[0].id)
  assert.deepEqual(Object.keys(pending).sort(),['cleanupPath','discard','expires','id','stage'])
  for(const part of row.parts)assert.equal(await f.store.get('pictures',part.id),undefined)
  f.files.remove=remove
  f.advance(60001)
  await cleanup(f.store,f.files,f.now())
  assert.equal(await f.store.get('pictures',state.id),undefined)
  assert.equal(f.disk.size,1)
  assert.equal(await f.call(admin,'picture',task),image)
})
test('整图接口在存储回包丢失后能回收，清理不接受错路径或跨目录文件',async()=>{
  const f=await setup(), upload=f.files.upload.bind(f.files)
  f.files.upload=async(...args)=>{await upload(...args);throw Error('回包丢失')}
  await assert.rejects(f.call(owner,'upload',{data:jpg(100),publicConsent:true}),/回包丢失/)
  assert.equal(f.disk.size,1)
  f.advance(3600001)
  await cleanup(f.store,f.files,f.now())
  assert.equal(f.disk.size,0)
  const removed=[]
  const cloud={deleteFile:async({fileList})=>{removed.push(...fileList);return {fileList:[{status:-503003}]}}}
  const path='part-'+'1'.repeat(24)
  await assert.rejects(storage(cloud).removePending('../other'),/invalid/)
  await assert.rejects(storage(cloud,async()=> 'cloud://test/other/file.bin').removePending(path),/invalid/)
  await storage(cloud,async key=>'cloud://test/'+key).removePending(path)
  assert.deepEqual(removed,['cloud://test/mutual/'+path+'.bin'])
})
test('清理读到旧列表后，已完成重试及发布的照片不再删除',async t=>{
  const f=await setup(),state={}
  wire(t,f,[jpg(95000)])
  const id=await media.upload(0,state,()=>{})
  const stale=await f.store.get('pictures',id)
  const task=await f.make(1,true,{photos:[id]})
  f.advance(86400001)
  f.store.list=async()=>[stale]
  await cleanup(f.store,f.files,f.now())
  assert.equal((await f.store.get('pictures',id)).task,task.id)
  assert.equal(f.disk.size,1)
})
test('六张分段照片包含 700 KB 上限，逐请求小于 100 KB，审核和读取逐字节一致',async t=>{
  const f=await setup()
  const images=[5,61440,61441,200001,350000,700*1024].map(jpg)
  wire(t,f,images)
  const photos=[]
  for(const path of images.keys()){
    const progress=[]
    const id=await media.upload(path,{},value=>progress.push(value))
    photos.push(id)
    assert.equal(progress[0],0)
    assert.equal(progress.at(-1),100)
    const row=await f.store.get('pictures',id)
    assert.equal(row.partial,undefined)
    assert.notEqual(f.disk.get(row.fileID).toString('base64'),images[path])
  }
  await assert.rejects(f.make(1,false,{photos:photos.concat(photos[0])}),/6 张/)
  const task=await f.make(1,false,{photos})
  await assert.rejects(f.call('访客','picture',task))
  assert.equal((await f.call(admin,'queue')).items[0].photoCount,6)
  for(const index of images.keys())assert.equal(await f.call(admin,'picture',{...task,index}),images[index])
  await f.call(admin,'review',{...task,approve:true})
  assert.equal(await f.call('访客','picture',{...task,index:5}),images[5])
  assert.equal((await f.store.get('people',f.who(owner))).imageCount,6)
})
test('整图回传失败后改为分段读取，普通用户在待审与下架后仍不能取图',async t=>{
  const f=await setup(),image=jpg(350000)
  wire(t,f,[image])
  const id=await media.upload(0,{},()=>{})
  const task=await f.make(1,false,{photos:[id]})
  const read=()=>f.call('访客','picture',{...task,start:0})
  await assert.rejects(read(),/停止公开/)
  await f.call(admin,'review',{...task,approve:true})
  let output
  wx.env={USER_DATA_PATH:'temp'}
  wx.getFileSystemManager=()=>({writeFileSync:(_,data)=>{output=data}})
  t.mock.method(api,'call',async(op,p)=>{
    if(p.start===undefined)throw Object.assign(Error('回传失败'),{transport:true})
    const value=await f.call('访客',op,p)
    assert.ok(JSON.stringify(value).length<100000)
    return value
  })
  await media.photos(task)
  assert.equal(output,image)
  await f.call(admin,'hideTask',{...task,confirm:true,reason:'请核实'})
  await assert.rejects(read(),/停止公开/)
})
test('不完整、乱序、跨用户、过大和无公开确认的配图均不能提交，清理过期半张图',async()=>{
  const f=await setup()
  const input=first(jpg(190000))
  const part=p=>f.call(owner,'uploadPart',{...input,...p})
  await assert.rejects(part({publicConsent:false}),/确认/)
  await assert.rejects(part({offset:photoPart}),/过期/)
  await assert.rejects(part({total:1024000}),/分段/)
  await assert.rejects(part({data:'x'.repeat(100000)}),/分段/)
  await assert.rejects(part({data:'/9j/AAAA',total:8}),/格式/)
  const {id,next}=await part()
  assert.equal(next,photoPart)
  assert.equal((await part()).id,id)
  assert.notEqual((await f.store.get('pictures',id)).partial,input.data)
  await assert.rejects(part({offset:2*photoPart}),/顺序/)
  await assert.rejects(part({data:'/9j/'+input.data.slice(4).split('').reverse().join('')}),/变化/)
  await assert.rejects(f.call('小周','finishPhoto',{id,publicConsent:true}),/失效/)
  await assert.rejects(f.call(owner,'finishPhoto',{id,publicConsent:true}),/传完/)
  await assert.rejects(f.make(1,false,{photos:[id]}),/完成/)
  assert.equal((await f.store.get('people',f.who(owner))).imageCount,1)
  f.advance(3600001)
  await cleanup(f.store,f.files,f.now())
  assert.equal(await f.store.get('pictures',id),undefined)
  assert.deepEqual(await f.store.list('pictures',{},null,'asc',0,50),[])
})
test('中途断网及云存储回包丢失后重试，图片和上传计数均不重复',async t=>{
  const f=await setup()
  const state={},image=jpg(210000),seen=[]
  let lost=true,failed=true
  wire(t,f,[image],async(op,p)=>{
    seen.push(p.offset)
    const reply=await f.call(owner,op,p)
    if(op==='uploadPart'&&p.offset===photoPart&&failed){failed=false;throw Error('中断')}
    if(op==='finishPhoto'&&lost){lost=false;throw Object.assign(Error('超时'),{transport:true})}
    return reply
  })
  await assert.rejects(media.upload(0,state,()=>{}),/中断/)
  const id=await media.upload(0,state,()=>{})
  assert.equal(seen.filter(v=>v===0).length,1)
  assert.equal(f.disk.size,1)
  assert.equal((await f.store.get('people',f.who(owner))).imageCount,1)
  const task=await f.make(1,true,{photos:[id]})
  assert.equal(await f.call('访客','picture',task),image)
})
test('重复提交只生成一次图文求助及待办，换内容或换账号不串用',async t=>{
  const f=await setup()
  wire(t,f,[jpg(120000)])
  const id=await media.upload(0,{},()=>{})
  const extra={photos:[id],request:media.token(),until:f.now()+3600000}
  const [a,b]=await Promise.all([f.make(2,false,extra),f.make(2,false,extra)])
  assert.deepEqual(a,b)
  assert.deepEqual(await f.make(2,false,extra),a)
  await assert.rejects(f.make(1,false,extra),/已收到/)
  assert.equal((await f.call(admin,'queue')).items.length,1)
  assert.equal((await f.call(admin,'notices',{tab:'admin'})).items.length,1)
  assert.equal((await f.call('小周','mine')).items.length,0)
})
test('直接下架只允许有效管理员，待审、无原因、未确认、重复操作均拦截',async()=>{
  const f=await setup(),task=await f.make(1,false)
  const p={...task,reason:'不符合互助公约',confirm:true}
  await assert.rejects(f.call(admin,'hideTask',p))
  await f.call(admin,'review',{...task,approve:true})
  assert.equal((await f.call(admin,'history')).items[0].canHide,true)
  assert.equal((await f.call(admin,'detail',task)).canHide,true)
  for(const who of [owner,'访客','小白']){
    assert.equal((await f.call(who,'detail',task)).canHide,false)
    await assert.rejects(f.call(who,'hideTask',{...p,admin:true}))
  }
  await assert.rejects(f.call(admin,'hideTask',{...p,confirm:false}),/确认/)
  await assert.rejects(f.call(admin,'hideTask',{...p,reason:'  '}))
  await f.call(admin,'hideTask',p)
  await assert.rejects(f.call(admin,'hideTask',p),/下架/)
  assert.equal((await f.call('访客','hall')).items.length,0)
  assert.equal((await f.call(admin,'history',{filter:'HIDDEN'})).items[0].canHide,false)
  assert.equal((await f.call(owner,'detail',task)).reason,p.reason)
  assert.equal((await f.call(admin,'logbook',{id:task.id})).items.filter(row=>row.title==='下架求助').length,1)
})
test('30 人任务下架中途失败时整体回滚，重试后每位帮手只收到一次通知',async()=>{
  const f=await setup(),task=await f.make(30)
  const chosen=Array.from({length:30},()=>({room:media.token(),user:media.token(),done:false}))
  for(const c of chosen)await f.store.put('rooms',{id:c.room,ask:task.id,active:true,pair:[f.who(owner),c.user]})
  await f.store.put('asks',{...await f.store.get('asks',task.id),chosen,state:'MATCHED'})
  const put=f.store.put
  const hide=()=>f.call(admin,'hideTask',{...task,reason:'不符合互助公约',confirm:true})
  f.store.put=async(table,row)=>{
    if(table==='notices' && row.to===chosen[12].user)throw Error('写入中断')
    return put(table,row)
  }
  await assert.rejects(hide(),/写入中断/)
  assert.ok(!(await f.store.get('asks',task.id)).hidden)
  for(const c of chosen)assert.ok((await f.store.get('rooms',c.room)).active)
  f.store.put=put
  await hide()
  await assert.rejects(hide(),/已下架/)
  for(const c of chosen) {
    assert.equal((await f.store.get('rooms',c.room)).active,false)
    assert.equal((await f.store.list('notices',{to:c.user},'at','asc',0,10)).length,1)
  }
})
test('满员后下架保留已完成记录，关闭其他私聊，拦截报名和图片读取，原举报可单独办结',async t=>{
  const f=await setup()
  wire(t,f,[jpg(90000)])
  const id=await media.upload(0,{},()=>{}), task=await f.make(3,true,{photos:[id]})
  await f.call('小黄','report',{...task,reason:'请核实'})
  const ticket=(await f.call(admin,'queue',{tab:'tickets'})).items[0]
  const done=await f.choose(task,'小周')
  await f.call(owner,'solve',{...task,room:done.room})
  const active=await f.choose(task,'小白'),last=await f.choose(task,'小黄')
  await f.call(owner,'send',{room:active.room,body:'你好'})
  await f.call(admin,'hideTask',{...task,reason:'不符合公约',confirm:true})
  await assert.rejects(f.call('小白','picture',task),/已下架/)
  assert.equal((await f.call('小白','detail',task)).body,'本次互助已结束。')
  assert.equal((await f.call('小白','thread',active)).canSend,false)
  assert.equal((await f.call('小黄','thread',last)).canSend,false)
  assert.equal((await f.call('小周','session')).user.helped,1)
  await assert.rejects(f.call('小白','send',{room:active.room,body:'再试'}),/停止/)
  await assert.rejects(f.call(owner,'rematch',{...task,room:active.room}))
  assert.ok((await f.call('小白','notices')).items.some(n=>n.title.includes('下架')))
  await f.call(admin,'resolve',{id:ticket.id,penalty:'hide',reason:'已处理'})
  assert.equal((await f.call(owner,'notices')).items.filter(n=>n.title==='求助已下架').length,1)
  assert.equal((await f.call(owner,'detail',task)).reason,'不符合公约')
})

test('新版图片最多四段，240 KB 边界前后端一致，旧版 700 KB 仍可提交和查看',async t=>{
  const f=await setup(), images=[jpg(240*1024),jpg(240*1024+1),jpg(700*1024)]
  let n=0
  wire(t,f,images,(op,p)=>{
    if(op==='uploadPart' && p.compact)n++
    return f.call(owner,op,p)
  })
  const small=await media.upload(0,{},()=>{},true)
  assert.equal(n,4)
  await assert.rejects(media.upload(1,{},()=>{},true),/过大/)
  await assert.rejects(f.call(owner,'uploadPart',{...first(images[1]),compact:true}),/分段无效/)
  const legacy=await media.upload(2,{},()=>{})
  const task=await f.make(1,false,{photos:[small,legacy]})
  assert.equal(await f.call(admin,'picture',task),images[0])
  await f.call(admin,'review',{...task,approve:true})
  assert.equal(await f.call('访客','picture',{...task,index:1}),images[2])
})

test('两路取图按原序逐步显示，失败和退出时回收晚到的文件',async t=>{
  const disk=new Map(), pending=[], task={id:'c'.repeat(24),photoCount:4}
  global.wx={env:{USER_DATA_PATH:'dir'},getFileSystemManager:()=>({
    writeFile:({filePath,data,success})=>{disk.set(filePath,data);success()},
    unlinkSync:path=>disk.delete(path)
  })}
  let active=true
  const step=()=>new Promise(r=>setImmediate(r))
  t.mock.method(api,'call',(_,p)=>new Promise((resolve,reject)=>{pending[p.index]={resolve,reject}}))
  const frames=[]
  const load=()=>media.photos(task,{active:()=>active,onProgress:paths=>frames.push(paths.map(p=>disk.get(p)))})
  const a=load()
  assert.equal(pending.length,2)
  pending[1].resolve('bbbb')
  await step()
  assert.deepEqual(frames,[])
  pending[0].resolve('aaaa')
  await step()
  assert.deepEqual(frames,[['aaaa','bbbb']])
  pending[2].resolve('cccc')
  await step()
  pending[3].resolve('dddd')
  const list=await a
  assert.deepEqual(list.map(p=>disk.get(p)),['aaaa','bbbb','cccc','dddd'])
  media.release(list)
  pending.length=0
  const b=load()
  pending[0].resolve('aaaa')
  await step()
  pending[1].reject(Error('传输中断'))
  await step()
  pending[2].resolve('cccc')
  await assert.rejects(b,/传输中断/)
  assert.equal(disk.size,0)
  pending.length=0
  const c=load()
  active=false
  pending[0].resolve('aaaa')
  pending[1].resolve('bbbb')
  assert.deepEqual(await c,[])
  assert.equal(pending.length,2)
  assert.equal(disk.size,0)
})

test('待审核时账号状态发生变化不会继续通过，旧单图校验序号',async()=>{
  const f=await setup()
  const task=await f.make(1,false,{photo:jpg(300)})
  await assert.rejects(f.call(admin,'picture',{...task,index:1}),/序号/)
  const atomic=f.store.atomic
  f.store.atomic=async fn=>{
    const user=await f.store.get('people',f.who(admin))
    await f.store.put('people',{...user,suspended:true})
    return atomic(fn)
  }
  await assert.rejects(f.call(admin,'review',{...task,approve:true}),/状态已变更/)
  assert.equal((await f.store.get('asks',task.id)).state,'REVIEW')
})
