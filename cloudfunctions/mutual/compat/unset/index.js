// CloudBase 的 CommonJS 构建同时使用函数导出和 default 导出。
const apply = require('lodash/unset')
const adapter = (...args) => apply(...args)
module.exports = adapter
module.exports.default = adapter
