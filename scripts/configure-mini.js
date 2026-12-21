const fs = require('node:fs')
const path = require('node:path')
const projectFile = path.resolve(__dirname, '../project.config.json')
const clientFile = path.resolve(__dirname, '../miniprogram/config.js')
const project = require(projectFile)
const client = require(clientFile)
const [app, env, operator, filing, legacyFiling] = process.argv.slice(2)
const number = legacyFiling ?? filing
if (!/^wx[a-f0-9]{16}$/i.test(app || '') || (env !== undefined && !/^[a-z0-9][a-z0-9-]{2,62}$/i.test(env))) {
  console.error('请先填写小程序 AppID。已有云环境时，可依次补充环境 ID、运营主体名称、备案编号。')
  process.exit(1)
}
if (number && !/备\d+号-\d+X$/i.test(number)) throw Error('请填写微信小程序备案编号')
if (project.appid !== app && project.appid !== 'touristappid' && !env) {
  throw Error('切换已关联的账号时，请同时填写对应云环境 ID。')
}
project.appid = app
if (operator) client.operator = operator
delete client.supportEmail
if (number) client.filingNumber = number
fs.writeFileSync(projectFile, JSON.stringify(project, null, 2) + '\n')
if (env !== undefined) {
  client.cloudEnv = env
  fs.writeFileSync(clientFile, 'module.exports = ' + JSON.stringify(client, null, 2) + '\n')
}
console.log('已更新本地小程序配置。')
