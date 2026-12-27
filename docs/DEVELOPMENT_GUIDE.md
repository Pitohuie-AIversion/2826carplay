# 爱迦租车开发与工程维护指南 (Development Guide)

本文档面向所有参与爱迦租车（2826CarPlay）小程序前端、云函数与架构维护的工程师与 Agent，详细说明开发环境搭建、开发规范、核心守卫及全量自动化体检体系。

---

## 一、 环境依赖与准备

### 1.1 基础环境
- 本地推荐使用 Node.js 24.11，与仓库声明的 `Nodejs24.11` 云函数目标运行时同步。实云配置按环境单独核对。
- **微信开发者工具**: 最新 Stable 版本。导入项目时设置：
  - 项目根目录：`2826carplay/`
  - 云开发环境 ID：`cloud1-d8gtmns36320e045e`
  - 调试基础库：`>= 3.0.0`
- **依赖安装**:
  ```bash
  npm ci
  ```

---

## 二、 核心架构守卫准则 (Guardrails)

在编写、重构或调试业务代码时，必须严格遵守以下准则：

### 2.1 状态与时序守卫 (State & Timing Guardrails)
- **内存同步优先**：调用状态批处理函数 `applyState` 时，**必须在当前调用栈内立即更新 `this.data`**，然后再推入 `wx.nextTick` 渲染队列。杜绝“渲染被延迟排期、而内存数据尚未同步更新”的时序差。
- **搜索输入完整闭环**：所有声明了 `confirm-type="search"` 的 `<input>`，必须在 WXML 中同时绑定 `bindinput` 与 `bindconfirm="handleSearchConfirm"`，并在 JS 中实现对应的回车立即检索逻辑，取消防抖并立即响应移动端软键盘“搜索”按键。
- **请求参数显式透传**：在处理列表筛选、排序、城市切换或清空重置等交互时，`fetchList(input)` 等数据请求方法必须支持并优先接收显式参数字典（如 `{ status, keyword, sortBy, city }`），直接将最新参数显式透传给请求，消灭由异步排期可能引起的参数状态偏差。

### 2.2 异步生命周期与资源泄露防范 (Lifecycle & Teardown Guardrails)
- **主动销毁所有定时与事件句柄**：在页面的 `onLoad` 或组件中创建的防抖器 (`debounce`)、延迟定时器 (`setTimeout`)、轮询器 (`setInterval`)、网络重连监听 (`onNetworkReconnect`)，必须在 `onUnload` 中进行完整的 `cancel()` 或 `dispose()`，防止页面卸载后后台工作进程泄漏。
- **原生动作切页保护**：对于微信系统级异步动作（如拨打电话 `wx.makePhoneCall`、拉起操作菜单 `wx.showActionSheet`、图片选择 `wx.chooseMedia`），在异步回调中执行 `this.setData` 或状态联动前，必须通过 `pageNativeAction` 校验当前页面实例是否依然在栈顶且未被卸载（`isPageNativeActionActive`），严防跨页面脏写入或在后台页面触发异常弹窗。

### 2.3 代码发布合规性 (Release Hygiene)
- **零日志输出与调试断点**：业务代码（`pages/`、`pages-admin/`、`shared/`、`cloudfunctions/`）中**严禁残留任何 `console.log`、`console.info`、`console.debug` 或 `debugger` 语句**。上线前运行 `__tests__/releaseHygiene.test.js` 实行一票否决制。

### 2.4 包体积与性能预算 (Package Footprint Budget)
- **严守 1.5 MiB 安全预警水位线**：微信主包硬性上限为 2.0 MiB，本项目设定 1.5 MiB 安全警戒线。
- `app.json` 注册 27 页。主包 6 页，含车库与车辆详情。`pages-admin` 管理分包 17 页，含工作台、预约管理列表和管理详情。预约提交、我的预约、隐私申请和预约日历各占一个单页分包。
- `shared/core` 存放基础能力，`shared/services` 负责读请求和缓存，`shared/domains` 存放业务规则。`shared/index.js` 与 `shared/pageController.js` 随主包发布。管理端独占能力由 `pages-admin/index.js` 导出。联合检查 `npm run check:structure` 与 `npm run check:package`，发布前还要在微信开发者工具「代码质量」复核主包编译体积（不含插件）严格小于 1.5 M，未使用 JS 为零。
- 严禁向主包引入未经压缩的大于 100 KB 的位图资源或冗余外部依赖。

