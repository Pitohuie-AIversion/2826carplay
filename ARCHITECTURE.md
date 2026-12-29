# 爱迦租车小程序系统架构设计与模块化开发指南
(2826CarPlay Mini-Program System Architecture & Modular Design Guide)

---

## 1. 架构总览与分层拓扑 (Architecture Overview)

本项目采用**微信原生小程序 + 腾讯云开发（CloudBase Serverless）**技术栈构建，严格遵循分层解耦、领域聚合、时序可控和生命周期安全的架构设计哲学。

```mermaid
graph TD
    subgraph Presentation["表现层 (Presentation Layer)"]
        ConsumerPages["核心页面 (6 页主包 + 4 页按需分包)<br/>garage / car-detail / booking / mine ..."]
        AdminSubpackage["管理分包 (17 页)<br/>vehicle-manage / guide-manage ..."]
        CustomComponents["自定义组件库 (Components)<br/>car-card / date-calendar / quote-breakdown / handover-photo-grid"]
    end

    subgraph ControllerLayer["控制器与生命周期层 (Controller & Lifecycle Layer)"]
        PageController["PageController / definePage<br/>生命周期安全、守卫注入、内存同步调度"]
    end

    subgraph DomainAndCoreLayer["共享领域与核心基础设施层 (Shared Layer)"]
        SharedFacade["shared/index.js (统一门面入口)"]
        
        CoreInfra["核心基础设施 (core)<br/>performance (applyState) / imageCache (LRU+SWR)<br/>pageNativeAction / networkStatus / haptic / uiFeedback / dateUtils"]
        
        CloudServices["通信与数据服务 (services)<br/>cloudReadRequest / cloudDataCache / operationConfigRequest / pageAuth"]
        
        BusinessDomains["业务领域模型 (domains)<br/>vehicle / rentalPricing / bookingStatus / handoverReport / privacy"]
    end

    subgraph CloudBase["腾讯云端 Serverless 层 (CloudBase Layer)"]
        CloudFunctions["57 个独立轻量云函数 (CloudFunctions)<br/>Nodejs24.11 运行时，职责单一与入参白名单"]
        CloudDB[("CloudBase NoSQL 数据库<br/>本地声明 17 个集合、14 条索引")]
        CloudStorage["云存储 (车辆图库、留证照片)"]
    end

    WebAdmin["桌面运营端 web-admin<br/>CloudBase Web SDK / RBAC"] --> CloudFunctions
    ConsumerPages --> PageController
    AdminSubpackage --> PageController
    CustomComponents --> CoreInfra

    ConsumerPages --> SharedFacade
    SharedFacade --> PageController
    PageController --> CloudServices
    PageController --> CoreInfra
    AdminSubpackage --> AdminClient["pages-admin/cloudClient.js"] --> CloudFunctions
    SharedFacade --> CoreInfra
    SharedFacade --> CloudServices
    SharedFacade --> BusinessDomains

    CloudServices --> CloudFunctions
    CloudFunctions --> CloudDB
    CloudFunctions --> CloudStorage
```

---

## 2. 模块划分与职责边界 (Modular Boundaries)

### 2.1 目录组织结构

`app.json` 注册 27 页。车库、车辆详情、收藏、我的、预约详情和内容页位于主包。预约提交、我的预约、隐私申请和预约日历各有单页分包。工作台、预约管理列表和管理详情使用 `/pages-admin/` 下的新路由。日历辅助代码随 `pages/booking-calendar/` 打包，客户标签随 `pages-admin/` 打包。`shared/` 禁止反向引用管理分包。

