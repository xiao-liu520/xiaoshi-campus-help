const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const app = require('../miniprogram/app.json')
const project = require('../project.config.json')
const config = require('../miniprogram/config')
const read = f => fs.readFileSync(path.join(root, f), 'utf8')

function scan(folder) {
  for (const item of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
    if (item.name === 'node_modules') continue
    const filename = folder + '/' + item.name
    if (item.isDirectory()) { scan(filename); continue }
    if (item.name.endsWith('.js')) new vm.Script(read(filename), { filename })
    if (item.name.endsWith('.json')) JSON.parse(read(filename))
    if (folder.startsWith('miniprogram')) assert(!
      /校邻币|悬赏|服务费|订单|抢单|接单|内测|佣金|退款|\/orders\/|127\.0\.0\.1|callContainer|APP_SECRET/.test(read(filename)),
      filename + ' 仍包含旧业务或本机配置')
  }
}
assert.equal(project.miniprogramRoot, 'miniprogram/')
assert.equal(project.cloudfunctionRoot, 'cloudfunctions/')
scan('miniprogram')
scan('cloudfunctions/mutual')
assert.deepEqual(require('../miniprogram/utils/options'), require('../cloudfunctions/mutual/options'))
const faces = Object.keys(require('../miniprogram/utils/options').faces)
assert.deepEqual(fs.readdirSync(path.join(root,'miniprogram/faces')).sort(), faces.map(k=>k+'.jpg').sort())
for (const link of app.tabBar.list) assert(app.pages.includes(link.pagePath))
let total = 0
for (const name of [...app.pages, 'components/action-sheet/index','components/brand/index','components/operator-contact/index','custom-tab-bar/index']) {
  const base = 'miniprogram/' + name
  const xml = read(base + '.wxml')
  const { usingComponents = {} } = JSON.parse(read(base + '.json'))
  for (const tag of ['action-sheet','brand-bar','operator-contact']) {
    if (xml.includes('<' + tag)) {
      assert(usingComponents[tag], base + ' 未声明组件 ' + tag)
      read('miniprogram' + usingComponents[tag] + '.json')
    }
  }
  let controller
  global.Page = o => controller = o
  global.Component = o => controller = o.methods
  require(path.join(root, base + '.js'))
  for (const [, event] of xml.matchAll(/(?:bind|catch)[a-z:]+="([a-zA-Z0-9_]+)"/g)) {
    assert.equal(typeof controller[event], 'function', base + ' 未找到事件 ' + event)
    total++
  }
}
console.log('已检查 ' + app.pages.length + ' 个页面、公共组件和 ' + total + ' 处事件绑定')
const needs = []
if (!/^wx[0-9a-f]{16}$/i.test(project.appid)) needs.push('真实 AppID')
if (!config.cloudEnv) needs.push('云开发环境 ID')
if (!config.operator) needs.push('运营主体全称')
assert(!('supportEmail' in config), '公开联系方式请在管理中心设置')
for (const name of ['profile','policy']) {
  const page = read('miniprogram/pages/' + name + '/index.wxml')
  assert(page.includes('<operator-contact id="operator-contact"'), name + ' 缺少运营微信入口')
  assert(!/supportEmail|@qq\.com|邮件联系/.test(page), name + ' 仍展示旧联系方式')
}
if (!/备\d+号-\d+X$/i.test(config.filingNumber)) needs.push('小程序备案号')
if (needs.length) {
  console.log('正式发布前待填：' + needs.join('、'))
  if (process.argv.includes('--release')) process.exitCode = 1
} else console.log('本地字段齐全，仍需按上线清单完成云端、真机和资质核验。')
