const { service, digest } = require('../cloudfunctions/mutual/service')
const { policy } = require('../cloudfunctions/mutual/options')
const { smsService } = require('../cloudfunctions/mutual/sms')

function fixture({ files, push, limit = 100, send = async () => {}, check = async (_, code) => code === '052741' } = {}) {
  let rows = new Map(),
    time = Date.UTC(2026, 11, 11, 6)
  const who = key => digest('campus-' + key)
  const store = {
    async get(table, key) { return structuredClone(rows.get(table + ':' + key)) },
    async remove(table,key){rows.delete(table+':'+key)},
    async put(table, item) { rows.set(table + ':' + item.id, structuredClone(item)) },
    async list(table, filter, sort, direction, offset, limit) {
      const found = []
      for (const [k, row] of rows) {
        if (!k.startsWith(table + ':')) continue
        if (Object.entries(filter).every(([key, condition]) => {
            const value = row[key]
            if (Array.isArray(value)) return value.includes(condition)
            if (typeof condition !== 'object') return value === condition
            if ('exclude' in condition) return !condition.exclude.includes(value)
            if ('gt' in condition) return value > condition.gt
            if ('lt' in condition) return value < condition.lt
            if ('oneOf' in condition) return condition.oneOf.includes(value)
            return value.toLowerCase().includes(condition.includes.toLowerCase())
          })) found.push(row)
      }
      found.sort((a, b) => (a[sort] - b[sort] || a.id.localeCompare(b.id)) * (direction === 'asc' ? 1 : -
        1))
      return structuredClone(found.slice(offset, offset + limit))
    },
    async overview(filter, midnight) {
      const {state,until,...scope} = filter
      const all = await store.list('asks',scope,'created','desc',0,rows.size)
      const open = await store.list('asks',filter,'created','desc',0,rows.size)
      const groups = open.map(t=>({_id:{category:t.category,today:t.created>=midnight},total:1}))
      return {groups,active:all.filter(t=>['OPEN','MATCHED'].includes(t.state) && t.chosen.some(c=>!c.done)).length}
    },
    async atomic(fn) {
      const previous = tail
      let unlock
      tail = new Promise(resolve => unlock = resolve)
      await previous
      const snapshot = structuredClone(rows)
      // 同一云数据库事务不能重叠发请求。普通查询和不同事务不共用这把锁。
      let busy = false
      const tx = Object.create(store)
      for (const method of ['get','put','remove']) {
        tx[method] = async (...args) => {
          if (busy) throw Object.assign(Error('TransactionBusy: ' + method), { errCode: -501001 })
          busy = true
          try { return await store[method](...args) } finally { busy = false }
        }
      }
      try { return await fn(tx) } catch (e) { rows = snapshot; throw e } finally { unlock() }
    }
  }
  let tail = Promise.resolve()
  const run = service({
    db: store,files,push,
    admins: [who('管理员')],
    now: () => time,
    sms: smsService(store, { PNVS_KEY_ID: 'local', PNVS_KEY_SECRET: 'fixture', PNVS_SIGN_NAME: 'mock', PNVS_TEMPLATE_CODE: '100001', SMS_MAX_SENDS: limit },
      () => time, () => ({ send, check })),
    screen: async s => { if (s.includes('拦截样本')) throw Error('内容检查未通过') }
  })
  const call = (name, action, data = {}) => { time++; return run(who(name), action, data) }
  let nextPhone = 0
  const register = async name => {
    const input = { phone: '130' + String(++nextPhone).padStart(8, '0'), policy, smsConsent: true }
    await call(name, 'sendSms', input)
    return call(name, 'register', { ...input, name, bio: '周末有空', code: '052741' })
  }
  const make = async (capacity = 2, publish = true, extra = {}) => {
    const task = await call('小林', 'publish', { publicConsent: true, capacity, title: '一起测量树冠', body: '需要同学在图书馆旁帮忙拉尺',
      campus: '仙溪校区', place: '东门', category: '学习交流', until: time + 3600000, ...extra })
    if (publish) await call('管理员', 'review', { ...task, approve: true })
    return task
  }
  const apply = async (t, name) => {
    await call(name, 'apply', { ...t, note: '可以帮忙 ' + name })
    const board = await call('小林', 'detail', t)
    return board.candidates.find(a => a.name === name).application
  }
  const choose = async (t, name) => call('小林', 'select', { ...t, application: await apply(t, name) })
  const setup = async () => { for (const name of ['管理员', '小林', '小周', '小白', '小黄']) await register(name) }
  return { store, who, call, now:()=>time, register, make, apply, choose, setup, advance: ms => { time += ms } }
}
module.exports = { fixture }
