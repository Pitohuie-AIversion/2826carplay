# 共享架构库 API 规范与参考手册 (shared/ API Reference)

`shared/index.js` 和 `shared/pageController.js` 随主包发布。车库从公共入口读取 `createPageController`，已有页面也可以直接引用具体模块。管理分包的 `callCloud` 和专用工具由 `pages-admin/index.js` 提供。

## 目录与模块索引

| 路径 | 职责 |
| --- | --- |
| `shared/index.js` | 暴露 `core`、`services`、`domains`、`controllers` 命名空间及常用函数 |
| `shared/pageController.js` | 注册页面、管理只读请求、监听重连、释放资源 |
| `shared/core/` | 状态批处理、原生动作校验、图片缓存、网络、日期和反馈 |
| `shared/services/` | 只读请求、数据缓存、公共配置、权限检查、客服和埋点 |
| `shared/domains/` | 车辆与计价、订单状态、交接报告、隐私、内容归因等业务规则 |
| `pages-admin/index.js` | 导出 `cloudClient`、`callCloud`、`vehicleMaintenance`、`vehicleFormProgress` 和 `operationAlerts` |

## 1. 页面控制器与生命周期 (pageController.js)

### `definePage(pageOptions, controllerConfig)`

`definePage` 返回页面配置。交给微信 `Page` 注册后，`onLoad` 会先挂载控制器，`onUnload` 会在页面原有清理逻辑结束后执行 `controller.dispose()`。

```javascript
const { definePage } = require("../../shared/index")

Page(definePage({
  data: { keyword: "", cars: [], error: false },

  onLoad() {
    this.fetchCars({ keyword: "" })
  },

  fetchCars({ keyword }) {
    this.applyState({ keyword, error: false })
    this.controller.read("cars", {
      name: "garageVehicleList",
      data: { keyword, page: 0, pageSize: 20 },
      onSuccess: result => this.applyState({ cars: result.list }),
      onFailure: () => this.applyState({ error: true })
    })
  }
}, {
  onNetworkReconnect() {
    if (this.data.error) this.fetchCars({ keyword: this.data.keyword })
  }
}))
```

### `createPageController(pageInstance, options)`
可在 `onLoad` 手动创建控制器，保存到 `this.controller` 并在 `onUnload` 调用 `dispose()`。也可从 `shared/pageController.js` 引用 `getPageController(page, options)` 复用同一实例，配对调用 `disposePageController(page)`。保留原状态更新方法时传 `autoBindPage: false`。

- `options.requiredPermission` 可传权限字段名或权限判断函数，校验结果写入 `pageAuthorized`；页面读取业务数据前应检查授权状态。
- **`controller.applyState(patch)`**：内存同步优先的状态批处理更新。
- **`controller.flushStateNow()`**：立即强制清空当前待排期的状态更新并触发渲染。
- **`controller.beginAction(options)`**：派发原生动作凭证，默认要求页面处于栈顶；支持 `exclusiveKey` 排他模式。只有可在后台完成的逻辑可显式设置 `requireCurrent: false`。
- **`controller.isActionActive(actionToken)`**：校验当前动作代币及页面是否依然有效活跃。
- **`controller.showToast(title, fallback)`**：仅在当前页面仍处于前台且控制器未销毁时展示提示。
- `controller.dispose()` 释放控制器创建的防抖、渲染定时器、重连监听和未完成的读取回调。额外创建的定时器或监听器须由页面自行释放。

### `controller.read(key, options)`

底层 `shared/services/cloudReadRequest.js` 的 `requestCloudRead(options)` 调用 `wx.cloud.callFunction`。`options` 接收 `name`、`data`、`timeoutMs`、`onSuccess` 和 `onFailure`。默认超时为 15 秒。成功回调收到整个 `response.result`，要求 `result.ok` 为真。失败回调可能收到云端业务错误、网络异常、`TIMEOUT`、`CLOUD_UNAVAILABLE` 或 `INVALID_RESULT`。

同页同键只保留最近一次请求的回调。`read` 返回本次取消函数，也可调用 `controller.cancelRead(key)` 取消该键当前读取，用 `controller.isReading(key)` 查询状态。取消和超时会停止本地等待，云函数仍可能执行完成。写操作应按请求标识和版本核实结果。

