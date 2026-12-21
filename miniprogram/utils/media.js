const api = require('./api')
const ui = require('./ui')
const invoke=(fn,opts)=>new Promise((resolve,reject)=>fn.call(wx,{...opts,success:resolve,fail:reject}))
const fs=()=>wx.getFileSystemManager()
const cancelled=e=>/cancel|取消/i.test(e?.errMsg||e?.message||'')

// 先让微信打开选图器。只有这次选择的来源明确被拒绝时才引导改设置。
async function settingsFor(source) {
  const camera=source==='camera', label=camera?'相机':'照片'
  let system
  try { system=wx.getAppAuthorizeSetting?.() } catch {}
  const denied=system?.[camera?'cameraAuthorized':'albumAuthorized']==='denied'
  if(!denied) {
    if(!camera || !wx.getSetting) return false
    const result=await invoke(wx.getSetting).catch(()=>null)
    if(result?.authSetting?.['scope.camera']!==false) return false
  }
  const fallback=denied?'请在手机设置中找到微信，允许访问'+label+'。':'请点右上角「…」→「设置」，允许使用相机。'
  const open=denied?wx.openAppAuthorizeSetting:wx.openSetting
  const answer=await invoke(wx.showModal,{
    title:label+'权限已关闭',
    content:denied?'微信暂时无法访问手机的'+label+'。可以在手机设置中开启，返回后再试。':'请在小程序设置中允许使用相机，返回后再拍照。',
    confirmText:'去设置',cancelText:'暂不',confirmColor:'#b8432f'
  }).catch(()=>null)
  if(answer?.confirm) {
    try { await invoke(open) }
    catch { await invoke(wx.showModal,{title:'手动开启'+label+'权限',content:fallback,showCancel:false}).catch(()=>{}) }
  }
  return !!answer
}
async function pick(count,source) {
  let stage='隐私授权'
  try {
    // 微信已记录同意时直接继续。拒绝后不再打开选图器，也不申请写入相册权限。
    if(wx.requirePrivacyAuthorize) await invoke(opts=>wx.requirePrivacyAuthorize(opts))
    if(!source) {
      stage='选择方式'
      const {tapIndex}=await invoke(wx.showActionSheet,{itemList:['从相册选择','拍照']})
      source=['album','camera'][tapIndex]
      if(!source) return []
    }
    stage=source==='camera'?'拍照':'相册选图'
    const result=await invoke(opts=>wx.chooseMedia(opts),{
      count:source==='camera'?1:count,sourceType:[source],mediaType:['image'],sizeType:['original']
    })
    return result.tempFiles.map(f=>f.tempFilePath)
  } catch(e) {
    if(cancelled(e)) return []
    const message=String(e?.errMsg||e?.message||'')
    const code=String(e?.errno??e?.errCode??'')
    const suffix=/^-?\d{1,8}$/.test(code)?'（'+code+'）':''
    if(code==='112'||/not declared|privacy api banned/i.test(message)) {
      throw Object.assign(Error('选图隐私声明'+suffix+'暂未生效'),{code:'PHOTO_DECLARATION'})
    }
    if(['103','104'].includes(code) || /privacy permission is not authorized|privacy.*(denied|disagree)/i.test(message)
        || (stage==='隐私授权' && /auth deny|disagree/i.test(message))) {
      ui.toast('未同意隐私指引，已取消选图')
      return []
    }
    if(stage!=='隐私授权' && source && await settingsFor(source)) return []
    throw Error(stage+'未能打开'+suffix+'，请稍后重试')
  }
}
async function compress(path) {
  if(fs().statSync(path).size>5*1024*1024) throw Error('单张原图请控制在 5 MB 以内')
  const info=await invoke(wx.getImageInfo,{src:path}).catch(()=>null)
  if(!info||!info.width||!info.height) throw Error('无法读取这张图片，请选择其他照片')
  if(info.width*info.height>32e6) throw Error('照片分辨率过高，请先裁剪')
  const canvas=await new Promise(resolve=>wx.createSelectorQuery().select('#photoCanvas').node(r=>resolve(r?.node)).exec())
  if(!canvas) throw Error('图片处理暂不可用，请更新微信再试')
  const image=canvas.createImage()
  await new Promise((resolve,reject)=>{
    image.onload=resolve
    image.onerror=()=>reject(Error('此照片无法解码，请换一张'))
    image.src=path
  })
  try { return await exportJpeg(canvas,image) }
  finally { canvas.width=canvas.height=1 }
}
async function exportJpeg(canvas,image){
  const w=image.width, h=image.height
  for(const [side,quality] of [[1280,.78],[1080,.72],[900,.65],[720,.58]]) {
    const ratio=Math.min(1,side/Math.max(w,h))
    canvas.width=Math.max(1,Math.round(w*ratio))
    canvas.height=Math.max(1,Math.round(h*ratio))
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='#ffffff'
    ctx.fillRect(0,0,canvas.width,canvas.height)
    ctx.drawImage(image,0,0,canvas.width,canvas.height)
    const result=await invoke(wx.canvasToTempFilePath,{canvas,fileType:'jpg',quality,
      x:0,y:0,width:canvas.width,height:canvas.height,destWidth:canvas.width,destHeight:canvas.height})
    const size=fs().statSync(result.tempFilePath).size
    if(size>0 && size<=ui.photoKB*1024) return result.tempFilePath
  }
  throw Error('照片细节过多，请裁剪后重试')
}
function encode(path){return fs().readFileSync(path,'base64')}
// 仅用于识别同一草稿的重试，权限和图片归属由云端按当前账号验证。
function token(){
  let value=''
  for(let i=0;i<3;i++)value+=Math.floor(Math.random()*0x100000000).toString(16).padStart(8,'0')
  return value
}
async function transfer(action,data){
  try {return await api.call(action,data)}
  catch(error){
    if(!error.transport)throw error
    await new Promise(resolve=>setTimeout(resolve,400))
    return api.call(action,data)
  }
}
async function upload(path,state,progress,compact=false){
  if(state.ready)return state.id
  let data
  try {data=encode(path)}catch{throw Error('临时照片已失效，请重新选择')}
  if(!data)throw Error('照片读取失败，请重新选择')
  if(compact && data.length>Math.ceil(ui.photoKB*1024/3)*4)throw Error('照片过大，请重新选择')
  if(!state.token)Object.assign(state,{token:token(),next:0})
  while(state.next<data.length){
    const offset=state.next
    progress(Math.floor(offset/data.length*100))
    const ack=await transfer('uploadPart',{compact,token:state.token,publicConsent:true,offset,total:data.length,
      data:data.slice(offset,offset+ui.photoPart)})
    if(!ack?.id || !(ack.next>offset && ack.next<=data.length))throw Error('照片进度异常，请重新选择')
    Object.assign(state,ack)
  }
  if(!state.ready){
    progress(100)
    await transfer('finishPhoto',{id:state.id,publicConsent:true})
    state.ready=true
  }
  return state.id
}
async function readPhoto(id,index,active){
  try {return await api.call('picture',{id,index})}
  catch(error){
    if(!error.transport)throw error
    let data='',total=1
    while(data.length<total && active()){
      const part=await api.call('picture',{id,index,start:data.length})
      if(!part?.data || !Number.isInteger(part.total) || part.total>Math.ceil(700*1024/3)*4 ||
          part.data.length!==Math.min(ui.photoPart,part.total-data.length))throw Error('照片读取不完整，请重试')
      total=part.total
      data+=part.data
    }
    return data
  }
}
// Only temporary files, never Base64 arrays, are sent to the page renderer.
let serial=0
async function photos(task,{active=()=>true,onProgress}={}) {
  const count=task.photoCount||1
  if(!Number.isInteger(count)||count<1||count>6||!/^[a-z0-9_-]+$/i.test(task.id))throw Error('照片信息有误')
  const list=[]
  const stamp=serial=Math.max(Date.now(),serial+1)
  let next=0,shown=0,failure
  const current=()=>!failure && active()
  async function worker(){
    try {
      while(next<count && current()){
        const index=next++
        const data=await readPhoto(task.id,index,current)
        if(!current())return
        if(!data || typeof data!=='string'||data.length>Math.ceil(700*1024/3)*4)throw Error('照片读取不完整，请重试')
        const path=wx.env.USER_DATA_PATH+'/mutual-'+task.id+'-'+stamp+'-'+index+'.jpg'
        const manager=fs()
        try {
          if(manager.writeFile)await new Promise((resolve,reject)=>manager.writeFile({
            filePath:path,data,encoding:'base64',success:resolve,fail:()=>reject(Error('照片保存失败，请检查手机可用空间'))
          }))
          else manager.writeFileSync(path,data,'base64')
        }catch(e){release([path]);throw e}
        list[index]=path
        if(!current())return
        if(index===shown){
          while(list[shown])shown++
          onProgress?.(list.slice(0,shown))
        }
      }
    }catch(e){failure=failure||e||Error('照片加载失败')}
  }
  // 等正在写入的另一张结束后统一清理，避免晚到的回调留下私有照片。
  await Promise.all(Array.from({length:Math.min(2,count)},worker))
  if(!current()){
    release(list)
    if(failure && active())throw failure
    return []
  }
  return list
}
function release(list){
  for(const path of list||[]) if(typeof path==='string' && path.startsWith(wx.env.USER_DATA_PATH+'/mutual-')) {
    try {
      const manager=fs()
      if(manager.unlink)manager.unlink({filePath:path,fail:()=>{}})
      else manager.unlinkSync(path)
    } catch {}
  }
}
function preview(list,index=0,fail=()=>{}){if(list?.length) wx.previewImage({urls:list,current:list[index],fail})}
module.exports={pick,compress,encode,photos,release,preview,upload,token}