```text
2826carplay/
├── pages/                    # 主包 6 页，另有 4 个单页分包
├── pages-admin/              # 管理分包（17 页，从 mine 预载）
│   ├── index.js              # 管理端入口，含 callCloud 与车辆、运营工具
│   └── cloudClient.js        # 管理端 Promise 调用与超时处理
├── components/               # 车辆卡片、导航、CSV 预览、报价、日历、交接照片、骨架屏
├── shared/                   # 共享核心架构库 (高内聚、低耦合)
│   ├── index.js              # 架构统一入口门面 (Barrel Facade)
│   ├── core/                 # 基础底层机制 (性能批处理、图片缓存、时序守卫、日期工具)
│   │   ├── performance.js    # applyState 状态调度与内存同步
│   │   ├── pageNativeAction.js # 微信系统级动作防穿透守卫
│   │   ├── imageCache.js     # 图片缓存、缩略图与原图渐进加载
│   │   ├── networkStatus.js  # 弱网监听与重连自愈
│   │   ├── dateUtils.js      # 租期天数计算、区间重叠校验与格式化
│   │   ├── uiFeedback.js     # 统一 Toast 截断与防溢出
│   │   └── hapticFeedback.js # 震动反馈抽象
│   ├── services/             # 数据通信服务
│   │   ├── pageAuth.js       # 管理员角色与权限检查
│   │   ├── operationConfigRequest.js # 公共配置版本与刷新
│   │   ├── cloudReadRequest.js # 只读数据安全请求
│   │   └── cloudDataCache.js # 两级数据缓存
│   ├── domains/              # 业务领域模型 (模型校验、字典枚举、规则状态机)
│   │   ├── vehicle.js        # 车辆规范化与字段校验
│   │   ├── vehicleLabels.js  # 车辆分类、动力、变速箱与状态枚举字典
│   │   ├── rentalPricing.js  # 连租梯度折扣与费用试算
│   │   ├── bookingStatus.js  # 预约单状态机与流转样式
│   │   ├── handoverReport.js # 数字交接台账与照片留证
│   │   └── privacy.js        # 用户数据权利申请与合规状态流转
│   └── pageController.js     # 页面架构控制器 (definePage, createPageController)
├── web-admin/                # 桌面运营工作台，单独部署
├── cloudfunctions/           # 57 个单职责 Serverless 云函数
├── security-rules/           # 数据库与存储集合安全策略 (17 集合)
├── scripts/                  # 自动化检查与全量交互仿真脚本
└── __tests__/                # Jest 单元与集成测试套件
```

---

## 3. 核心架构设计守卫 (Architectural Guardrails)

系统严格落地 4 大核心安全守卫：

### 3.1 内存同步优先守卫 (Memory Sync Prioritization)
- **问题**：在传统的小程序开发中，异步批处理更新常将数据更新延迟到 `wx.nextTick` 或定时器回调中执行。导致紧随其后的业务函数读取 `this.data` 依然为旧值，引发经典的时序偏差（Timing Bug）。
- **解法**：`createPerformanceHelpers` 与 `applyState` 在调用时，**首先在当前调用栈内立即通过 `applyPatchToTarget(context.data, patch)` 更新内存数据**，然后再安全推入 `wx.nextTick` 进行视图渲染排期。

### 3.2 异步生命周期与资源泄露防范 (Lifecycle & Teardown Guard)
- **问题**：页面退出或栈回退后，后台未完成的防抖定时器、轮询以及网络恢复监听器依然持有页面引用，导致内存泄漏甚至在已卸载页面触发报错。
- **解法**：`createPageController` 提供统一资源垃圾回收器 (`dispose()`)，页面在 `onUnload` 时释放控制器创建的防抖器、排期定时器、读取回调和重连监听器。页面自行创建的资源需单独释放。

### 3.3 原生动作切页防穿透 (Native Action Safety Guard)
- **问题**：用户触发微信原生操作（拨号 `makePhoneCall`、拉起相册 `chooseMedia`、操作菜单 `showActionSheet`）后快速点击返回离开页面。异步回调触发时，若继续执行 `this.setData` 将引发后台污染或在无关页面弹出异常弹窗。
- **解法**：通过 `pageNativeAction` 派发代币，在异步回调前必须使用 `isPageNativeActionActive(this, action)` 校验栈顶有效性，失效则静默舍弃。