---

## 三、 云函数同步与开发关键陷阱 (Critical Gotchas)

### 3.1 跨端同构文件字节级同步
- 在 `shared/` 目录下部分与云端共享的业务计算文件（如 `shared/domains/rentalPricing.js`），与各云函数目录（如 `cloudfunctions/bookingCreate/rentalPricing.js`）存在字节级对齐校验测试（`fs.readFileSync` 严格相等）。
- **规则**：若修改了此类共享文件，必须同步更新所有对应云函数包中的对应文件；对于纯小程序端展示的枚举和文案，建议收敛在 [shared/domains/vehicleLabels.js](../shared/domains/vehicleLabels.js) 与 [shared/domains/bookingStatus.js](../shared/domains/bookingStatus.js) 中，避免破坏云函数字节同步。

### 3.2 运行时与 SDK 锁文件
- 57 个云函数本地目标运行时统一为 `Nodejs24.11`，固定依赖 `wx-server-sdk@4.0.2`，每个函数目录下均包含独立的 `package.json` 与 `package-lock.json`，严禁使用浮动版本（`^`、`~`）。
- 桌面运营端使用 CloudBase Web SDK 3.11.2，对应 11 个云函数另固定 `@cloudbase/node-sdk@3.17.2`。修改 `cloudfunctions/getMyPermissions/webIdentity.js` 后执行 `node scripts/syncWebIdentity.js`。本地运行 `node web-admin/smoke.js` 验证离线交互。实云需核对 `roles.webUid` 索引、身份绑定和拒绝访问结果，详见[桌面运营部署说明](../web-admin/README.md)。

---

## 四、 自动化体检与测试工作流

根据本次变更运行专项检查。修改核心页面后运行 `npm run simulate:clicks`，发布前运行 `npm run quality:gate`。

### 4.1 全链路工程质量总门禁 (Quality Gate & Doctor)
```bash
# 执行全量 9 阶段体检（规范、安全、草稿、索引、云函数架构、包体积、单测、点击仿真、图片/缓存仿真）
npm run quality:gate       # 与 npm run doctor 等价

# 快捷静态质量扫描（前 6 阶段：秒级完成）
npm run quality:fast       # 或 node scripts/qualityGate.js --static
```

### 4.2 单元与集成测试 (Jest)
```bash
# 执行全量 Jest 测试，以本次汇总为准
npm test

# 针对特定模块运行单测
npx jest __tests__/architecture.test.js
npx jest __tests__/bookingStatus.test.js
npx jest __tests__/releaseHygiene.test.js
```

### 4.3 全页面无头点击仿真 (Headless Simulation)
```bash
# 在本地模拟全部注册页面与所测组件的交互，记录本次断言数
npm run simulate:clicks

# 模拟图片预加载与缓存恢复，不代表真机业务验收
node scripts/verifyActualUsage.js
```

### 4.4 小程序体积与安全预算审计
```bash
# 检查源码包体积及主包未使用 JS；发布前另行检查微信编译结果
npm run check:package

# 检查代码库是否误存敏感凭据或密钥
npm run check:secrets

# 核对 17 个集合、39 项索引检查与部署清单。索引文件为 7 个集合声明 14 条。
# 发布 bookingDetail 前，在实云确认 booking_quotes 非唯一索引按 bookingId 升序、version 升序构建完成，并验证按版本倒序查询走索引。
npm run check:indexes
```

### 4.5 发布前静态检查与 Jest 回归
```bash
npm run check:release
```
该命令会自动串联执行：
1. `check:structure` (页面路由与云函数目录完整性)
2. `check:secrets` (无硬编码密钥与敏感凭证)
3. `check:drafts` (营销场景与指南校验)
4. `check:indexes`（本地集合、索引声明及部署清单）
5. `cloud:runtime:check`（本地目标运行时配置）
6. `check:package`（源码包预算与主包未使用 JS）
7. `npm test -- --runInBand`（全量 Jest 串行执行）

### 4.6 实云与真机验收

`check:release` 不含点击和图片缓存仿真。`quality:gate` 包含这两项，仍需单独验证开发者工具编译结果、真机双身份和实云交互。按[验收记录说明](phase-readiness.md)准备脱敏证据，再运行 `npm run check:readiness -- scratch/phase-readiness.json`。检查结果供 Phase 17 决策参考，无法代替原始履约证据。
