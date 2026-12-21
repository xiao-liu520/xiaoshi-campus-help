const fs = require('node:fs')
const path = require('node:path')
const projectFile = path.resolve(__dirname, '../project.config.json')
const clientFile = path.resolve(__dirname, '../miniprogram/config.js')
const project = require(projectFile)
const client = require(clientFile)
const [app, env, operator, fourth, fifth] = process.argv.slice(2)
// 兼容旧的五参数命令，但不再把公开联系方式写进客户端。
const number = fifth !== undefined ? fifth : fourth
if (fifth !== undefined) console.log('已忽略旧邮箱参数，请在管理中心设置运营微信号。')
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
if (env === undefined) {
  console.log('已填写本地 AppID。云环境未变动，尚未上传至微信。')
  process.exit(0)
}
client.cloudEnv = env
fs.writeFileSync(clientFile, 'module.exports = ' + JSON.stringify(client, null, 2) + '\n')
console.log('本地小程序配置已更新。云函数管理员由服务端环境变量 ADMIN_IDS 指定。')
