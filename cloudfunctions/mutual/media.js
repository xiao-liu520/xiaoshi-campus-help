const crypto = require('node:crypto')
const { photoPart, photoKB } = require('./options')
const limitBytes=700*1024
function seal(bytes,seed=crypto.randomBytes(44)) {
  const key=seed.subarray(0,32), iv=seed.subarray(32,44)
  const cipher=crypto.createCipheriv('aes-256-gcm',key,iv)
  const fileContent=Buffer.concat([cipher.update(bytes),cipher.final()])
  return {fileContent,secret:Buffer.concat([key,iv,cipher.getAuthTag()]).toString('base64')}
}
function decrypt(secret,bytes) {
  const key=Buffer.from(secret,'base64')
  const decipher=crypto.createDecipheriv('aes-256-gcm',key.subarray(0,32),key.subarray(32,44))
  decipher.setAuthTag(key.subarray(44))
  return Buffer.concat([decipher.update(bytes),decipher.final()])
}
// Storage ACLs may be broader than the audience of a post. The key stays in server-only pictures.
const filePath=id=>'mutual/'+id+'.bin'
function storage(cloud,resolveID=async path=>path) {
  return {
    async upload(id, bytes) {
      return this.save(id,seal(bytes))
    },
    async save(id,{fileContent,secret}) {
      const {fileID} = await cloud.uploadFile({ cloudPath:filePath(id), fileContent })
      if(!fileID) throw Error('storage unavailable')
      return {fileID,secret}
    },
    async download(pic) {
      const {fileContent} = await cloud.downloadFile({fileID:pic.fileID})
      return decrypt(pic.secret,fileContent).toString('base64')
    },
    async removePending(path) {
      if(!/^(part-)?[a-f0-9]{24}$/.test(path))throw Error('invalid cleanup path')
      const key=filePath(path)
      const fileID=await resolveID(key)
      if(fileID!==key && !(typeof fileID==='string' && fileID.startsWith('cloud://') &&
        fileID.slice(8).split('/').slice(1).join('/')===key))throw Error('invalid cleanup file')
      await this.remove(fileID)
    },
    async remove(fileID) {
      try {
        const result=await cloud.deleteFile({fileList:[fileID]})
        if(![0,-503003].includes(result.fileList?.[0]?.status))throw Error('storage cleanup')
      } catch(err) {
        if(err.errCode!==-503003)throw err
      }
    }
  }
}
// 分段只存密文，随机编号与解密材料仅保存在主记录。与主记录在同一事务内清除。
async function removeParts(tx,row) {
  // 同一事务的请求必须依次完成，否则 CloudBase 会返回 TransactionBusy。
  for(const part of row.parts||[])await tx.remove('pictures',part.id)
}
// 保存回包丢失时也能从已冻结的分段恢复文件路径。未传完的草稿从未写入云存储。
function pendingPath(row) {
  if(row.cleanupPath)return row.cleanupPath
  if(!row.total || row.next!==row.total)return
  if(row.partial)return row.id
  if(row.sealSeed)return row.parts?.[0]?.id
}
// 与注销共用。先在事务内回收分段和密钥，仅保留待删文件定位信息。
async function discardPhoto(tx,row) {
  const path=pendingPath(row)
  await removeParts(tx,row)
  if(!row.fileID && !path) {
    await tx.remove('pictures',row.id)
    return null
  }
  const pending={id:row.id,stage:true,discard:true,expires:0,
    ...(row.fileID?{fileID:row.fileID}:{cleanupPath:path})}
  await tx.put('pictures',pending)
  return pending
}
async function cleanup(db, files, time) {
  const stale=await db.list('pictures',{stage:true,expires:{lt:time}},'expires','asc',0,3)
  for(const item of stale) {
    const expired=await db.atomic(async tx=>{
      const row=await tx.get('pictures',item.id)
      if(!row?.stage || !(row.expires<time))return null
      return discardPhoto(tx,row)
    })
    if(expired) {
      let deleted=false
      try {
        if(expired.fileID)await files.remove(expired.fileID)
        else await files.removePending(expired.cleanupPath)
        deleted=true
      } catch { console.warn('mutual photo cleanup deferred') }
      // 删除失败保留待办并让其他文件先处理。重复执行不能删除同编号的新草稿。
      await db.atomic(async tx=>{
        const current=await tx.get('pictures',expired.id)
        if(!current?.stage || !current.discard || current.fileID!==expired.fileID ||
          current.cleanupPath!==expired.cleanupPath)return
        if(deleted)await tx.remove('pictures',expired.id)
        else await tx.put('pictures',{...current,expires:time+60000})
      })
    }
  }
}
function media({db,files,ensure,id,must}) {
  function decode(data, limit) {
    ensure(typeof data==='string' && data.length<=Math.ceil(limit/3)*4 && data.startsWith('/9j/'),'请选择可正常显示的照片')
    const buf=Buffer.from(data,'base64')
    ensure(buf.length<=limit && buf.subarray(-2).toString('hex')==='ffd9' && buf.toString('base64')===data,'图片过大或格式不正确')
    return buf
  }
  async function attach(tx, owner, task, keys, time) {
    const pics=[]
    for(const key of keys) {
      const file=await must(tx,'pictures',key)
      ensure(file.owner===owner && file.stage && !file.discard && file.expires>time,'图片已过期，请重新选择')
      ensure(file.fileID && file.secret && !file.partial,'照片还未上传完成，请重试')
      pics.push(file)
    }
    for(const file of pics)await tx.put('pictures',{...file,stage:false,task})
  }
  async function reserve(tx,u,time) {
    const fresh=u.imageAt && time-u.imageAt<3600000
    ensure(!fresh||u.imageCount<36,'本小时图片上传较多，请稍后再试')
    await tx.put('people',{...u,imageAt:fresh?u.imageAt:time,imageCount:fresh?u.imageCount+1:1})
  }
  async function writePart(tx,bytes) {
    const key='part-'+id()
    const {fileContent,secret}=seal(bytes)
    await tx.put('pictures',{id:key,ciphertext:fileContent.toString('base64')})
    return {id:key,secret}
  }
  async function readPart(store,part) {
    if(!part)return null
    const item=await store.get('pictures',part.id)
    if(!item?.ciphertext)return null
    try {return decrypt(part.secret,Buffer.from(item.ciphertext,'base64'))}
    catch {ensure(false,'照片分段损坏，请重新选图')}
  }
  // 只允许顺序追加。每段单独落库，不把前面已收的密文反复读回、拼接和重写。
  async function part(uid,me,p,time) {
    ensure(me.phoneBinding && p.publicConsent===true,'请先验证手机号并确认公开范围')
    // 已发体验版和仍在续传的旧草稿沿用原上限，新版由发布页显式标记。
    const max=p.compact===true ? photoKB*1024 : limitBytes
    const {token,offset,total,data}=p
    ensure(typeof token==='string' && /^[a-f0-9]{24}$/.test(token),'照片标识无效')
    ensure(Number.isInteger(total) && total>=8 && total%4===0 && total<=Math.ceil(max/3)*4 &&
      Number.isInteger(offset) && offset>=0 && offset<total && offset%photoPart===0 &&
      typeof data==='string' && data.length===Math.min(total-offset,photoPart) &&
      (offset || data.startsWith('/9j/')),'照片分段无效，请重新选图')
    const chunk=Buffer.from(data,'base64')
    ensure(chunk.toString('base64')===data && (offset+data.length===total || !data.includes('=')),'照片分段损坏')
    const key=crypto.createHash('sha256').update('photo:'+uid+':'+token).digest('hex').slice(0,24)
    return db.atomic(async tx=>{
      const u=await must(tx,'people',uid)
      const old=await tx.get('pictures',key)
      ensure(!u.suspended && u.phoneBinding,'账号状态已发生变化')
      const parts=old?.parts || []
      if(old) {
        ensure(old.owner===uid && old.stage && !old.discard && old.expires>time && old.total===total,'照片已失效，请重新选图')
        if(old.fileID)return {id:key,next:total,ready:true}
        ensure(offset<=old.next,'请按顺序上传照片')
        // 兼容更新前已收到部分数据的 1.0.9 草稿，只在续传时拆一次旧密文。
        const legacy=old.partial && decrypt(old.secret,Buffer.from(old.partial,'base64'))
        if(offset<old.next) {
          const pos=offset/4*3
          const previous=legacy?legacy.subarray(pos,pos+chunk.length):await readPart(tx,parts[offset/photoPart])
          ensure(previous?.equals(chunk),'照片已变化，请重新选图')
          return {id:key,next:old.next}
        }
        if(legacy) {
          const step=photoPart/4*3
          ensure(legacy.length===offset/4*3,'照片进度已失效，请重新选图')
          for(let i=0;i<legacy.length;i+=step)parts.push(await writePart(tx,legacy.subarray(i,i+step)))
        }
      } else {
        ensure(offset===0,'上传进度已过期，请重新选图')
        await reserve(tx,u,time)
      }
      const next=offset+data.length
      ensure(parts.length===offset/photoPart,'照片进度已失效，请重新选图')
      if(next===total) {
        // JPEG 结束标记有可能恰好跨越两段。
        let beforeEnd=chunk[chunk.length-2]
        if(chunk.length===1) {
          const previous=await readPart(tx,parts[parts.length-1])
          beforeEnd=previous?.[previous.length-1]
        }
        ensure(offset/4*3+chunk.length<=max && beforeEnd===0xff && chunk[chunk.length-1]===0xd9,
          '图片过大或格式不正确')
      }
      parts.push(await writePart(tx,chunk))
      const row={id:key,owner:uid,stage:true,expires:time+3600000,total,next,parts}
      // 仅在所有段已固定后生成整图密钥和 IV。同一上传的重试只能写回同一密文。
      if(next===total)row.sealSeed=crypto.randomBytes(44).toString('base64')
      await tx.put('pictures',row)
      return {id:key,next}
    })
  }
  // 单独一次调用落盘。超时重试写同一路径和同一份密文，不会使已保存的密钥失效。
  async function finish(uid,me,p,time) {
    ensure(me.phoneBinding && p.publicConsent===true,'请先验证手机号并确认公开范围')
    ensure(typeof p.id==='string' && /^[a-f0-9]{24}$/.test(p.id),'照片编号无效，请重新选图')
    const row=await db.get('pictures',p.id)
    ensure(row,'照片已过期，请重新选图')
    ensure(row.owner===uid && row.stage && !row.discard && row.expires>time && row.total,'照片已失效，请重新选图')
    if(row.fileID)return {id:row.id}
    ensure(row.next===row.total && (row.partial || row.sealSeed && row.parts?.length),'照片尚未传完')
    let sealed,path=row.id
    if(row.partial) {
      sealed={secret:row.secret,fileContent:Buffer.from(row.partial,'base64')}
    } else {
      const chunks=await Promise.all(row.parts.map(part=>readPart(db,part)))
      if(chunks.includes(null)) {
        // 上一次保存若刚好在读取分段时提交，密文已清除，直接返回已保存的结果。
        const latest=await db.get('pictures',row.id)
        ensure(latest?.owner===uid && latest.fileID && latest.stage && !latest.discard,'照片已失效，请重新选图')
        return {id:row.id}
      }
      const bytes=Buffer.concat(chunks)
      ensure(bytes.length<=limitBytes && Math.ceil(bytes.length/3)*4===row.total,'照片不完整，请重新选图')
      sealed=seal(bytes,Buffer.from(row.sealSeed,'base64'))
      path=pendingPath(row)
    }
    let saved
    try {
      saved=await files.save(path,sealed)
    } catch {ensure(false,'云存储暂未保存照片，请稍后重试')}
    const valid=await db.atomic(async tx=>{
      const u=await tx.get('people',uid)
      const current=await tx.get('pictures',row.id)
      if(current?.fileID===saved.fileID && !current.discard && current.owner===uid)return true
      if(!u || u.suspended || u.closing || !u.phoneBinding || !current?.stage || current.discard ||
        current.owner!==uid || current.secret!==row.secret || current.sealSeed!==row.sealSeed)return false
      await removeParts(tx,current)
      await tx.put('pictures',{id:row.id,owner:uid,stage:true,total:row.total,expires:time+86400000,...saved})
      return true
    })
    if(!valid) {
      await files.remove(saved.fileID).catch(()=>{})
      ensure(false,'照片已失效，请重新选图')
    }
    return {id:row.id}
  }
  async function upload(uid,me,p,time) {
    ensure(me.phoneBinding && p.publicConsent===true,'请先验证手机号并确认公开范围')
    const bytes=decode(p.data,limitBytes)
    const key=id()
    await db.atomic(async tx=>{
      const u=await must(tx,'people',uid)
      ensure(!u.suspended && u.phoneBinding,'账号状态已发生变化')
      await reserve(tx,u,time)
      // 旧版整图接口也先登记路径，存储回包丢失或事务失败时由定时任务回收。
      await tx.put('pictures',{id:key,owner:uid,stage:true,cleanupPath:key,expires:time+3600000})
    })
    const stored=await files.upload(key,bytes)
    await db.atomic(async tx=>{
      const u=await must(tx,'people',uid)
      ensure(!u.suspended,'账号已暂停')
      const row=await tx.get('pictures',key)
      ensure(row?.owner===uid && !row.discard && row.cleanupPath===key,'照片已失效，请重新选图')
      await tx.put('pictures',{id:key,owner:uid,stage:true,expires:time+86400000,...stored})
    })
    return {id:key}
  }
  return {attach,upload,part,finish}
}
module.exports={media,storage,cleanup,discardPhoto,limitBytes}
