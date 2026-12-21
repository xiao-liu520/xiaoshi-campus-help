const config = require('../config')
const { policy } = require('./options')

async function call(action, data = {}) {
  if (!config.cloudEnv) throw new Error('尚未关联微信云开发环境，请完成项目配置。')
  if (!wx.cloud) throw new Error('请升级微信后再打开')
  const { result } = await wx.cloud.callFunction({ name: 'mutual', data: { action, data } })
    .catch(error => {
      // 微信开发者工具可能把云端错误包在通用的 -1 里。
      const info=String(error?.errMsg || error?.message || '')
      const code = Number(/errCode:\s*(-?\d+)/.exec(info)?.[1] ?? error?.errCode ?? error?.errno)
      console.warn('mutual', action, code)
      if(code===-505005) throw Error('互助服务还未部署。')
      const suffix=Number.isSafeInteger(code)?'（'+code+'）':''
      if(action!=='picture' && /exceed_max_payload_size|payload too large|request entity too large/i.test(info))
        throw Error('传输内容过大'+suffix+'，请换张照片重试')
      const timeout=/time[ _-]?out|timed out|超时/i.test(info)
      throw Object.assign(Error((timeout?'互助服务响应超时':'暂时无法连接互助服务')+suffix+'，请稍后重试。'),{transport:true})
    })
  if (!result?.ok) throw new Error(result?.message || '暂时无法连接互助服务')
  if (['session','login','edit','register'].includes(action) && typeof getApp === 'function') {
    const profile = action === 'session' ? result.data.user : result.data
    getApp().face = profile?.face || ''
    getApp().initial = profile?.name?.slice(0,1) || ''
    const stack = getCurrentPages()
    stack[stack.length-1]?.selectComponent?.('#brand')?.update()
  }
  return result.data
}
async function ready(participate = true) {
  const session = await call('session')
  if (session.closing) throw Error('账号正在办理注销')
  if (session.user?.suspended) throw Error('账号已暂停，可在「我的」申诉')
  const verify = participate && !session.user?.verified
  if (!session.user || session.user.policy !== policy || verify) {
    wx.navigateTo({ url: '/pages/auth/index' + (verify ? '?verify=1' : '') })
    return false
  }
  return true
}
module.exports = { call, ready }
