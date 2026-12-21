// 在目标 Node.js 版本上运行内存业务流程。仅测试夹具需要 structuredClone。
const assert = require('node:assert/strict')
const v8 = require('node:v8')
if (!global.structuredClone) {
  global.structuredClone = value => v8.deserialize(v8.serialize(value))
}
const { fixture } = require('../tests/memory')
const { storage } = require('../cloudfunctions/mutual/media')
const { notifications } = require('../cloudfunctions/mutual/push')

async function main() {
  const f = fixture()
  await f.setup()
  const task = await f.make(2, false, { campus: '不限校区', place: '线上交流' })
  const hall = () => f.call('游客', 'hall', { campus:'仙溪校区', q:'线上', overview:true })
  assert.equal((await hall()).items.length, 0)
  await f.call('管理员', 'review', { ...task, approve: true })
  assert.equal((await hall()).items[0].id, task.id)
  const room = await f.choose(task, '小周')
  await f.call('小周','send',{room:room.room,body:'下午见'})
  await f.choose(task, '小白')
  assert.equal((await hall()).items.length, 0)
  assert.equal((await f.call('小林','thread',room)).items.length, 1)
  await assert.rejects(f.call('小白','thread',room))
  const disk = new Map()
  const files = storage({
    async uploadFile({cloudPath,fileContent}) {
      disk.set(cloudPath,fileContent)
      return {fileID:cloudPath}
    },
    async downloadFile({fileID}) { return {fileContent:disk.get(fileID)} }
  })
  const bytes = Buffer.from('ffd8ffdb0102ffd9','hex')
  const photo = await files.upload('a'.repeat(24), bytes)
  assert.equal(await files.download(photo),bytes.toString('base64'))
  const uid = f.who('管理员')
  const push = notifications({db:f.store,admins:[uid],env:{},now:f.now})
  const settings = await push.settings(uid,true,'settings',{})
  assert.equal(settings.mailReady,false)
  assert.ok(settings.items.some(item=>item.kind==='approved'))
  console.log('模拟短信核验、审核、跨校区检索、多人报名、私聊、配图和通知检查通过',process.version)
}
main().catch(error=>{ console.error(error); process.exitCode=1 })