---

## 2. 数据缓存和管理分包调用

### `shared/services/cloudDataCache.js`

| API | 行为 |
| --- | --- |
| `getCached(key, ttlMs)` | 先读内存，再尝试恢复允许持久化的条目。过期或未命中返回 `undefined`，调用方传入有效期毫秒数 |
| `setCache(key, data, revision)` | 写入最多 80 项的内存缓存，可附加配置版本。持久化失败时保留内存结果 |
| `fetchWithCache(key, fetcher, ttlMs)` | 命中时返回已解析的 Promise，未命中时合并并发的同键读取，默认有效期 5 分钟 |
| `invalidateCache(key)` | 清除单键，省略参数时清空该模块管理的缓存 |
| `invalidateCachePrefix(prefix)` | 清除指定前缀，例如 `vehicle:`。失效前启动的 `fetchWithCache` 请求不能回填新缓存 |
| `getCacheRevision(domain)` | 读取域失效版本，供页面返回时比较，域名需带冒号 |
| `invalidateBookingData()` | 同时清除 `booking:`、`calendar:`、`vehicle:` 三个域，供预约、报价和档期写入成功后调用 |

公开车库快照 `GARAGE_KEY`（`vehicle:garage:latest`）包含 `cars`、`pagination`、`filters`、`savedAt`，页面按 60 秒校验。公共运营配置 `CONFIG_KEY`（`config:operation`）由 `operationConfigRequest.js` 管理，有效期 10 分钟。仅这两个键进入该服务的 Storage。我的预约列表与预约详情使用 30 秒内存缓存，权限、手机号和交接链接不得写入公开快照。

### 管理分包 `pages-admin/cloudClient.js`

### `callCloud(name, data, options)`
为微信 `wx.cloud.callFunction` 提供统一的超时中断保护、页面卸载守卫以及结构化错误码响应。

- **入参**：
  - `name` *(string)*: 云函数名称。
  - `data` *(object)*: 业务透传参数字典。
  - `options` *(object)*:
    - `pageContext` *(Page)*: 当前页面实例。调用时捕获生命周期；响应或超时到达时若页面已卸载或重新初始化，Promise 返回 `CANCELLED`，不执行业务回调或错误提示。普通后台读取仍可完成。
    - `action` *(object)*: 可选原生动作凭证；需要阻止切页后回调时，传入带 `requireCurrent: true` 的凭证。
    - `timeoutMs` *(number)*: 超时阈值，默认 `15000` ms，`0` 表示不限时。超时返回 `TIMEOUT` 错误码。
    - `showErrorToast` *(boolean)*: 出错时是否自动弹出微信 `wx.showToast`，默认 `false`。

- **返回格式**：
  - 成功：`{ ok: true, data: ..., raw: ... }`
  - 失败或失效：`{ ok: false, code: "TIMEOUT" | "CLOUD_ERROR" | "CANCELLED" | "...", message: "...", raw?: ... }`

```javascript
const { callCloud } = require("../index") // 管理分包页面

const res = await callCloud("bookingList", { page: 0, pageSize: 20 }, {
  pageContext: this,
  timeoutMs: 12000,
  showErrorToast: true
})

if (res.ok) {
  this.setData({ list: res.data.list })
}
```

---

## 3. 日期与租期业务计算 (dateUtils.js)

集中消除跨页面和跨模块的租期硬编码计算，确保全站天数基准一致。