### 3.4 包体积与性能预算 (Package Footprint Budget)
- **限制**：微信官方主包上限为 2.0 MiB，本项目设定 **1.5 MiB 安全预警水位线**。
- **实施**：管理分包专用模块放在 `pages-admin`。用 `npm run check:package` 核对各包源码估算值，发布前在微信开发者工具核对编译尺寸和未使用 JS。

---

## 4. 扩展开发标准范式 (Developer Playbook)

### 4.1 使用 `definePage` 注册页面

```javascript
const { definePage } = require("../../shared/index")

Page(definePage({
  data: { list: [], keyword: "", loadError: false },

  onLoad() {
    this.loadCars({ keyword: "" })
  },

  loadCars({ keyword }) {
    this.applyState({ keyword, loadError: false })
    this.controller.read("cars", {
      name: "garageVehicleList",
      data: { keyword, page: 0, pageSize: 20 },
      onSuccess: result => this.applyState({ list: result.list }),
      onFailure: () => this.applyState({ loadError: true })
    })
  }
}))
```

同页同键再次读取会取消前一次读取的回调。控制器在卸载时取消剩余回调。需要保留原页面生命周期时，可参照车库页手动创建及释放控制器。详见[共享 API 手册](docs/API_REFERENCE.md)。

### 4.2 数据读取与跨页刷新

- 车库首屏优先利用有效预拉取或公开快照，再根据时效和筛选条件刷新。`cloudDataCache` 只持久化车库和公共运营配置。预约列表、预约详情快照只放在短期内存缓存中。
- 预约、报价或档期写成功后调用 `invalidateBookingData()`，同时清除 `booking:`、`calendar:` 和 `vehicle:` 数据。返回页面时检查域版本，避免显示旧档期。公开详情调用 `vehiclePublicDetail` 时传 `includeCalendar: true` 可同时取得计价信息和 47 天日历，日历不可用时须单独提示。
- 管理分包通过 `require("../index").callCloud` 取得 Promise 调用客户端。超时或切页仅影响本地结果处理，变更类请求须按服务端版本或请求标识核对结果。
- 桌面端使用 CloudBase Web SDK，按服务端身份匹配唯一的 `roles.webUid`，沿用原角色权限处理报价、人工占用、日志和 CSV 导出。部署、账号绑定与回滚见[桌面工作台说明](web-admin/README.md)。

### 4.3 业务计算：统一复用 `dateUtils`

```javascript
const { calculateRentalDays, isDateRangeValid, addDays } = require("../../shared/core/dateUtils")

// 计算包含起止日期的租期天数
const days = calculateRentalDays("2026-10-01", "2026-10-05") // 5

// 校验起止顺序合法性
if (!isDateRangeValid(startDate, endDate)) {
  // 提示日期倒置
}

// 日期推演
const returnDate = addDays(pickupDate, days)
```

---

## 5. 质量防护与自动化验收矩阵 (QA & Verification)

发布前运行 `npm run quality:gate`，按本次日志记录实际套件、用例及仿真断言数。真机双身份、实云验收、连续四周稳定运行与 30 单真实履约另按[验收记录说明](docs/phase-readiness.md)核验。

| 校验层级 | 命令 | 检查内容 |
| :--- | :--- | :--- |
| 单元与集成测试 | `npm test` | 全量 Jest 回归 |
| 无头交互仿真 | `npm run simulate:clicks` | 注册页面与组件的模拟交互 |
| 图片与缓存仿真 | `node scripts/verifyActualUsage.js` | 图片预加载、缓存恢复与降级 |
| 发布检查 | `npm run check:release` | 结构、密钥、草稿、索引、目标运行时、包预算和 Jest |

索引检查包含 39 个检查项，其中 `security-rules/database-indexes.json` 显式声明了 7 个集合的 14 条索引。`bookingDetail` 使用 `booking_quotes` 上按 `bookingId asc`、`version asc` 排列的非唯一复合索引，按预约编号等值过滤后反向扫描，读取最新草稿和最近 20 版正式报价。其余检查项包括性能建议。上线前应在实际环境核对索引与权限。
