# 部署小狮搭把手

## 配置小程序

用微信开发者工具导入仓库根目录。在根目录运行配置命令，将引号中的内容替换为自己的信息。

```sh
npm run configure -- "小程序AppID" "云环境ID" "运营主体全称" "备案号"
```

开发时可以先填前两项。正式上线前补齐运营主体和备案号，运行 `npm run release` 检查配置。

## 安装云函数依赖

本地使用 Node.js 22 或 24 和 npm 11。在项目根目录运行以下命令。

```sh
npm ci --prefix cloudfunctions/mutual --ignore-scripts
npm run check:sdk
npm run check:runtime
npm audit --prefix cloudfunctions/mutual --omit=dev
```

云函数入口为 `cloudfunctions/mutual/index.js`，新环境推荐使用 Node.js 22 或 24。部署包包含 `compat/` 和 `package-lock.json`。数据库 SDK 通过 `compat/` 调用 Lodash 的 set 和 unset。

### 已有的 Node.js 16.13 云函数

在独立的构建目录中安装运行依赖。管理员邮件模块需要 Node.js 20 及以上版本，旧环境使用站内通知和微信订阅通知。

```sh
npm ci --prefix cloudfunctions/mutual --omit=optional --ignore-scripts
npm run check:sdk -- --no-mail
npm run check:runtime
```

将 `cloudfunctions/mutual/` 的内容连同安装好的依赖一起打包。将本地目录链接展开成普通文件，检查压缩包根目录包含 `index.js`、`compat/` 和 `node_modules/`。选择上传全部文件，关闭云端重新安装依赖。

## 设置微信云开发

1. 创建 `people`、`sms`、`asks`、`pictures`、`rooms`、`messages`、`notices`、`tickets` 八个集合，权限设为仅管理端可读写。求助配图通过云函数存取。
2. 部署 `mutual`，按 [config.json](cloudfunctions/mutual/config.json) 配置微信接口权限和定时触发器。
3. 登录小程序，在「我的 → 查看编号」复制管理员的 28 位互助编号。将编号填入云函数环境变量 `ADMIN_IDS`，多个编号用英文逗号分隔。

## 配置验证与通知

浏览和登录使用微信账号。发布、报名、选人和私聊需要先验证手机号。服务密钥保存在云函数环境变量中。

| 功能 | 配置 |
| --- | --- |
| 阿里云号码认证 | 设置 `PNVS_KEY_ID`、`PNVS_KEY_SECRET`、`PNVS_SIGN_NAME` 和 `PNVS_TEMPLATE_CODE`。短信模板使用 code 和 min 两个参数，验证码有效期为 5 分钟。 |
| 发送额度与号码绑定 | 将 `SMS_MAX_SENDS` 设为正整数，作为项目累计发送上限。首次绑定前设置独立的 `PHONE_BIND_KEY`，后续保持稳定。 |
| 微信订阅通知 | 在 [templates.json](cloudfunctions/mutual/templates.json) 填写模板 ID 和字段映射。通知默认跳转体验版，正式版设置 `WX_STATE=formal`。 |
| 管理员邮件提醒 | 在 Node.js 20 及以上环境安装可选依赖 nodemailer，设置 `MAIL_USER`、`MAIL_AUTH`、`ADMIN_MAIL`，按需指定 `MAIL_HOST`。管理员在小程序内开启提醒。 |

## 验证流程

本地测试模拟短信、存储和消息投递。部署后，在测试环境里用不同账号依次验证带图发布、审核、报名、选人、私聊和完成互助。