| 函数名 | 入参 | 返回值 | 说明 |
| :--- | :--- | :--- | :--- |
| `isValidDateFormat(value)` | `string` | `boolean` | 校验是否为合法的 `YYYY-MM-DD` 格式并校验闰年有效性。 |
| `isDateRangeValid(startDate, endDate)` | `string, string` | `boolean` | 校验起止日期格式且满足 `startDate <= endDate`。 |
| `calculateRentalDays(startDate, endDate)` | `string, string` | `number` | **包含首尾日**的租赁天数（如 10-01 至 10-01 为 1 天；10-01 至 10-03 为 3 天）。倒置或非法返回 0。 |
| `formatDateSpan(startDate, endDate, options)` | `string, string, object` | `string` | 输出 "3 天"；若 `withNights: true` 则输出 "3 天 2 晚"。 |
| `addDays(dateStr, days)` | `string, number` | `string` | 跨月份/跨年份安全加减天数，返回 `YYYY-MM-DD`。 |
| `isDateOverlap(startA, endA, startB, endB)` | `string * 4` | `boolean` | 判断两个闭区间日期是否发生时间冲突/重叠。 |
| `isDateInRange(targetDate, startDate, endDate)` | `string * 3` | `boolean` | 判断指定日期是否位于合法起止闭区间内。 |
| `compareDates(dateA, dateB)` | `string, string` | `number` | 比较两日期大小（`-1` / `0` / `1`）。 |

---

## 4. 车辆展示枚举与字典 (vehicleLabels.js)

统一管理用户端与管理端关于车辆分类、动力模式、变速箱与状态的展示与选择器。

```javascript
const {
  VEHICLE_TYPE_LABEL_MAP,
  STATUS_OPTIONS,
  TRANSMISSION_LABEL_MAP,
  FUEL_TYPE_LABEL_MAP,
  CATEGORY_LABEL_MAP,
  CLIENT_VEHICLE_STATUS_TEXT_MAP,
  CLIENT_VEHICLE_STATUS_CLASS_MAP,
  getClientVehicleStatusText
} = require("../../shared/domains/vehicleLabels")

// 客户端状态文案格式化
const text = getClientVehicleStatusText(car.status, "可预约") // "可预约" | "使用中" | "维护中" | "已预约"
```

- **`CLIENT_VEHICLE_STATUS_TEXT_MAP`**：`idle -> "可预约"`, `available -> "可预约"`, `active -> "使用中"`, `rented -> "使用中"`, `maintenance -> "维护中"`, `reserved -> "已预约"`。
- **`STATUS_OPTIONS`**：管理端通用筛选选项列表（`all`, `active`, `idle`, `maintenance`, `retired`）。

---

## 5. 预约状态与流转模型 (bookingStatus.js)

收敛预约单 8 大状态机、管理端工作台优先级与协调流转。

```javascript
const {
  STATUS_TEXT_MAP,
  STATUS_CLASS_MAP,
  STATUS_OPTIONS,
  WORKBENCH_PRIORITY_OPTIONS,
  COORDINATION_OPTIONS,
  mapStatusText,
  mapPriorityText,
  mapCoordinationText,
  canCancelBooking,
  canEditBooking,
  buildStatusGuidance,
  buildJourneyProgress,
  buildProgressSteps,
  buildListSummary,
  filterBookings
} = require("../../shared/domains/bookingStatus")
```

- **`canCancelBooking(status)`**：判断当前预约单状态是否允许用户发起取消（`pending`, `contacted`, `quoted`, `adjustment_requested`, `confirmed` 为 true）。
- **`canEditBooking(status)`**：判断预约单是否允许修改联系信息（仅在 `pending` 与 `contacted` 阶段允许）。
- **`buildStatusGuidance(status, options)`**：生成统一的用户预约阶段指引（包含 `title`、`desc`、`tone`），支持 `{ mode: "detail" }`。
- **`buildJourneyProgress(status)`**：生成列表页 3 阶段时间线进度对象（`stageText`、`width`、`tone`、各 step class）。
- **`buildProgressSteps(status)`**：生成详情页 5 阶段进度步进器数组（正常状态 5 步，取消状态 3 步）。
- **`buildListSummary(list)`**：快速聚合统计订单列表（`ongoing`, `completed`, `cancelled`）。
- **`filterBookings(list, filter)`**：按当前激活 tab 纯函数过滤订单列表。
- **`WORKBENCH_PRIORITY_OPTIONS`**：`[{ key: "priority", label: "优先" }, { key: "normal", label: "常规" }, { key: "standby", label: "候补" }]`。

---

## 6. 用户隐私与数据权利 (privacy.js)

收敛个人信息保护法（PIPL）合规要求下的用户数据查询、更正、删除全流程。

