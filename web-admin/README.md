# 桌面运营工作台

发布入口为 `web-admin/index.html`。它沿用 CloudBase Web SDK 3.11.2 的[账号密码登录](https://docs.cloudbase.net/authentication-v3/method/username-login)和[云函数调用](https://docs.cloudbase.net/cloud-function/how-use)。页面只加载通过完整性校验的 SDK。部署脚本只上传此 HTML，演示页、测试脚本和本文档均留在本地。

## 配置与撤销

1. 在目标环境核对 Web 安全域名，开启用户名密码登录，给每位操作者分配独立账号。检查 HTML 的 CloudBase 环境 ID 与托管、云函数部署目标一致。若环境要求可发布密钥，仅在 `cloudbase-publishable-key` 元标签填入该环境的 Publishable Key。服务端密钥、管理员令牌和账号密码不得写入网页。
2. 检查 `roles.openid` 唯一索引和 `roles.webUid` 普通升序索引。按[索引清单](../security-rules/database-indexes.json)核对 `booking_quotes` 的非唯一复合索引 `idx_bookingId_version`，字段依次为 `bookingId asc`、`version asc`。固定预约编号后可反向扫描以获取最新版本。先核对索引可用性，再部署 `bookingDetail`，核对最新草稿和最近 20 版正式报价。保留数据库客户端拒绝读写、云函数仅认证调用的规则。检查现有角色没有意外的 `webUid` 字段。
3. 用云端安装依赖的方式配套部署下表的 11 个函数。每个函数携带自己的 `webIdentity.js` 和固定版本的 Node SDK。在控制台核对已部署的函数版本、日志及环境变量。若仍需要历史只读账号，保留 `vehicleList` 的 `WEB_VEHICLE_READER_UID`。使用未绑定、未列入只读名单的账号核验权限拒绝。
4. 由有权限的管理员在受信任的控制台核对两端同一操作者，在其**现有**角色文档增加字符串字段 `webUid`，值为 CloudBase 用户管理中的 UID。保留前导零，勿把数字样式的 UID 转成数字。没有桌面权限的角色省略该字段。先在测试环境核验下表的权限矩阵，最后发布 HTML。
5. 撤销时移除角色文档的 `webUid` 并停用该 Web 账号。若同时配置了历史只读 UID，同步移除该环境变量并更新 `vehicleList`。每次请求都会重新读取权限，已下载的 CSV 需另行回收。回滚可先撤销绑定，再撤回新版页面和对应云函数。

| 云函数 | 最低权限与操作 |
| --- | --- |
| `getMyPermissions` | 已绑定的操作者可读取自己的能力标识 |
| `vehicleList` | 原只读账号或已绑定的车辆、预约管理员可查看车队合计、列表及最多 90 天的占用区间 |
| `bookingList`、`bookingDetail`、`bookingQuoteManage` | `booking_manage` 可筛选预约、核对历史报价和客户意见、保存草稿、发送报价或使当前报价失效 |
| `bookingCalendarList`、`vehicleCalendarManage` | `booking_manage` 可按月查车，创建或释放人工占用。已确认预约的占用仍由预约流程处理 |
| `bookingExportCsv` | `booking_manage` 可导出含联系人和渠道归因的预约明细 |
| `auditLogList`、`errorLogList`、`logExportCsv` | 仅管理员可查询和导出审计、错误日志 |

角色授权沿用小程序的 RBAC 和管理员通用权限。`webAdmin: true` 只选择 Web 调用通道。服务端用 [Node SDK 的 getUserInfo](https://docs.cloudbase.net/en/ai/cloudbase-ai-toolkit/prompts/auth-nodejs-cloudbase) 从云函数运行时取得身份，要求明确非匿名且只匹配一条绑定。未绑定、重复绑定、角色无权限时不会使用客户端传来的身份。操作审计归属该角色原有的微信 OpenID。未绑定角色的历史只读账号仅能访问原有只读数据。

## 核验

- 本地运行 `node web-admin/smoke.js`，脚本在隔离的无头浏览器中用离线桩验证登录、报价重试与版本、跨月 47 天占用、48 天拦截、按版本释放、日志、导出和退出。未找到浏览器时设置 `CHROME_PATH`。此检查不接入实云。
- 在仓库根目录运行 `npm test -- --runInBand --runTestsByPath __tests__/webAdminIdentity.int.test.js __tests__/databaseIndexes.test.js` 和 `npm run check:indexes`。本地检查共 39 项，清单为 7 个集合显式声明了 14 条索引。实际构建状态以云端为准。修改身份助手时只编辑 `cloudfunctions/getMyPermissions/webIdentity.js`，再执行 `node scripts/syncWebIdentity.js` 同步独立部署副本。
- 实云先在受控测试环境使用未授权、只读、预约顾问和管理员账号分别检查菜单与云端拒绝结果。测试重复绑定、退出登录和授权撤销。使用测试预约核对草稿版本冲突、订阅通知、并发占用冲突及审计记录。确认退出后旧请求不再回填。
- 预约和日志只允许按上次成功查询的条件导出。修改筛选条件后须重新查询，查询失败或报价状态移出当前筛选范围时也需重新查询。导出会重新读取云端，查询后发生的记录变更会影响结果。单次导出最多 500 行，出现截断提示时不得将其当作完整对账数据。CSV 仅含预约或日志明细，不产生支付账单。请按授权范围保管文件。
- 审计日志可按图片操作、清理截止日期、优先级或协调状态筛选。CSV 在原有列末尾增加这六个字段（优先级和协调状态各含变更前后两列）。错误日志的列表、检索与 CSV 均只保留错误信息的前 300 个字符。上线前用同一批测试日志核对列表及 CSV 中的匹配记录和字段。
