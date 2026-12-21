# 小狮搭把手 · 校园互助

一款面向佛山高校师生的微信小程序。你可以发布一张求助便签，找人借物、组队或交流学习。有人报名后，发布者可以分批选择帮手，分别私聊，再逐一确认完成。

## 功能

| 页面 | 可以做什么 |
| --- | --- |
| 大厅 | 搜索标题、正文、地点、校区和分类，按发布时间或截止时间排序。筛选具体校区时也会显示不限校区的便签。 |
| 发布 | 预览便签、选择公开范围，可匿名发布，最多添加 6 张配图。单张原图上限 5 MB、3200 万像素，客户端压缩到 240 KB 以内再分段上传。 |
| 互助与消息 | 查看报名、选择帮手、单独沟通、结束对接和发送感谢。 |
| 我的 | 编辑资料、管理通知和屏蔽名单、反馈、申诉、申请注销。管理员还可以审核求助、处理举报和发布公告。 |

## 本地检查

建议使用 Node.js 22 或 24 和 npm 11。在项目根目录运行以下命令。第一步使用模拟数据，后两步安装并加载云函数依赖。

```sh
npm run build
npm ci --prefix cloudfunctions/mutual --ignore-scripts
npm run check:sdk
npm audit --prefix cloudfunctions/mutual --omit=dev
```

页面测试和业务测试无需微信账号。测试中的短信、图片存储和消息投递均为模拟操作。云函数通过 npm overrides 固定网络请求和 XML 解析依赖，`compat/` 将数据库 SDK 使用的两个旧模块转接到 Lodash 的 set 和 unset 方法。部署时请保留此目录和锁文件。

## 连接自己的微信小程序

1. 用微信开发者工具导入仓库根目录。前端位于 `miniprogram/`，后端入口为 `cloudfunctions/mutual/index.js`。仓库中的 AppID 和云环境是占位配置。
2. 在本地副本中运行 `npm run configure -- "小程序AppID" "云环境ID" "运营主体全称" "备案号"`。前两项用于连接环境，后两项可在正式上线前补齐。用 `npm run release` 检查本地字段。
3. 在独立的微信云开发环境中创建 `people`、`sms`、`asks`、`pictures`、`rooms`、`messages`、`notices`、`tickets` 八个集合。设置为仅管理端可读写。云存储中的求助图片也通过云函数访问。
4. 部署 `mutual`，使用支持 Node.js 20 或更高版本的运行环境。核对 `config.json` 中的微信接口权限和定时触发器。登录后从「我的」查看互助编号，在云函数环境变量 `ADMIN_IDS` 填入管理员的 28 位编号，多个编号以英文逗号分隔。
5. 在测试环境验证登录、带图发布、审核、报名和消息。浏览和登录无需手机号。发布、报名、选人和私聊需要先配置短信验证。

## 服务端配置

| 功能 | 配置方式 |
| --- | --- |
| 阿里云号码认证 | 在云函数环境中设置 `PNVS_KEY_ID`、`PNVS_KEY_SECRET`、`PNVS_SIGN_NAME`、`PNVS_TEMPLATE_CODE`，并将 `SMS_MAX_SENDS` 设为正整数，表示项目累计发送上限。模板使用 code 和 min 两个参数，有效期 5 分钟。建议首次使用前设置独立且稳定的 `PHONE_BIND_KEY`。 |
| 微信订阅通知 | 按自己的模板填写 `cloudfunctions/mutual/templates.json` 中的 ID 和字段映射。未填写 ID 的模板不启用。默认跳转体验版，正式版使用 `WX_STATE=formal`。 |
| 管理员邮件提醒 | 可选。设置 `MAIL_USER`、`MAIL_AUTH`、`ADMIN_MAIL` 和可选的 `MAIL_HOST`，由管理员在小程序内开启。 |

请将密钥保存在云函数环境中。提交代码前检查本地 AppID、云环境和订阅模板配置，避免将运营信息提交到公开仓库。

## 许可与致谢

项目沿用 [CampusHub](https://github.com/wonder37-debug/CampusHub) 的 [MIT 许可证](LICENSE)。图标许可见 [Lucide 许可文件](LUCIDE-LICENSE.txt)。