```javascript
const {
  TYPE_OPTIONS,
  STATUS_OPTIONS,
  getPrivacyTypeLabel,
  getPrivacyStatusLabel,
  canCancelPrivacyRequest,
  buildRequestJourney
} = require("../../shared/domains/privacy")

// 自动生成时间轴与流程进度样式
const journey = buildRequestJourney(request.status)
// => { journeyStage: 1 | 2 | 3, step1Class: "step-done", step2Class: "step-current", ... }
```

---

## 7. 高并发批处理与渲染优化 (performance.js)

```javascript
const { createPerformanceHelpers } = require("../../shared/core/performance")

// 在 onLoad 创建，在 onUnload 调用 this._perf.dispose()
this._perf = createPerformanceHelpers(this)
this._perf.applyState({ filter: "luxury_sedan", totalCount: 12 })
// 本次调用返回时 this.data.filter 已更新，视图更新会被合并排期
```

---

## 8. 两级 LRU + SWR 图片缓存 (imageCache.js)

`imageVariant(url, CARD_IMAGE)` 与 `imageVariant(url, DETAIL_IMAGE)` 可为不带查询参数或片段的远程图片生成不同尺寸的地址。保留签名链接、云文件 ID 和本地路径。卡片与详情切换时先显示已加载缩略图，再替换为大图。

```javascript
const { preloadImages, clearExpiredCache } = require("../../shared/core/imageCache")

// 批量预加载车辆封面，存入内存 LRU 并写入持久缓存
preloadImages([car.coverUrl, car.bannerUrl])

// 适时清理过期图片缓存
clearExpiredCache()
```

---

## 9. 原生动作生命周期防穿透 (pageNativeAction.js)

用于微信系统级异步交互（`wx.makePhoneCall`、`wx.chooseMedia`、`wx.showActionSheet`）。

```javascript
const {
  activatePageNativeActions,
  beginPageNativeAction,
  isPageNativeActionActive,
  cancelPageNativeActions
} = require("../../shared/core/pageNativeAction")

// 1. 未使用页面控制器时，在 onLoad 激活，在 onUnload 调用 cancelPageNativeActions(this)
activatePageNativeActions(this)

// 2. 发起动作
const actionToken = beginPageNativeAction(this, { requireCurrent: true, exclusiveKey: "callAdvisor" })

wx.makePhoneCall({
  phoneNumber: "400-xxx-xxxx",
  complete: () => {
    // 3. 校验页面与动作有效性，若用户已切走页面则自动静默退出，防止后台脏写入
    if (!isPageNativeActionActive(this, actionToken)) return
    this.setData({ calling: false })
  }
})
```

---

## 10. 未保存提醒 (unsavedChanges.js)

- 输入变化时调用 `markUnsaved(page)`；保存成功后调用 `clearUnsaved(page)`。两者立即更新本页逻辑状态，仅在本页当前可见时同步原生提醒。
- 每次 `onShow` 调用 `syncUnsavedChanges(page)`，处理后台保存结果及原生接口失败后的重试。
- `onUnload` 调用 `disposeUnsavedChanges(page)`，释放回调状态，不对新的当前页执行关闭提醒。
- 原生启用或关闭成功后才记录实际状态；旧请求回调不得覆盖更新的操作。

## 11. 交接报告 (handoverReport.js)

管理端交接草稿由 `pages-admin/booking-manage-detail/handoverDraft.js` 单独维护，按环境和预约索引，保留 24 小时。每张照片成功后记录云存储 `fileID`。恢复时需先核对权限与服务端交接阶段，临时查看链接不作上传凭据。

`buildHandoverReport(booking, handover)` 保留明确记录的零值。里程应为 0 至 5,000,000 的整数，能源百分比应为 0 至 100 的整数；缺失或非法值返回 `null`。`bookingMyDetail` 与 `bookingDetail` 的交接读取字段也遵守这一约定，调用方不能用 `value || 0` 将缺失值还原成零。

报告缺少车况说明时显示“车况未记录”；`customerConfirmed` 表示内容已核对，不代表电子签署。`formatHandoverCsvContent` 转义 CSV 单元格并将可能的公式前缀按文本保存。`getHandoverFileName` 每次返回独立文件名；页面在新文件写入成功后回收旧文件，迟到写入只清理自己的路径。
