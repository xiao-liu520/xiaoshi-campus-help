const test = require('node:test')
const assert = require('node:assert/strict')
const { fixture } = require('./memory')
const { policy, gratitude } = require('../cloudfunctions/mutual/options')
const prepare = async () => { const f = fixture();
  await f.setup(); return f }
test('指定管理员登录可审核，普通账号和管理员本人不能审核自己的求助', async () => {
  const f = fixture()
  await assert.rejects(f.call('管理员', 'queue'), /登录/)
  await f.call('管理员', 'login', { name: '运营同学', policy })
  await f.register('小林')
  await f.call('小白', 'login', { name: '小白', policy, admin: true })
  await assert.rejects(f.call('小白', 'queue'), /运营管理员/)
  await assert.rejects(f.call('管理员', 'publish'), /手机号/)
  const t = await f.make(2, false)
  await f.call('管理员', 'review', { ...t, approve: true })
  assert.equal((await f.call('游客', 'hall')).items.length, 1)
  await f.register('管理员')
  const task = await f.store.get('asks', t.id)
  const own = await f.call('管理员', 'publish', task)
  await assert.rejects(f.call('管理员', 'review', { ...own, approve: true }), /另一位管理员/)
})
test('公开浏览、授权与内容检查', async () => {
  const f = fixture()
  assert.equal((await f.call('游客', 'hall')).items.length, 0)
  await assert.rejects(f.call('游客', 'publish'), /登录/)
  await assert.rejects(f.call('小林', 'register', { name: '小林', code: 'invalid', policy }), /同意/)
  await f.setup()
  await assert.rejects(f.make(0), /1 至 30/)
  await assert.rejects(f.make(31), /1 至 30/)
  await assert.rejects(f.make(2, true, { title: '有偿代写作业' }), /无偿/)
  await assert.rejects(f.make(1, true, { body: '文字拦截样本' }), /内容检查/)
  assert.equal((await f.call('小林', 'session')).user.name, '小林')
  const person = await f.store.get('people', f.who('小林'))
  assert.ok(!('code' in person || 'phone' in person))
})
test('审核前不进大厅，通过后按校区分类和关键词查找', async () => {
  const f = await prepare(),
    t = await f.make(2, false)
  assert.equal((await f.call('游客', 'hall')).items.length, 0)
  await assert.rejects(f.call('小周', 'detail', t))
  await assert.rejects(f.call('小周', 'review', { ...t, approve: true }))
  assert.equal((await f.call('管理员', 'queue')).items[0].id, t.id)
  await f.call('管理员', 'review', { ...t, approve: true })
  const selected = await f.call('游客', 'hall', { q: '树冠', campus: '仙溪校区', category: '学习交流' })
  assert.equal(selected.items[0].id, t.id)
  assert.equal((await f.call('游客', 'hall', { campus: '河滨路校区' })).items.length, 0)
  assert.equal((await f.call('游客', 'hall', { q: '[.*]' })).items.length, 0)
  const rejected = await f.make(1, false)
  await f.call('管理员', 'review', { ...rejected, reason: '请说明位置' })
  assert.equal((await f.call('小林', 'detail', rejected)).reason, '请说明位置')
})
test('多人逐位开启独立会话，不必等满员，其他人不可见', async () => {
  const f = await prepare(),
    t = await f.make()
  const a = await f.apply(t, '小周')
  await assert.rejects(f.call('小周', 'apply', { ...t, note: '再次报名' }))
  const before = await f.call('小白', 'detail', t)
  assert.deepEqual(before.candidates, [])
  assert.equal((await f.call('小周', 'rooms')).items.length, 0)
  const first = await f.call('小林', 'select', { ...t, application: a })
  assert.equal(first.state, 'OPEN')
  await f.call('小周', 'send', { room: first.room, body: '我在东门' })
  assert.equal((await f.call('小林', 'thread', first)).items.length, 1)
  const second = await f.choose(t, '小白')
  assert.equal(second.state, 'MATCHED')
  assert.equal((await f.call('游客', 'hall')).items.length, 0)
  assert.equal((await f.call('小白', 'thread', second)).items.length, 0)
  await assert.rejects(f.call('小白', 'thread', first))
  await assert.rejects(f.call('管理员', 'thread', second))
  assert.equal((await f.call('小林', 'rooms')).items.length, 2)
})
test('同一操作勾选多人，逐人建会话，报名变化时整批回退', async () => {
  const f = await prepare(),
    t = await f.make(3)
  const a = await f.apply(t, '小周'),
    b = await f.apply(t, '小白'),
    c = await f.apply(t, '小黄')
  await f.call('小黄', 'withdraw', t)
  await assert.rejects(f.call('小林', 'select', { ...t, applications: [a, b, c] }), /撤回/)
  assert.equal((await f.call('小林', 'rooms')).items.length, 0)
  await f.call('小林', 'select', { ...t, applications: [a, b] })
  const roomList = (await f.call('小林', 'rooms')).items
  assert.equal(roomList.length, 2)
  assert.notEqual(roomList[0].id, roomList[1].id)
  assert.equal((await f.call('小林', 'detail', t)).filled, 2)
})
test('最后一个名额并发选择只成功一个', async () => {
  const f = await prepare(),
    t = await f.make(1)
  const ids = [await f.apply(t, '小周'), await f.apply(t, '小白')]
  const results = await Promise.allSettled(ids.map(application => f.call('小林', 'select', { ...t,
    application })))
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal((await f.call('小林', 'rooms')).items.length, 1)
})
test('退出只释放本人名额，补位不继承原聊天，原会话只读', async () => {
  const f = await prepare(),
    t = await f.make()
  const a = await f.choose(t, '小周'),
    b = await f.choose(t, '小白')
  await f.call('小周', 'send', { room: a.room, body: '先前内容' })
  await f.call('小周', 'rematch', { ...t, room: a.room })
  assert.equal((await f.call('游客', 'hall')).items[0].filled, 1)
  assert.equal((await f.call('小白', 'thread', b)).canSend, true)
  assert.equal((await f.call('小周', 'thread', a)).canSend, false)
  const c = await f.choose(t, '小黄')
  assert.equal((await f.call('小黄', 'thread', c)).items.length, 0)
  await assert.rejects(f.call('小林', 'solve', { ...t, room: a.room }))
  assert.equal((await f.call('小林', 'detail', t)).filled, 2)
})
test('感谢只计一次，逐人结束，满员全部完成后关闭', async () => {
  const f = await prepare(),
    t = await f.make()
  const a = await f.choose(t, '小周'),
    b = await f.choose(t, '小白')
  const first = { ...t, room: a.room, thanks: gratitude[1] }
  assert.equal((await f.call('小林', 'solve', first)).state, 'MATCHED')
  await assert.rejects(f.call('小林', 'solve', first))
  assert.equal((await f.call('小周', 'session')).user.thanks, 1)
  assert.equal((await f.call('小周', 'session')).user.helped, 1)
  assert.equal((await f.call('小林', 'solve', { ...t, room: b.room })).state, 'SOLVED')
  assert.equal((await f.call('小白', 'session')).user.thanks, 0)
  assert.equal((await f.call('小白', 'mine', { tab: 'joined' })).items[0].done, true)
})
test('提前停止招募后仍可完成已选同学，退出不再补位', async () => {
  const f = await prepare(),
    t = await f.make(3)
  const a = await f.choose(t, '小周'),
    b = await f.choose(t, '小白')
  await f.call('小林', 'end', t)
  await f.call('小白', 'rematch', { ...t, room: b.room })
  assert.equal((await f.call('小周', 'thread', a)).canSend, true)
  await assert.rejects(f.apply(t, '小黄'))
  assert.equal((await f.call('小林', 'solve', { ...t, room: a.room })).state, 'SOLVED')
})
test('报名截止后可继续协作，不能新报名', async () => {
  const f = await prepare(),
    t = await f.make()
  const a = await f.choose(t, '小周')
  f.advance(3600100)
  assert.equal((await f.call('游客', 'hall')).items.length, 0)
  await assert.rejects(f.apply(t, '小白'))
  assert.equal((await f.call('小林', 'solve', { ...t, room: a.room })).state, 'SOLVED')
})
test('消息分页、已读、拉黑和举报回执', async () => {
  const f = await prepare(),
    t = await f.make(1),
    a = await f.choose(t, '小周')
  for (let i = 1; i <= 32; i++) await f.call('小周', 'send', { room: a.room, body: '消息' + i })
  assert.equal((await f.call('小林', 'rooms')).items[0].unread, true)
  const thread = await f.call('小林', 'thread', a)
  assert.equal(thread.items[0].seq, 3)
  assert.equal((await f.call('小林', 'thread', { room: a.room, before: 3 })).items.length, 2)
  assert.equal((await f.call('小林', 'rooms')).items[0].unread, false)
  await f.call('小林', 'block', { room: a.room, on: true })
  await assert.rejects(f.call('小周', 'send', { room: a.room, body: '你好' }))
  await f.call('小林', 'block', { room: a.room, on: false })
  await f.call('小林', 'report', { message: thread.items[2].id, reason: '核对这条消息' })
  const report = (await f.call('管理员', 'queue', { tab: 'tickets' })).items[0]
  assert.equal(report.evidence, '消息5')
  await f.call('管理员', 'resolve', { id: report.id, penalty: 'reply', reason: '已核对' })
  const msg = (await f.call('小林', 'notices')).items[0]
  assert.equal(msg.detail, '已核对')
  await f.call('小林', 'read', { id: msg.id })
  assert.equal((await f.call('小林', 'notices')).items[0].read, true)
})
test('下架求助时关闭所有相关会话', async () => {
  const f = await prepare(),
    t = await f.make(3)
  const a = await f.choose(t, '小周'),
    b = await f.choose(t, '小白')
  await f.call('小黄', 'report', { ...t, reason: '请核实内容' })
  const ticket = (await f.call('管理员', 'queue', { tab: 'tickets' })).items[0]
  await f.call('管理员', 'resolve', { id: ticket.id, reason: '内容不合适', penalty: 'hide' })
  assert.equal((await f.call('小周', 'thread', a)).canSend, false)
  assert.equal((await f.call('小白', 'thread', b)).canSend, false)
  assert.equal((await f.call('小林', 'detail', t)).state, 'CLOSED')
})
test('注销请求送达运营端，同一条待处理申请不可重复提交', async () => {
  const f = await prepare()
  const req = { type: '注销申请', reason: '申请删除账号' }
  await f.call('小周', 'support', req)
  await assert.rejects(f.call('小周', 'support', req))
  assert.equal((await f.call('管理员', 'queue', { tab: 'tickets' })).items[0].type, req.type)
})
