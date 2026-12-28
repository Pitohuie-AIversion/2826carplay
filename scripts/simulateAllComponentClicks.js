/**
 * 爱迦租车小程序 - 全组件与全页面用户交互点击自动化仿真系统
 *
 * 覆盖范围：
 * 1. 独立点击仿真的自定义组件（2 个）：
 *    - components/car-card (卡片点击、大图加载、错误兜底、属性更新)
 *    - components/core-nav (首页/收藏/预约/我的 四大 Tab 导航点击、栈内回退与重定向)
 * 2. 主包页面（6 个）及单页分包（4 个）：
 *    - pages/garage/garage (分类标签、城市筛选、排序、搜索、车型卡片、上拉触底、电话拨打、重试)
 *    - pages/car-detail/car-detail (轮播大图、收藏切换、海报生成/保存/关闭、租车规则/价格/保障折叠展开、预订、客服、电话、返回)
 *    - pages/booking/booking (姓名/电话/选填备注、城市选择、快捷租期/日期选择、隐私协议勾选/查看、提交、返回)
 *    - pages/bookings/bookings (状态标签切换、详情卡片点击、取消预约、去逛逛、重试)
 *    - pages/booking-detail/booking-detail (复制单号、客服电话、交接清单展开、报价接受/拒绝、日历导出、修改联系人)
 *    - pages/favorites/favorites (仅看可用切换、车型点击、移除收藏、撤回移除、去车库)
 *    - pages/content-page/content-page (攻略 Tab 切换、手风琴折叠展开、关联车型点击、攻略立即预订、客服电话)
 *    - pages/privacy-request/privacy-request (申请类型选择、说明输入、表单提交、撤销申请、状态筛选)
 *    - pages/mine/mine (会员特权点击、权限刷新、复制 OpenID、快捷入口与管理员菜单跳转)
 *    - pages/booking-calendar/booking-calendar (月份切换/回本月、日期网格点击、停用锁定/解除、改价规则保存/重置)
 * 3. 全部管理员分包页面（17 个）：
 *    - pages-admin/booking-workbench/booking-workbench (状态概览卡片、优先级与冲突项、快捷调度、快速拨号、备注编辑保存)
 *    - pages-admin/booking-manage/booking-manage (关键字搜索/清除、状态/优先级/调度/城市筛选、重置、快速改状态、导出 CSV)
 *    - pages-admin/booking-manage-detail/booking-manage-detail (状态流转变更、调度协调、外呼客户、报价发送/作废、交接环节推进与照片操作)
 *    - pages-admin/vehicle-manage/vehicle-manage (状态标签、搜索回车、编辑、下架/上架/报废/恢复、新增车型跳转)
 *    - pages-admin/vehicle-create/vehicle-create (字段输入、能源/排挡/车型选择、表单提交)
 *    - pages-admin/vehicle-edit/vehicle-edit (信息修改、归档日期/复核选择、图库管理跳转、提交修改)
 *    - pages-admin/vehicle-detail-manage/vehicle-detail-manage (状态调整、停用/复用、图库预览/删除/设为封面、编辑跳转)
 *    - pages-admin/operations-overview/operations-overview (指标卡点击、模块跳转、刷新)
 *    - pages-admin/analytics-manage/analytics-manage (时间周期切换、TopN 切换、数据清理、重试)
 *    - pages-admin/role-manage/role-manage (OpenID 输入、权限勾选/取消、保存角色、编辑角色)
 *    - pages-admin/config-manage/config-manage (各项参数编辑、重置与保存)
 *    - pages-admin/system-health/system-health (手动排查触发、健康体检刷新)
 *    - pages-admin/audit-log-manage/audit-log-manage (操作行为标签、关键字筛选、导出 CSV、文件分享/打开)
 *    - pages-admin/error-log-manage/error-log-manage (函数名标签筛选、关键字搜索、导出日志、重置)
 *    - pages-admin/privacy-request-manage/privacy-request-manage (状态/类型标签切换、审批通过/拒绝、清单跳转)
 *    - pages-admin/privacy-data-inventory/privacy-data-inventory (复制 OpenID、导出个人数据台账、刷新数据)
 *    - pages-admin/guide-manage/guide-manage (新建草稿、填写标题、本地预览与返回)
 */

const path = require("path")
const assert = require("node:assert/strict")
const appConfig = require("../app.json")
const { addDays, calculateRentalDays, getChinaToday } = require("../shared/core/dateUtils")
const registeredRoutes = appConfig.pages.concat(appConfig.subPackages.flatMap(pkg => pkg.pages.map(page => `${pkg.root}/${page}`)))
const guideManageRoute = "pages-admin/guide-manage/guide-manage"

// 终端高亮配置
const c = {
  reset: "\x1b[0m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  magenta: "\x1b[35m"
}

let totalSimulated = 0
let passedCount = 0
let failedCount = 0
let activeSimulatedPage = null
const loadedPages = []
const cloudCalls = []
const mockUploadSessions = new Map()
const customerQuote = { id: "quote-1", version: 1, status: "sent", totalCents: 560000, rentalDays: 2 }

function logSuite(title) {
  console.log(`\n${c.bold}${c.cyan}┌── ${title}${c.reset}`)
}

function simulateClick(desc, actionFn) {
  totalSimulated++
  const pass = () => {
    passedCount++
    console.log(`│  ${c.green}✓${c.reset} [CLICK] ${desc}`)
  }
  const fail = (err) => {
    failedCount++
    console.error(`│  ${c.red}✗${c.reset} [FAIL]  ${desc}`)
    console.error(`│     ${c.red}Error: ${err.message}${c.reset}`)
    process.exitCode = 1
  }
  try {
    // Each case clicks the currently displayed page. Navigation in a preceding
    // case must not leave this case interacting with a hidden page instance.
    if (activeSimulatedPage) {
      pageStack.length = 0
      pageStack.push(activeSimulatedPage)
    }
    const result = actionFn()
    if (result && typeof result.then === "function") return result.then(pass, fail)
    pass()
  } catch (err) {
    fail(err)
  }
}

// 模拟全局微信与 App 运行沙箱
const storage = {}
const mockLocalFiles = new Map()
const mockImageBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")
function localFileBytes(filePath) {
  if (mockLocalFiles.has(filePath)) return Buffer.from(mockLocalFiles.get(filePath), "utf8")
  if (/\.(jpg|jpeg|png)$/i.test(filePath)) return mockImageBytes
  throw new Error("local file not found")
}
const mockFs = {
  accessSync: () => {},
  stat: ({ path, success, fail }) => {
    try { success({ stats: { size: localFileBytes(path).length } }) }
    catch (error) { if (fail) fail(error) }
  },
  readFile: ({ filePath, encoding, position = 0, length, success, fail }) => {
    try {
      const bytes = localFileBytes(filePath)
      const content = bytes.subarray(position, length === undefined ? bytes.length : position + length)
      global.wx._lastLocalRead = { filePath, encoding, position, length }
      success({ data: encoding ? content.toString(encoding === "utf-8" ? "utf8" : encoding) : content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength) })
    } catch (error) { if (fail) fail(error) }
  },
  saveFile: ({ tempFilePath, success }) => {
    if (success) success({ savedFilePath: tempFilePath.replace("tmp_", "saved_") })
  },
  unlink: ({ filePath, success, complete } = {}) => {
    mockLocalFiles.delete(filePath)
    if (typeof success === "function") success()
    if (typeof complete === "function") complete()
  },
  writeFile: ({ filePath, data, success, complete } = {}) => {
    mockLocalFiles.set(filePath, String(data || ""))
    if (typeof success === "function") success()
    if (typeof complete === "function") complete()
  }
}

function prepareCsvPreview(page, handover = false) {
  const filePath = "wxfile://usr/preview.csv"
  mockLocalFiles.set(filePath, 'name,note\ncustomer,"first\nsecond"')
  global.wx._lastLocalRead = null
  page.setData(handover
    ? { exportedHandoverPath: filePath, exportedHandoverFileName: "preview.csv", exportingHandover: false }
    : { exportFilePath: filePath, exportFileName: "preview.csv", loading: false, exporting: false })
}

async function verifyCsvPreview(page) {
  for (let i = 0; i < 4; i += 1) await Promise.resolve()
  const preview = page.data.csvPreview
  const read = global.wx._lastLocalRead
  if (!read || read.encoding !== "utf8" || read.length > 128 * 1024) throw new Error("CSV preview did not use a bounded local read")
  if (!preview || preview.loading || preview.rows[1][1] !== "first\nsecond") throw new Error("CSV preview did not show the parsed file content")
  page.handleCloseCsvPreview()
  if (page.data.csvPreview !== null) throw new Error("CSV preview retained content after close")
}

const appInstance = {
  globalData: {
    cloudEnvId: "prod-garage-env",
    _tempCarDetailPreview: null,
    userInfo: { nickName: "体验用户", avatarUrl: "" }
  }
}
global.getApp = () => appInstance

const pageStack = [
  { route: "pages/garage/garage", __route__: "pages/garage/garage" }
]
global.getCurrentPages = () => pageStack

global.wx = {
  env: { USER_DATA_PATH: "wxfile://usr" },
  getStorageSync: (k) => storage[k] || null,
  setStorageSync: (k, v) => { storage[k] = v },
  removeStorageSync: (k) => { delete storage[k] },
  getFileSystemManager: () => mockFs,
  showToast: ({ success, complete } = {}) => {
    if (typeof success === "function") success()
    if (typeof complete === "function") complete()
  },
  showModal: ({ success }) => { if (typeof success === "function") success({ confirm: true, cancel: false }) },
  showLoading: () => {},
  hideLoading: () => {},
  showActionSheet: ({ success }) => { if (typeof success === "function") success({ tapIndex: 0 }) },
  stopPullDownRefresh: () => {},
  navigateTo: ({ url, success }) => {
    const [route, query] = url.replace(/^\//, "").split("?")
    // WeChat passes encoded values to onLoad. A browser's URLSearchParams
    // would hide missing decoding in the target page.
    const options = Object.fromEntries((query || "").split("&").filter(Boolean).map(pair => {
      const separator = pair.indexOf("=")
      return separator < 0 ? [pair, ""] : [pair.slice(0, separator), pair.slice(separator + 1)]
    }))
    pageStack.push({ route, __route__: route, options })
    if (typeof success === "function") success()
  },
  redirectTo: ({ url, success }) => {
    pageStack.pop()
    pageStack.push({ route: url.replace(/^\//, "").split("?")[0], __route__: url.replace(/^\//, "").split("?")[0] })
    if (typeof success === "function") success()
  },
  navigateBack: ({ delta = 1, success }) => {
    for (let i = 0; i < delta; i++) {
      if (pageStack.length > 1) pageStack.pop()
    }
    if (typeof success === "function") success()
  },
  reLaunch: ({ url, success }) => {
    pageStack.length = 0
    pageStack.push({ route: url.replace(/^\//, "").split("?")[0], __route__: url.replace(/^\//, "").split("?")[0] })
    if (typeof success === "function") success()
  },
  switchTab: () => {},
  setNavigationBarTitle: () => {},
  nextTick: (callback) => callback(),
  makePhoneCall: (options) => { global.wx._lastPhoneCall = options },
  setClipboardData: ({ success }) => { if (typeof success === "function") success() },
  getClipboardData: ({ success }) => { if (typeof success === "function") success({ data: "mocked-data" }) },
  openCustomerServiceChat: ({ success }) => { if (typeof success === "function") success() },
  openLocation: (options) => { global.wx._lastLocation = options; if (typeof options.success === "function") options.success() },
  previewImage: () => {},
  chooseImage: ({ success }) => {
    if (typeof success === "function") {
      success({ tempFilePaths: ["wxfile://tmp_car_photo.jpg"], tempFiles: [{ path: "wxfile://tmp_car_photo.jpg", size: 102400 }] })
    }
  },
  chooseMedia: ({ success }) => {
    if (typeof success === "function") {
      success({ tempFiles: [{ tempFilePath: "wxfile://tmp_photo.png", size: mockImageBytes.length }] })
    }
  },
  downloadFile: ({ success, complete }) => {
    if (typeof success === "function") success({ statusCode: 200, tempFilePath: "wxfile://tmp_download.csv" })
    if (typeof complete === "function") complete({ statusCode: 200, tempFilePath: "wxfile://tmp_download.csv" })
  },
  openDocument: ({ fileType, success }) => {
    if (fileType && !["doc", "docx", "xls", "xlsx", "ppt", "pptx", "pdf"].includes(fileType)) throw new Error("unsupported openDocument fileType")
    if (typeof success === "function") success()
  },
  shareFileMessage: ({ success }) => { if (typeof success === "function") success() },
  enableAlertBeforeUnload: () => {},
  disableAlertBeforeUnload: () => {},
  vibrateShort: () => {},
  requestSubscribeMessage: ({ success }) => { if (typeof success === "function") success({ errMsg: "requestSubscribeMessage:ok" }) },
  getSystemInfoSync: () => ({ platform: "devtools", system: "iOS 16.0", windowWidth: 375, windowHeight: 812 }),
  getAccountInfoSync: () => ({ miniProgram: { envVersion: "release", appId: "wx1234567890abcdef" } }),
  cloud: {
    init: () => {},
    downloadFile: ({ success, complete }) => {
      if (typeof success === "function") success({ tempFilePath: "wxfile://tmp_cloud_download.jpg" })
      if (typeof complete === "function") complete({ tempFilePath: "wxfile://tmp_cloud_download.jpg" })
    },
    uploadFile: ({ success, complete }) => {
      if (typeof success === "function") success({ fileID: "cloud://prod-garage-env/uploaded-file.jpg" })
      if (typeof complete === "function") complete({ fileID: "cloud://prod-garage-env/uploaded-file.jpg" })
    },
    callFunction: ({ name, data, success, complete }) => {
      cloudCalls.push({ name, data })
      let result = { ok: true }
      if (name === "adminImageUpload") {
        if (data.action === "begin") {
          const uploadId = `sim_${mockUploadSessions.size + 1}`
          mockUploadSessions.set(uploadId, { ...data, chunks: [] })
          result = { ok: true, uploadId, chunkSize: 192 * 1024, chunkCount: Math.ceil(data.size / (192 * 1024)) }
        } else if (data.action === "chunk") {
          const session = mockUploadSessions.get(data.uploadId)
          if (!session) throw new Error("上传必须先创建鉴权会话")
          session.chunks[data.index] = Buffer.from(data.data, "base64")
        } else if (data.action === "complete") {
          const session = mockUploadSessions.get(data.uploadId)
          if (!session || !Buffer.concat(session.chunks).equals(mockImageBytes)) throw new Error("上传分块内容不完整")
          result.fileID = `cloud://prod-garage-env/${session.kind === "vehicle" ? "vehicle-images" : "handover-images"}/${session.targetId}/${session.stage ? `${session.stage}/` : ""}${Date.now()}_1.${session.extension}`
        } else if (data.action === "cleanup") {
          result = { ok: true, removed: 0, hasMore: false }
        } else if (data.action === "abort") {
          mockUploadSessions.delete(data.uploadId)
        }
      } else if (name === "garageVehicleList") {
        result = {
          ok: true,
          total: 2,
          page: 0,
          hasMore: false,
          categoryCounts: { all: 2, supercar: 1, luxury_sedan: 1 },
          list: [
            {
              id: "car-911",
              name: "保时捷 911 Carrera S",
              brand: "保时捷",
              category: "supercar",
              city: "上海",
              priceDay: 2800,
              priceText: "￥2,800/天",
              status: "available",
              cover: "https://example.com/911.jpg"
            },
            {
              id: "car-panamera",
              name: "保时捷 Panamera",
              brand: "保时捷",
              category: "luxury_sedan",
              city: "北京",
              priceDay: 2200,
              priceText: "￥2,200/天",
              status: "available",
              cover: "https://example.com/panamera.jpg"
            }
          ]
        }
      } else if (name === "vehiclePublicDetail" || name === "vehicleDetail") {
        const car = {
          id: (data && data.id) || "car-911",
          name: "保时捷 911 Carrera S",
          brand: "保时捷",
          brandModel: "保时捷 911 Carrera S",
          category: "supercar",
          vehicleType: "sports",
          city: "上海",
          location: "上海",
          priceDay: 2800,
          deposit: 10000,
          plateNumber: "沪A91100",
          status: "active",
          transmission: "automatic",
          fuelType: "gasoline",
          registerDate: "2025-05-20",
          images: ["https://example.com/911-1.jpg", "https://example.com/911-2.jpg"],
          cover: "https://example.com/911-1.jpg",
          features: ["3.0T 双涡轮", "后置后驱", "PDK 变速箱"]
        }
        result = { ok: true, car, vehicle: car, detail: car }
      } else if (name === "favoriteStatus") {
        result = { ok: true, favorited: false }
      } else if (name === "favoriteSet") {
        result = { ok: true, favorited: Boolean(data && data.favorited) }
      } else if (name === "favoriteMyList") {
        result = {
          ok: true,
          list: [
            { id: "car-911", name: "保时捷 911 Carrera S", brand: "保时捷", priceDay: 2800, priceText: "今日 ￥2800 / 24小时", status: "available", cover: "https://example.com/911.jpg" },
            { id: "car-panamera", name: "保时捷 Panamera", brand: "保时捷", priceDay: 2200, priceText: "今日 ￥2200 / 24小时", status: "available", cover: "https://example.com/panamera.jpg" }
          ],
          hasMore: false
        }
      } else if (name === "vehicleAvailabilityCheck") {
        const daily = Array.from({ length: calculateRentalDays(data.startDate, data.endDate) }, (_, i) => ({
          date: addDays(data.startDate, i), dailyRate: 2800, label: "基础日租"
        }))
        const estimatedTotal = daily.length * 2800
        result = {
          ok: true, ...data, available: true, conflictCount: 0, inquiryCount: 0,
          priceSummary: { daily, estimatedTotal, estimatedTotalText: `￥${estimatedTotal}`, specialDayCount: 0 }
        }
      } else if (name === "bookingCreate") {
        result = { ok: true, id: "bk-2026-001", message: "预约已提交" }
      } else if (name === "bookingUpdateCoordination") {
        result = { ok: true, ...data }
      } else if (name === "bookingMyList" || name === "bookingList") {
        result = {
          ok: true,
          total: 1,
          hasMore: false,
          list: [
            {
              id: "bk-2026-001",
              bookingId: "bk-2026-001",
              vehicleId: "car-911",
              vehicleName: "保时捷 911 Carrera S",
              startDate: "2026-10-01",
              endDate: "2026-10-03",
              status: "pending",
              coordinationStatus: "unassigned",
              priority: "normal",
              city: "上海",
              userName: "张先生",
              contactPhone: "13800000000",
              createdAt: Date.now()
            }
          ]
        }
      } else if (name === "bookingQuoteRespond") {
        if (data.bookingId !== "bk-2026-001" || data.quoteId !== customerQuote.id || customerQuote.status !== "sent" ||
            !["requestAdjustment", "confirm"].includes(data.action)) {
          result = { ok: false, code: "VERSION_CONFLICT" }
        } else {
          customerQuote.status = data.action === "confirm" ? "confirmed" : "adjustment_requested"
          customerQuote.adjustmentNote = data.adjustmentNote
          result = { ok: true, bookingStatus: customerQuote.status, quoteId: customerQuote.id, adjustmentNote: data.adjustmentNote }
        }
      } else if (name === "bookingMyDetail" || name === "bookingDetail") {
        const item = {
          id: "bk-2026-001",
          bookingId: "bk-2026-001",
          vehicleId: "car-911",
          vehicleName: "保时捷 911 Carrera S",
          startDate: "2026-10-01",
          endDate: "2026-10-03",
          status: "pending",
          coordinationStatus: "unassigned",
          priority: "normal",
          city: "上海",
          userName: "张先生",
          contactPhone: "13800000000",
          adminRemark: "",
          adminRemarkDraft: "",
          tags: []
        }
        if (name === "bookingMyDetail") item.status = customerQuote.status === "sent" ? "quoted" : customerQuote.status
        result = {
          ok: true,
          booking: item,
          detail: item,
          latestQuote: name === "bookingMyDetail" ? { ...customerQuote } : {
            amount: 5600,
            validUntil: "2026-10-01 12:00",
            status: "pending"
          },
          handovers: []
        }
      } else if (name === "contentGuides") {
        result = {
          ok: true,
          guide: {
            slug: "weekend-short-trip-prep-2026",
            title: "周末自驾游出行指南",
            summary: "带您领略短途奢华自驾体验",
            body: "精选路线与检查清单...",
            relatedVehicles: [{ id: "car-911", name: "保时捷 911 Carrera S" }]
          }
        }
      } else if (name === "contentGuideList") {
        result = {
          ok: true,
          list: [{ id: "guide-001", slug: "weekend-short-trip-prep-2026", title: "周末自驾游出行指南" }]
        }
      } else if (name === "contentGuideManage" && data.action === "list") {
        result = { ok: true, list: [], nextCursor: "" }
      } else if (name === "privacyRequestMyList" || name === "privacyRequestList") {
        result = {
          ok: true,
          list: [{ id: "req-001", type: "access", status: "completed", createdAt: Date.now() }],
          hasMore: false
        }
      } else if (name === "getMyPermissions") {
        result = {
          ok: true,
          roles: ["admin"],
          canManageVehicles: true,
          canManageBookings: true,
          canManageRoles: true,
          canManageConfig: true,
          canManageLogs: true,
          canManagePrivacy: true,
          canExportData: true,
          canViewAuditLogs: true
        }
      } else if (name === "bookingCalendarList") {
        result = {
          ok: true,
          month: "2026-10",
          blocks: [],
          occupancies: [],
          priceRules: []
        }
      } else if (name === "operationSummaryGet") {
        result = {
          ok: true,
          activeVehicles: 15,
          totalBookings: 88,
          pendingBookings: 3,
          healthScore: 99
        }
      } else if (name === "vehicleList") {
        result = {
          ok: true,
          total: 1,
          list: [
            {
              id: "car-911",
              name: "保时捷 911 Carrera S",
              brandModel: "保时捷 911 Carrera S",
              brand: "保时捷",
              status: "active",
              plateNumber: "沪A91100"
            }
          ],
          hasMore: false
        }
      } else if (name === "analyticsOverview") {
        result = {
          ok: true,
          topN: (data && data.topN) || 3,
          days: (data && data.days) || 7,
          metrics: {
            garage_view: 500,
            vehicle_detail: 300,
            pricing_view: 200,
            booking_start: 100,
            booking_submit: 45
          },
          conversionRate: 8.5,
          quoteMetrics: {},
          trustProfileMetrics: {},
          contentAnalytics: { topContents: [], topVehicles: [], topSources: [] },
          trend: [],
          contentTrend: [],
          sceneFunnels: []
        }
      } else if (name === "roleList") {
        result = {
          ok: true,
          page: 0,
          pageSize: 20,
          hasMore: false,
          truncated: false,
          list: [{ id: "role_admin", openid: "admin-openid", isAdmin: true, permissions: ["admin", "vehicle_manage", "booking_manage"] }]
        }
      } else if (name === "operationConfigGet") {
        result = {
          ok: true,
          config: {
            cityOptions: ["杭州", "上海"], servicePhone: "18800001111", emergencyPhone: "18800002222",
            serviceHoursText: "周一至周五 10:00–18:00", serviceHubs: [{
              id: "test-hz-store", city: "杭州", name: "测试杭州门店", type: "store",
              address: "测试地址一号", feeText: "按保存说明确认", latitude: 30.2, longitude: 120.1
            }]
          }
        }
      } else if (name === "operationConfigUpdate") {
        result = { ok: true, config: data.config }
      } else if (name === "systemHealthCheck") {
        result = {
          ok: true,
          status: "healthy",
          checks: [{ item: "database", ok: true }, { item: "storage", ok: true }]
        }
      } else if (name === "auditLogList") {
        result = {
          ok: true,
          list: [{ id: "log-001", action: "vehicle_update", time: Date.now() }],
          hasMore: false
        }
      } else if (name === "errorLogList") {
        result = {
          ok: true,
          list: [{ id: "err-001", message: "Network timeout", count: 1 }],
          hasMore: false
        }
      } else if (name === "privacyRequestDataInventory") {
        result = data.mode === "export"
          ? { ok: true, csvText: "类型,记录\n申请,req-001", fileName: "privacy-data.csv", exportToken: "a".repeat(40) }
          : data.mode === "confirmExport"
            ? { ok: true, confirmed: true }
            : { ok: true, request: { id: "req-001", type: "access", status: "processing", openid: "user-openid-123" },
              bookings: { list: [], count: 0 }, quotes: { list: [], count: 0 }, handovers: { list: [], count: 0 },
              favorites: { list: [], count: 0 }, privacyRequests: { list: [], count: 0 }, partial: false }
      } else if (name === "getOpenid") {
        result = { ok: true, openid: "mock-user-openid-12345" }
      }

      if (typeof success === "function") success({ result })
      if (typeof complete === "function") complete({ result })
    }
  }
}

// 深度 path-resolving setData 实现（完美模拟微信 setData 路径操作如 'form.plateNumber'）
function applySetData(targetData, patch, cb) {
  Object.keys(patch || {}).forEach((key) => {
    if (key.includes(".") || key.includes("[")) {
      const parts = key.replace(/\[(\d+)\]/g, ".$1").split(".")
      let curr = targetData
      for (let i = 0; i < parts.length - 1; i++) {
        if (!curr[parts[i]] || typeof curr[parts[i]] !== "object") {
          curr[parts[i]] = /^\d+$/.test(parts[i + 1]) ? [] : {}
        }
        curr = curr[parts[i]]
      }
      curr[parts[parts.length - 1]] = patch[key]
    }
    else targetData[key] = patch[key]
  })
  if (typeof cb === "function") cb()
}

// 组件与页面加载器工厂
function loadComponent(compPath) {
  let definition = null
  global.Component = (def) => { definition = def }
  const fullPath = path.resolve(__dirname, "..", compPath)
  delete require.cache[require.resolve(fullPath)]
  require(fullPath)

  const instance = {
    ...definition.methods,
    data: { ...(definition.data || {}) },
    properties: { ...(definition.properties || {}) },
    observers: { ...(definition.observers || {}) },
    setData(patch, cb) {
      applySetData(this.data, patch, cb)
    },
    triggerEvent(eventName, detail) {
      this._lastTriggeredEvent = { eventName, detail }
    },
    attached: definition.lifetimes && definition.lifetimes.attached,
    detached: definition.lifetimes && definition.lifetimes.detached
  }

  // 绑定 methods this 上下文
  Object.keys(definition.methods || {}).forEach((m) => {
    instance[m] = definition.methods[m].bind(instance)
  })

  return instance
}

function loadPage(pagePath, options = {}) {
  let definition = null
  global.Page = (def) => { definition = def }
  const fullPath = path.resolve(__dirname, "..", pagePath)
  delete require.cache[require.resolve(fullPath)]
  require(fullPath)

  const instance = {
    ...definition,
    route: pagePath,
    __route__: pagePath,
    data: { ...(definition.data || {}) },
    setData(patch, cb) {
      applySetData(this.data, patch, cb)
    },
    selectComponent: () => null
  }

  // 绑定所有成员方法到实例
  Object.keys(definition).forEach((k) => {
    if (typeof definition[k] === "function") {
      instance[k] = definition[k].bind(instance)
    }
  })

  activeSimulatedPage = instance
  loadedPages.push(instance)
  pageStack.length = 0
  pageStack.push(instance)
  // 自动执行已声明的生命周期
  if (typeof instance.onLoad === "function") instance.onLoad(options)
  if (typeof instance.onReady === "function") instance.onReady()
  if (typeof instance.onShow === "function") instance.onShow()

  return instance
}

// 模拟事件对象构建器
function makeEvent(dataset = {}, detail = {}) {
  return {
    currentTarget: { dataset },
    target: { dataset },
    detail
  }
}

async function runSimulation() {
console.log(`${c.bold}${c.magenta}========================================================================${c.reset}`)
console.log(`${c.bold}${c.magenta}   爱迦租车小程序 - 全量组件与 ${registeredRoutes.length} 页面交互点击自动化仿真套件   ${c.reset}`)
console.log(`${c.bold}${c.magenta}========================================================================${c.reset}`)

// ========================================================================
// 1. 自定义组件交互点击仿真
// ========================================================================
logSuite("1. 自定义组件: components/car-card (车辆卡片)")
const carCard = loadComponent("components/car-card/car-card")
carCard.setData({
  car: {
    id: "car-911",
    name: "保时捷 911 Carrera S",
    priceText: "￥2,800/天",
    status: "available",
    cover: "https://example.com/cover.jpg"
  }
})

simulateClick("点击车辆卡片整体 (handleTap) -> 触发触感反馈与 cardtap 事件", () => {
  carCard.handleTap()
  if (!carCard._lastTriggeredEvent || carCard._lastTriggeredEvent.eventName !== "cardtap") {
    throw new Error("cardtap 事件未正确分发")
  }
  if (carCard._lastTriggeredEvent.detail.carId !== "car-911") {
    throw new Error("cardtap 分发的 carId 不匹配")
  }
})

simulateClick("车辆大图加载成功事件 (handleImageLoad) -> 状态标记成功", () => {
  carCard.handleImageLoad()
  if (carCard.data.imageLoading || carCard.data.imageFailed) {
    throw new Error("图片加载后 loading/failed 状态未恢复")
  }
})

simulateClick("车辆大图加载失败事件 (handleImageError) -> 错误兜底生效", () => {
  carCard.handleImageError()
  if (carCard.data.imageLoading) {
    throw new Error("图片异常后 loading 未结束")
  }
})

logSuite("2. 自定义组件: components/core-nav (全景底部导航栏)")
const coreNav = loadComponent("components/core-nav/core-nav")
if (typeof coreNav.attached === "function") coreNav.attached()

simulateClick("点击导航 Tab:「我的」页面 (handleNavigate: mine)", () => {
  coreNav.setData({ activeKey: "garage" })
  coreNav.handleNavigate(makeEvent({ key: "mine" }))
  const currentPage = pageStack[pageStack.length - 1]
  if (currentPage.route !== "pages/mine/mine") {
    throw new Error(`导航未能成功切换至 pages/mine/mine，当前为: ${currentPage.route}`)
  }
})

simulateClick("点击导航 Tab:「预约」页面 (handleNavigate: bookings)", () => {
  coreNav.setData({ activeKey: "mine" })
  coreNav.handleNavigate(makeEvent({ key: "bookings" }))
  const currentPage = pageStack[pageStack.length - 1]
  if (currentPage.route !== "pages/bookings/bookings") {
    throw new Error(`导航未能成功切换至 pages/bookings/bookings`)
  }
})

simulateClick("点击导航 Tab:「收藏」页面 (handleNavigate: favorites)", () => {
  coreNav.setData({ activeKey: "bookings" })
  coreNav.handleNavigate(makeEvent({ key: "favorites" }))
  const currentPage = pageStack[pageStack.length - 1]
  if (currentPage.route !== "pages/favorites/favorites") {
    throw new Error(`导航未能成功切换至 pages/favorites/favorites`)
  }
})

simulateClick("点击导航 Tab: 回到「车库」首页 (handleNavigate: garage)", () => {
  coreNav.setData({ activeKey: "favorites" })
  coreNav.handleNavigate(makeEvent({ key: "garage" }))
  const currentPage = pageStack[pageStack.length - 1]
  if (currentPage.route !== "pages/garage/garage") {
    throw new Error(`导航未能成功切换至 pages/garage/garage`)
  }
})

simulateClick("点击当前激活的导航 Tab -> 自动拦截无需重复跳转", () => {
  const stackLenBefore = pageStack.length
  coreNav.setData({ activeKey: "garage" })
  coreNav.handleNavigate(makeEvent({ key: "garage" }))
  if (pageStack.length !== stackLenBefore) {
    throw new Error("点击当前激活 Tab 时发生多余的入栈")
  }
})

// ========================================================================
// 2. 主包及单页分包交互点击仿真
// ========================================================================
logSuite("3. 主包页面: pages/garage/garage (车库首页)")
const garagePage = loadPage("pages/garage/garage")

simulateClick("展开车库热搜，再收起", () => {
  garagePage.handleToggleHotSearch()
  assert.equal(garagePage.data.showHotSearch, true)
  garagePage.handleToggleHotSearch()
  assert.equal(garagePage.data.showHotSearch, false)
})

simulateClick("点击分类 Tab:「超级跑车」(handleCategoryTap)", () => {
  garagePage.handleCategoryTap(makeEvent({ categoryId: "supercar" }))
  if (garagePage.data.currentCategory !== "supercar") throw new Error("选中分类状态不匹配")
})

simulateClick("点击城市筛选:「上海」(handleCityFilterTap)", () => {
  garagePage.handleCityFilterTap(makeEvent({ city: "上海" }))
  if (garagePage.data.selectedCity !== "上海") throw new Error("选中城市状态不匹配")
})

simulateClick("点击可用性状态筛选:「可预约」(handleAvailabilityFilterTap)", () => {
  garagePage.handleAvailabilityFilterTap(makeEvent({ mode: "available" }))
  if (!garagePage.data.availableOnly) throw new Error("可用性筛选未开启")
})

simulateClick("点击「查看全部状态」重置筛选 (handleShowAllStatuses)", () => {
  garagePage.handleShowAllStatuses()
  if (garagePage.data.availableOnly) throw new Error("可用性筛选未关闭")
})

simulateClick("点击排序切换:「价格从低到高」(handleSortChange)", () => {
  garagePage.handleSortChange(makeEvent({ sort: "price_asc" }))
  if (garagePage.data.sortBy !== "price_asc") throw new Error("排序未切换为 price_asc")
  if (garagePage.data.filteredCars.length >= 2) {
    const firstPrice = Number(garagePage.data.filteredCars[0].priceDay) || 0
    const secondPrice = Number(garagePage.data.filteredCars[1].priceDay) || 0
    if (firstPrice > secondPrice) throw new Error("车辆列表未按价格升序排序")
  }
})

simulateClick("在车型搜索框中输入关键字并实时过滤 (handleSearchInput)", () => {
  garagePage.handleSearchInput(makeEvent({}, { value: "保时捷" }))
  if (garagePage.data.searchKeyword !== "保时捷") throw new Error("搜索关键字未保存")
})

simulateClick("在车型搜索框软键盘确认检索 (handleSearchConfirm)", () => {
  garagePage.handleSearchConfirm(makeEvent({}, { value: "保时捷" }))
  if (garagePage.data.searchKeyword !== "保时捷") throw new Error("搜索确认未成功触发")
})

simulateClick("点击搜索框清空按钮 (handleClearSearch)", () => {
  garagePage.handleClearSearch()
  if (garagePage.data.searchKeyword !== "") throw new Error("搜索关键字未清空")
})

simulateClick("点击车库热搜推荐词芯片 (handleHotSearchTap)", () => {
  garagePage.handleHotSearchTap(makeEvent({ keyword: "911" }))
  if (garagePage.data.searchKeyword !== "911") throw new Error("热搜词未应用到 searchKeyword")
  garagePage.handleClearSearch()
  if (garagePage.data.searchKeyword !== "") throw new Error("搜索词未清空")
})

simulateClick("点击关闭车库公告栏 (handleDismissAnnouncement)", () => {
  garagePage.setData({ announcementText: "系统维护测试公告", announcementDismissed: false })
  garagePage.handleDismissAnnouncement()
  if (!garagePage.data.announcementDismissed) throw new Error("公告未被成功关闭")
})

simulateClick("点击空态「重置全部筛选」(handleResetAllFilters)", () => {
  garagePage.setData({ currentCategory: "supercar", selectedCity: "上海" })
  garagePage.handleResetAllFilters()
  if (garagePage.data.currentCategory !== "all" || garagePage.data.selectedCity !== "") {
    throw new Error("筛选重置未恢复默认状态")
  }
})

simulateClick("点击拨打客服电话 (handlePhoneCall)", () => {
  garagePage.handlePhoneCall()
})

simulateClick("点击页面上拉触底加载更多 (handleLoadMore)", () => {
  garagePage.handleLoadMore()
})

simulateClick("点击网络异常或重试按钮 (handleRetryLoad)", () => {
  garagePage.handleRetryLoad()
})

const tripStart = addDays(getChinaToday(), 1)
const tripEnd = addDays(tripStart, 2)
simulateClick("车库选择取车城市，再切回全部城市", () => {
  const index = garagePage.data.cityChoices.indexOf("杭州")
  assert.ok(index > 0)
  garagePage.handleCityPick(makeEvent({}, { value: index }))
  assert.equal(garagePage.data.selectedCity, "杭州")
  garagePage.handleCityPick(makeEvent({}, { value: 0 }))
  assert.equal(garagePage.data.selectedCity, "")
})

simulateClick("先选单日再清除，不携带过期日期", () => {
  garagePage.handleTripChange(makeEvent({ field: "startDate" }, { value: tripStart }))
  assert.equal(garagePage.data.trip.days, 1)
  garagePage.handleClearTrip()
  assert.equal(garagePage.data.trip.days, 0)
})

simulateClick("车库预约明天起三天，不把日期写入分享链接", () => {
  garagePage.handleTripChange(makeEvent({ field: "startDate" }, { value: tripStart }))
  garagePage.handleTripChange(makeEvent({ field: "endDate" }, { value: tripEnd }))
  assert.equal(garagePage.data.trip.days, 3)
  assert.doesNotMatch(garagePage.onShareAppMessage().path, /startDate|endDate/)
  assert.doesNotMatch(garagePage.onShareTimeline().query, /startDate|endDate/)
})

let detailOptions
simulateClick("点击车辆卡片进入详情 (handleCarTap)", () => {
  garagePage.handleCarTap(makeEvent({ carId: "car-911" }))
  assert.equal(pageStack.at(-1).route, "pages/car-detail/car-detail")
  detailOptions = pageStack.at(-1).options
  assert.deepEqual(detailOptions, { carId: "car-911", startDate: tripStart, endDate: tripEnd })
})

logSuite("4. 主包页面: pages/car-detail/car-detail (车辆详情)")
const carDetailPage = loadPage("pages/car-detail/car-detail", detailOptions)

simulateClick("详情沿用车库日期，试算天数含首尾", () => {
  assert.equal(carDetailPage.data.trip.startDate, tripStart)
  assert.equal(carDetailPage.data.trip.endDate, tripEnd)
  assert.equal(carDetailPage.data.trialDays, 3)
})

simulateClick("滑动切换车辆头图轮播 (handleHeroSwiperChange)", () => {
  carDetailPage.handleHeroSwiperChange(makeEvent({}, { current: 1 }))
  if (carDetailPage.data.currentImageIndex !== 1) throw new Error("轮播当前索引未更新")
})

simulateClick("点击车辆头图预览全屏大图 (handleHeroImageTap)", () => {
  carDetailPage.handleHeroImageTap(makeEvent({ index: 0 }))
})

simulateClick("头图加载异常重试点击 (handleRetryHeroImage)", () => {
  carDetailPage.handleRetryHeroImage(makeEvent({ index: 0 }))
})

simulateClick("点击收藏/取消收藏按钮 (handleFavoriteTap)", () => {
  carDetailPage.handleFavoriteTap()
})

simulateClick("点击切换车型配置参数模态:「奢享座舱」(handleSpecTabChange: cabin)", () => {
  carDetailPage.handleSpecTabChange(makeEvent({ tab: "cabin" }))
  if (carDetailPage.data.specTab !== "cabin") throw new Error("配置卡片未切换至奢享座舱")
  carDetailPage.handleSpecTabChange(makeEvent({ tab: "perf" }))
  if (carDetailPage.data.specTab !== "perf") throw new Error("配置卡片未恢复至动力驾控")
})

simulateClick("查看交付与保障说明并关闭弹窗 (handleTogglePrivilegeModal)", () => {
  carDetailPage.handleTogglePrivilegeModal()
  if (!carDetailPage.data.privilegeModalVisible) throw new Error("交付与保障说明未开启")
  carDetailPage.handleClosePrivilegeModal()
  if (carDetailPage.data.privilegeModalVisible) throw new Error("权益保障弹窗未关闭")
})

simulateClick("点击切换租期试算天数:「3天」(handleTrialDaysChange: 3)", () => {
  carDetailPage.handleTrialDaysChange(makeEvent({ days: 3 }))
  if (carDetailPage.data.trialDays !== 3) throw new Error("试算租期未切换为 3 天")
  carDetailPage.handleTrialDaysChange(makeEvent({ days: 1 }))
  if (carDetailPage.data.trialDays !== 1) throw new Error("试算租期未恢复为 1 天")
})

simulateClick("点击展开/折叠价格说明手风琴 (handleTogglePricing)", () => {
  const prev = carDetailPage.data.pricingExpanded
  carDetailPage.handleTogglePricing()
  if (carDetailPage.data.pricingExpanded === prev) throw new Error("价格折叠状态未反转")
})

simulateClick("点击展开/折叠用车规则手风琴 (handleToggleRentalRules)", () => {
  const prev = carDetailPage.data.rulesExpanded
  carDetailPage.handleToggleRentalRules()
  if (carDetailPage.data.rulesExpanded === prev) throw new Error("规则折叠状态未反转")
})

simulateClick("点击展开/折叠安心保障档案手风琴 (handleToggleTrustArchive)", () => {
  const prev = carDetailPage.data.trustExpanded
  carDetailPage.handleToggleTrustArchive()
  if (carDetailPage.data.trustExpanded === prev) throw new Error("档案折叠状态未反转")
})

simulateClick("点击生成专属分享海报 (handleOpenPosterModal)", () => {
  carDetailPage.handleOpenPosterModal()
  if (!carDetailPage.data.posterModalVisible) throw new Error("海报弹窗未开启")
})

simulateClick("点击保存分享海报图片 (handleSavePoster)", () => {
  carDetailPage.handleSavePoster()
})

simulateClick("点击关闭海报弹窗 (handleClosePosterModal)", () => {
  carDetailPage.handleClosePosterModal()
  if (carDetailPage.data.posterModalVisible) throw new Error("海报弹窗未关闭")
})

simulateClick("点击门店位置导航 (handleOpenLocation)", () => {
  carDetailPage.handleOpenLocation()
})

simulateClick("点击一键复制车辆专属编号 (handleCopyCarId)", () => {
  carDetailPage.handleCopyCarId()
})

simulateClick("点击在线客服咨询 (handleOpenCustomerService)", () => {
  carDetailPage.handleOpenCustomerService()
})

simulateClick("点击拨打车库咨询电话 (handlePhoneCall)", () => {
  carDetailPage.handlePhoneCall()
})

simulateClick("点击关联场景指南推荐标签 (handleRelatedGuideTap)", () => {
  carDetailPage.handleRelatedGuideTap(makeEvent({ id: "guide-001", scene: "detail-recommend" }))
})

simulateClick("点击详情重试加载按钮 (handleRetryLoad)", () => {
  carDetailPage.handleRetryLoad()
})

let bookingOptions
simulateClick("详情修改还车日，按新租期进入预约表单", () => {
  carDetailPage.handleTripDate(makeEvent({ field: "startDate" }, { value: tripStart }))
  carDetailPage.handleTripDate(makeEvent({ field: "endDate" }, { value: addDays(tripStart, 3) }))
  carDetailPage.handleBookingTap()
  assert.equal(pageStack.at(-1).route, "pages/booking/booking")
  bookingOptions = pageStack.at(-1).options
  assert.equal(bookingOptions.vehicleId, "car-911")
  assert.equal(bookingOptions.city, encodeURIComponent("上海"))
  assert.equal(bookingOptions.startDate, tripStart)
  assert.equal(bookingOptions.endDate, addDays(tripStart, 3))
})

simulateClick("点击返回车库首页 (handleBackGarage)", () => {
  carDetailPage.handleBackGarage()
})

logSuite("5. 分包页面: pages/booking/booking (预约提交)")
const bookingPage = loadPage("pages/booking/booking", bookingOptions)

simulateClick("预约表单复核四天行程及参考租金，再改为今天取车", () => {
  assert.equal(bookingPage.data.form.city, "上海")
  assert.equal(bookingPage.data.form.startDate, tripStart)
  assert.equal(bookingPage.data.form.endDate, addDays(tripStart, 3))
  assert.equal(bookingPage.data.priceCalendarSummary.estimatedTotal, 11200)
  bookingPage.handleDateShortcut(makeEvent({ action: "today" }))
  assert.equal(bookingPage.data.form.startDate, getChinaToday())
})

simulateClick("网点配置读取失败后重新加载 (handleRetryServiceConfig)", () => {
  bookingPage.setData({ operationConfigLoading: false, operationConfigFailed: true })
  const before = cloudCalls.filter((call) => call.name === "operationConfigGet").length
  bookingPage.handleRetryServiceConfig()
  const after = cloudCalls.filter((call) => call.name === "operationConfigGet").length
  if (after !== before + 1) throw new Error("网点重试未重新请求配置")
  if (bookingPage.data.operationConfigLoading || bookingPage.data.operationConfigFailed) throw new Error("网点读取成功后未恢复状态")
})

simulateClick("输入联系人姓名 (handleInput: userName)", () => {
  bookingPage.handleInput(makeEvent({ field: "userName" }, { value: "李先生" }))
  if (bookingPage.data.form.userName !== "李先生") throw new Error("姓名录入失败")
})

simulateClick("输入联系电话 (handleInput: phone)", () => {
  bookingPage.handleInput(makeEvent({ field: "phone" }, { value: "13812345678" }))
  if (bookingPage.data.form.phone !== "13812345678") throw new Error("电话录入失败")
})

simulateClick("按需展开其他用车需求", () => {
  assert.equal(bookingPage.data.noteExpanded, false)
  bookingPage.handleToggleNote()
  assert.equal(bookingPage.data.noteExpanded, true)
})

simulateClick("填写备注，收起再展开仍保留内容", () => {
  bookingPage.handleInput(makeEvent({ field: "note" }, { value: "预计下午到店" }))
  bookingPage.handleToggleNote()
  assert.equal(bookingPage.data.noteExpanded, false)
  bookingPage.handleToggleNote()
  assert.equal(bookingPage.data.noteExpanded, true)
  assert.equal(bookingPage.data.form.note, "预计下午到店")
})

simulateClick("快捷点击租期天数: 3天 (handleDateShortcut: three-days)", () => {
  bookingPage.handleDateShortcut(makeEvent({ action: "three-days" }))
  const today = getChinaToday()
  assert.deepEqual(cloudCalls.filter(call => call.name === "vehicleAvailabilityCheck").at(-1).data, {
    vehicleId: "car-911", startDate: today, endDate: addDays(today, 2)
  })
  assert.equal(bookingPage.data.availabilityState, "clear")
  assert.equal(bookingPage.data.priceCalendarSummary.estimatedTotal, 8400)
})

simulateClick("选择取车/还车日期 (handleDateChange: startDate)", () => {
  const tomorrow = addDays(bookingPage.data.today, 1)
  bookingPage.handleDateChange(makeEvent({ field: "startDate" }, { value: tomorrow }))
  assert.equal(cloudCalls.filter(call => call.name === "vehicleAvailabilityCheck").at(-1).data.startDate, tomorrow)
  assert.equal(bookingPage.data.priceCalendarSummary.estimatedTotal, 5600)
})

simulateClick("切换提车服务城市 (handleCityChange)", () => {
  bookingPage.handleCityChange(makeEvent({}, { value: 0 }))
})

simulateClick("切换接送网点/服务枢纽 (handlePickupHubChange)", () => {
  bookingPage.handlePickupHubChange(makeEvent({}, { value: 0 }))
  if (bookingPage.data.form.pickupLocation !== "测试杭州门店") throw new Error("未选择已保存网点")
})

simulateClick("主动勾选隐私与租车服务协议 (handlePrivacyAgreementChange)", () => {
  bookingPage.handlePrivacyAgreementChange(makeEvent({}, { value: ["agreed"] }))
  if (!bookingPage.data.privacyAgreed) throw new Error("隐私协议勾选未生效")
})

simulateClick("点击查看隐私与数据安全政策详情 (handleOpenPrivacyPolicy)", () => {
  bookingPage.handleOpenPrivacyPolicy()
})

simulateClick("展开租赁合同并看到正文和验车单，再收起返回预约", () => {
  const savedForm = JSON.stringify(bookingPage.data.form)
  bookingPage.handlePreviewContract()
  assert.ok(bookingPage.data.contractExpanded && bookingPage.data.contractBlocks.some(block => block.text && block.text.includes("承租")))
  assert.ok(bookingPage.data.contractBlocks.some(block => block.image))
  bookingPage.handlePreviewContract()
  assert.equal(bookingPage.data.contractExpanded, false)
  assert.equal(JSON.stringify(bookingPage.data.form), savedForm)
})

simulateClick("点击提交预约订单 (handleSubmit)", () => {
  bookingPage.handleSubmit()
  assert.equal(bookingPage.data.submitSuccess, true)
  assert.equal(bookingPage.data.submittedBookingId, "bk-2026-001")
  const submission = cloudCalls.filter(call => call.name === "bookingCreate").at(-1).data
  assert.equal(submission.vehicleId, "car-911")
  assert.equal(submission.startDate, addDays(bookingPage.data.today, 1))
  assert.equal(submission.endDate, addDays(bookingPage.data.today, 2))
  assert.equal(submission.pickupLocation, "测试杭州门店")
})

simulateClick("预约成功后点击查看预约详情 (handleViewSubmittedBooking)", () => {
  bookingPage.handleViewSubmittedBooking()
})

simulateClick("点击继续探索车库其他座驾 (handleContinueBrowse)", () => {
  bookingPage.handleContinueBrowse()
})

simulateClick("点击返回车库主页 (handleBackGarage)", () => {
  bookingPage.handleBackGarage()
})

simulateClick("点击致电专属管家电话咨询 (handleCallServicePhone)", () => {
  bookingPage.handleCallServicePhone()
  if (!wx._lastPhoneCall || wx._lastPhoneCall.phoneNumber !== "18800001111") {
    throw new Error("未正确拨打专属管家咨询电话")
  }
})

logSuite("6. 分包页面: pages/bookings/bookings (我的预约列表)")
const bookingsPage = loadPage("pages/bookings/bookings")

simulateClick("点击切换预约状态筛选:「全部」(handleFilterTap: all)", () => {
  bookingsPage.handleFilterTap(makeEvent({ filter: "all" }))
  if (bookingsPage.data.currentFilter !== "all") throw new Error("状态筛选未切换为 all")
})

simulateClick("点击切换预约状态筛选:「进行中」(handleFilterTap: ongoing)", () => {
  bookingsPage.handleFilterTap(makeEvent({ filter: "ongoing" }))
  if (bookingsPage.data.currentFilter !== "ongoing") throw new Error("状态筛选未切换为 ongoing")
})

simulateClick("点击预约卡片查看单据详情 (handleViewDetail)", () => {
  bookingsPage.handleViewDetail(makeEvent({ id: "bk-2026-001" }))
})

simulateClick("点击取消预约单据 (handleCancel)", () => {
  bookingsPage.handleCancel(makeEvent({ id: "bk-2026-001" }))
})

simulateClick("点击重置展示全部预约 (handleShowAllBookings)", () => {
  bookingsPage.handleShowAllBookings()
})

simulateClick("点击上拉触底加载下一页预约 (handleLoadMore)", () => {
  bookingsPage.handleLoadMore()
})

simulateClick("点击网络重试加载预约 (handleRetryLoad)", () => {
  bookingsPage.handleRetryLoad()
})

logSuite("7. 主包页面: pages/booking-detail/booking-detail (预约详情与行程进度)")
const bookingDetailPage = loadPage("pages/booking-detail/booking-detail", { id: "bk-2026-001" })

simulateClick("点击一键复制预约单号 (handleCopyBookingId)", () => {
  bookingDetailPage.handleCopyBookingId()
})

simulateClick("点击紧急服务热线拨号 (handleEmergencyCall)", () => {
  bookingDetailPage.handleEmergencyCall()
  if (!wx._lastPhoneCall || wx._lastPhoneCall.phoneNumber !== "18800002222") throw new Error("未拨打独立救援电话")
})

simulateClick("点击取车门店位置导航 (handleOpenLocation)", () => {
  bookingDetailPage.setData({ booking: { ...bookingDetailPage.data.booking, city: "杭州", pickupLocation: "测试杭州门店" } })
  bookingDetailPage.handleOpenLocation()
  if (!wx._lastLocation || wx._lastLocation.latitude !== 30.2 || wx._lastLocation.address !== "测试地址一号") throw new Error("未使用已保存导航坐标")
})

simulateClick("点击关联车辆信息卡片查看车型 (handleViewVehicle)", () => {
  bookingDetailPage.handleViewVehicle()
})

simulateClick("点击开启/订阅服务状态变动通知 (handleRequestStatusSubscription)", () => {
  bookingDetailPage.handleRequestStatusSubscription()
})

simulateClick("点击展开/收起验车交接检查清单 (handleToggleChecklist)", () => {
  bookingDetailPage.handleToggleChecklist()
})

simulateClick("点击展开/收起座驾驾享安全指南 (handleToggleReadiness)", () => {
  bookingDetailPage.handleToggleReadiness()
})

simulateClick("报价未确认时不显示出行凭证", () => {
  if (bookingDetailPage.data.booking.status !== "quoted") throw new Error("未加载待确认报价")
  bookingDetailPage.handleViewVoucherCard()
  if (bookingDetailPage.data.showVoucherModal) throw new Error("提前打开了凭证")
})

simulateClick("输入议价/需求调整意见 (handleAdjustmentInput)", () => {
  bookingDetailPage.handleAdjustmentInput(makeEvent({}, { value: "希望包含尊享保险" }))
  if (bookingDetailPage.data.adjustmentNote !== "希望包含尊享保险") throw new Error("议价输入未保存")
})

simulateClick("点击申请重新议价调整 (handleRequestQuoteAdjustment)", () => {
  bookingDetailPage.handleRequestQuoteAdjustment()
  if (customerQuote.adjustmentNote !== "希望包含尊享保险" || bookingDetailPage.data.booking.status !== "adjustment_requested") {
    throw new Error("未向当前报价提交调整意见")
  }
})

simulateClick("顾问发送新版报价后重新加载预约", () => {
  Object.assign(customerQuote, { id: "quote-2", version: 2, status: "sent", totalCents: 580000, adjustmentNote: "" })
  bookingDetailPage.loadDetail()
  if (bookingDetailPage.data.latestQuote.id !== "quote-2" || bookingDetailPage.data.adjustmentNote) throw new Error("未切换到新版报价")
})

simulateClick("点击接受最新报价明细 (handleConfirmQuote)", () => {
  bookingDetailPage.handleConfirmQuote()
  if (customerQuote.status !== "confirmed" || bookingDetailPage.data.booking.status !== "confirmed") throw new Error("未确认新版报价")
})

simulateClick("点击查看尊享出行凭证 (handleViewVoucherCard)", () => {
  bookingDetailPage.handleViewVoucherCard()
  if (!bookingDetailPage.data.showVoucherModal) throw new Error("出行凭证弹窗未打开")
})

simulateClick("点击一键复制尊享出行凭证信息 (handleCopyBookingId: voucher)", () => {
  bookingDetailPage.handleCopyBookingId(makeEvent({ type: "voucher" }))
})

simulateClick("点击关闭尊享出行凭证弹窗 (handleCloseVoucherCard)", () => {
  bookingDetailPage.handleCloseVoucherCard()
  if (bookingDetailPage.data.showVoucherModal) throw new Error("出行凭证弹窗未关闭")
})

simulateClick("点击查看交接单验车照片大图 (handlePreviewHandoverPhoto)", () => {
  bookingDetailPage.handlePreviewHandoverPhoto(makeEvent({ url: "https://example.com/handover.jpg" }))
})

simulateClick("点击核对确认车辆交接记录 (handleConfirmHandover)", () => {
  bookingDetailPage.setData({
    handovers: {
      pickup: { id: "ho-p-01", stage: "pickup", stageText: "取车", status: "submitted" }
    }
  })
  bookingDetailPage.handleConfirmHandover(makeEvent({ stage: "pickup" }))
})

simulateClick("点击一键复制交接留证事实备忘 (handleCopyHandoverSummary)", () => {
  bookingDetailPage.handleCopyHandoverSummary(makeEvent({ stage: "pickup" }))
})

simulateClick("点击导出客户专属验车留证单 (handleExportHandoverReport)", () => {
  bookingDetailPage.handleExportHandoverReport(makeEvent({ stage: "pickup" }))
})

for (let i = 0; i < 4; i += 1) await Promise.resolve()
simulateClick("点击打开已导出的验车留证单 (handleOpenExportedHandover)", () => {
  prepareCsvPreview(bookingDetailPage, true)
  bookingDetailPage.handleOpenExportedHandover()
})
await verifyCsvPreview(bookingDetailPage)

simulateClick("点击转发分享验车留证单 (handleShareExportedHandover)", () => {
  bookingDetailPage.handleShareExportedHandover()
})

await simulateClick("点击清理已导出留证单缓存 (handleDeleteExportedHandover)", async () => {
  const filePath = bookingDetailPage.data.exportedHandoverPath
  if (!filePath || !mockLocalFiles.has(filePath)) throw new Error("未准备真实留证单缓存")
  await bookingDetailPage.handleDeleteExportedHandover()
  if (bookingDetailPage.data.exportedHandoverPath || mockLocalFiles.has(filePath)) throw new Error("留证单缓存未清空")
})

simulateClick("点击进入联系人修改模式 (handleStartEdit)", () => {
  bookingDetailPage.setData({ canEdit: true, loading: false })
  bookingDetailPage.handleStartEdit()
  if (!bookingDetailPage.data.editing) throw new Error("编辑状态未开启")
})

simulateClick("输入修改后的手机号 (handleEditInput)", () => {
  bookingDetailPage.handleEditInput(makeEvent({ field: "phone" }, { value: "13988887777" }))
})

simulateClick("点击保存联系人修改 (handleSaveEdit)", () => {
  bookingDetailPage.handleSaveEdit()
})

simulateClick("点击取消编辑模式 (handleCancelEdit)", () => {
  bookingDetailPage.handleCancelEdit()
  if (bookingDetailPage.data.isEditing) throw new Error("编辑状态未退出")
})

simulateClick("点击同步预约行程至系统日历 (handleAddToCalendar)", () => {
  bookingDetailPage.handleAddToCalendar()
})

simulateClick("点击取消该预约行程 (handleCancel)", () => {
  bookingDetailPage.handleCancel()
})

simulateClick("点击返回预约列表 (handleBackBookings)", () => {
  bookingDetailPage.handleBackBookings()
})

simulateClick("点击网络重试加载单据 (handleRetryLoad)", () => {
  bookingDetailPage.handleRetryLoad()
})

simulateClick("点击用车体验星级评分 (handleRatingTap)", () => {
  bookingDetailPage.setData({ reviewSubmitted: false })
  bookingDetailPage.handleRatingTap(makeEvent({ rating: 5 }))
  if (bookingDetailPage.data.satisfactionRating !== 5) throw new Error("评分未更新")
})

simulateClick("点击用车体验快捷标签 (handleSatisfactionTagTap)", () => {
  bookingDetailPage.handleSatisfactionTagTap(makeEvent({ tag: "管家专业" }))
  if (!bookingDetailPage.data.selectedSatisfactionTags.includes("管家专业")) throw new Error("标签未勾选")
})

simulateClick("输入用车体验评价建议 (handleSatisfactionNoteInput)", () => {
  bookingDetailPage.handleSatisfactionNoteInput(makeEvent({}, { value: "车辆很新，服务贴心" }))
  if (bookingDetailPage.data.satisfactionNote !== "车辆很新，服务贴心") throw new Error("评价输入未更新")
})

simulateClick("点击提交用车体验尊享评价 (handleSubmitSatisfactionReview)", () => {
  bookingDetailPage.handleSubmitSatisfactionReview()
  if (!bookingDetailPage.data.reviewSubmitting && !bookingDetailPage.data.reviewSubmitted) throw new Error("评价提交未触发")
})

logSuite("8. 主包页面: pages/favorites/favorites (我的收藏)")
const favoritesPage = loadPage("pages/favorites/favorites")

simulateClick("点击筛选: 仅看可预约车型 (handleFilterTap: available)", () => {
  favoritesPage.setData({ availableOnly: false })
  favoritesPage.handleFilterTap(makeEvent({ mode: "available" }))
  if (!favoritesPage.data.availableOnly) throw new Error("仅看可用筛选未生效")
})

simulateClick("点击重置查看全部收藏 (handleShowAll)", () => {
  favoritesPage.handleShowAll()
  if (favoritesPage.data.availableOnly) throw new Error("筛选未重置")
})

simulateClick("点击移除收藏项 (handleRemove)", () => {
  favoritesPage.handleRemove(makeEvent({ carId: "car-911" }))
})

simulateClick("点击撤销刚刚的移除收藏操作 (handleUndoRemove)", () => {
  favoritesPage.handleUndoRemove()
})

simulateClick("点击打开心仪车型对比矩阵 (handleOpenCompareModal)", () => {
  favoritesPage.handleOpenCompareModal()
  if (!favoritesPage.data.compareModalVisible) throw new Error("车型对比弹窗未开启")
  if (favoritesPage.data.compareCars.length < 2) throw new Error("对比车辆数不足2辆")
  favoritesPage.handleCloseCompareModal()
  if (favoritesPage.data.compareModalVisible) throw new Error("车型对比弹窗未关闭")
})

simulateClick("点击从对比矩阵中跳转车辆详情 (handleCompareCarDetail)", () => {
  favoritesPage.handleOpenCompareModal()
  favoritesPage.handleCompareCarDetail(makeEvent({ id: "car-911" }))
})

simulateClick("点击复制心仪车型对比清单 (handleCopyComparison)", () => {
  favoritesPage.handleOpenCompareModal()
  favoritesPage.handleCopyComparison()
  favoritesPage.handleCloseCompareModal()
})

simulateClick("点击切换对比矩阵只看差异模式 (handleToggleCompareDiffOnly)", () => {
  favoritesPage.handleOpenCompareModal()
  favoritesPage.handleToggleCompareDiffOnly()
  if (!favoritesPage.data.compareDiffOnly) throw new Error("只看差异模式未激活")
  favoritesPage.handleToggleCompareDiffOnly()
  if (favoritesPage.data.compareDiffOnly) throw new Error("只看差异模式未关闭")
  favoritesPage.handleCloseCompareModal()
})

simulateClick("点击快速替换对比车辆 (handleSwitchCompareCar)", () => {
  favoritesPage.handleOpenCompareModal()
  favoritesPage.handleSwitchCompareCar(makeEvent({}, { carid: "car-panamera" }))
  favoritesPage.handleCloseCompareModal()
})

simulateClick("点击生成双车对比精美海报 (handleOpenComparePosterModal)", () => {
  favoritesPage.handleOpenCompareModal()
  favoritesPage.handleOpenComparePosterModal()
  if (!favoritesPage.data.comparePosterVisible) throw new Error("海报预览弹窗未开启")
})

simulateClick("点击保存双车对比海报至相册 (handleSaveComparePoster)", () => {
  favoritesPage.setData({ comparePosterImagePath: "wxfile://saved_poster_test.png" })
  favoritesPage.handleSaveComparePoster()
})

simulateClick("点击关闭双车对比海报预览 (handleCloseComparePosterModal)", () => {
  favoritesPage.handleCloseComparePosterModal()
  if (favoritesPage.data.comparePosterVisible) throw new Error("海报预览弹窗未关闭")
  favoritesPage.handleCloseCompareModal()
})

simulateClick("点击致电专属管家咨询对比方案 (handleCallConsultant)", () => {
  favoritesPage.handleOpenCompareModal()
  favoritesPage.handleCallConsultant()
  favoritesPage.handleCloseCompareModal()
})

simulateClick("点击「去车库逛逛」入口 (handleBrowseGarage)", () => {
  favoritesPage.handleBrowseGarage()
})

simulateClick("点击触底加载更多收藏 (handleLoadMore)", () => {
  favoritesPage.handleLoadMore()
})

simulateClick("点击重试加载收藏 (handleRetry)", () => {
  favoritesPage.handleRetry()
})

logSuite("9. 主包页面: pages/content-page/content-page (场景指南/攻略与规则)")
const contentPage = loadPage("pages/content-page/content-page", { type: "guide", slug: "weekend-short-trip-prep-2026" })

simulateClick("从场景目录打开指南", () => {
  contentPage.handleContentGuideTap(makeEvent({ id: "weekend-short-trip-prep-2026", scene: "weekend" }))
  assert.equal(pageStack.length, 2)
  assert.equal(pageStack[1].route, "pages/content-page/content-page")
})

simulateClick("点击指南分类 Tab (handleContentTabTap)", () => {
  contentPage.handleContentTabTap(makeEvent({ slug: "weekend-short-trip-prep-2026" }))
})

simulateClick("点击手风琴段落展开/折叠 (handleSectionTap)", () => {
  contentPage.handleSectionTap(makeEvent({ index: 0 }))
})

simulateClick("点击攻略推荐关联车型 (handleGuideVehicleTap)", () => {
  contentPage.handleGuideVehicleTap(makeEvent({ carId: "car-911" }))
})

simulateClick("点击攻略底部立即预订专属座驾 (handleGuideBookingTap)", () => {
  contentPage.handleGuideBookingTap(makeEvent({ carId: "car-911" }))
})

simulateClick("点击在线客服咨询指南 (handleOpenCustomerService)", () => {
  contentPage.handleOpenCustomerService()
})

simulateClick("点击电话咨询路线管家 (handlePhoneCall)", () => {
  contentPage.handlePhoneCall()
})

simulateClick("点击行使隐私数据权利入口 (handlePrivacyRequest)", () => {
  contentPage.handlePrivacyRequest()
})

simulateClick("点击指南加载重试 (handleGuideRetry)", () => {
  contentPage.handleGuideRetry()
})

simulateClick("服务内容加载失败后重新读取已保存配置 (handleContentRetry)", () => {
  contentPage.setData({ guideMode: false, type: "rules", contentLoading: false, contentError: "内容加载失败，请重试" })
  const before = cloudCalls.filter((call) => call.name === "operationConfigGet").length
  contentPage.handleContentRetry()
  const after = cloudCalls.filter((call) => call.name === "operationConfigGet").length
  if (after !== before + 1) throw new Error("服务内容重试未重新请求配置")
  if (contentPage.data.contentLoading || contentPage.data.contentError) throw new Error("配置读取成功后未结束加载状态")
})

logSuite("10. 分包页面: pages/privacy-request/privacy-request (个人信息与隐私权申请)")
const privacyReqPage = loadPage("pages/privacy-request/privacy-request")

simulateClick("点击选择权利类型:「删除信息」(handleTypeTap: deletion)", () => {
  privacyReqPage.handleTypeTap(makeEvent({ value: "deletion" }))
  if (privacyReqPage.data.currentType !== "deletion") throw new Error("权利类型未选中 deletion")
})

simulateClick("输入申请补充说明 (handleDescriptionInput)", () => {
  privacyReqPage.handleDescriptionInput(makeEvent({}, { value: "申请调阅近三个月租车合同与发票流水" }))
  if (privacyReqPage.data.description !== "申请调阅近三个月租车合同与发票流水") throw new Error("申请说明未保存")
})

simulateClick("点击提交隐私申请 (handleSubmit)", () => {
  privacyReqPage.handleSubmit()
})

simulateClick("点击撤销已提交申请 (handleCancelRequest)", () => {
  privacyReqPage.handleCancelRequest(makeEvent({ id: "req-001" }))
})

simulateClick("撤回确认连续点击仍只提交首个申请，重复回调不重发", () => {
  const originalShowModal = wx.showModal
  const confirmations = []
  const before = cloudCalls.filter((call) => call.name === "privacyRequestCancel").length
  try {
    wx.showModal = (options) => confirmations.push(options)
    privacyReqPage.applyRequestList(["req-cancel-a", "req-cancel-b"].map((id) => ({ id, type: "access", status: "pending" })))
    privacyReqPage.handleCancelRequest(makeEvent({ id: "req-cancel-a" }))
    privacyReqPage.handleCancelRequest(makeEvent({ id: "req-cancel-b" }))
    if (confirmations.length !== 1) throw new Error("连点打开了多个撤回窗口")
    confirmations[0].success({ confirm: true })
    confirmations[0].success({ confirm: true })
    const writes = cloudCalls.filter((call) => call.name === "privacyRequestCancel")
    if (writes.length !== before + 1 || writes[writes.length - 1].data.id !== "req-cancel-a") throw new Error("撤回对象错误或重复提交")
  } finally {
    wx.showModal = originalShowModal
  }
})

simulateClick("点击申请记录状态过滤:「已完成」(handleRecordFilterTap: completed)", () => {
  privacyReqPage.handleRecordFilterTap(makeEvent({ filter: "completed" }))
})

simulateClick("点击展示全部申请历史 (handleShowAllRecords)", () => {
  privacyReqPage.handleShowAllRecords()
})

simulateClick("点击加载更多申请记录 (handleLoadMore)", () => {
  privacyReqPage.handleLoadMore()
})

simulateClick("点击重试拉取记录 (handleRetry)", () => {
  privacyReqPage.handleRetry()
})

logSuite("11. 主包页面: pages/mine/mine (个人中心与运维入口)")
const minePage = loadPage("pages/mine/mine")

simulateClick("点击个人中心权限刷新 (handlePermissionRetry)", () => {
  minePage.handlePermissionRetry()
})

simulateClick("点击运营脉搏指标卡 (handleOperationPulseTap)", () => {
  minePage.handleOperationPulseTap()
})

simulateClick("点击版本更新说明 (handleShowReleaseNotes)", () => {
  minePage.handleShowReleaseNotes()
})

simulateClick("点击客服中心 (handleOpenCustomerService)", () => {
  minePage.handleOpenCustomerService()
})

simulateClick("点击咨询热线 (handlePhoneCall)", () => {
  minePage.handlePhoneCall()
})

// 仿真点击全部功能与管理菜单入口
const menuKeys = [
  "favorites", "bookings", "privacyRequest", "privacy", "rules", "faq",
  "vehicleManage", "vehicleCreate", "bookingManage", "bookingWorkbench",
  "bookingCalendar", "operationsOverview", "analyticsManage", "roleManage",
  "configManage", "systemHealth", "auditLogManage", "errorLogManage",
  "privacyRequestManage", "storageCleanup"
]

menuKeys.forEach((key) => {
  simulateClick(`点击功能菜单项: ${key} (handleMenuTap)`, () => {
    minePage.handleMenuTap(makeEvent({ key, title: key }))
  })
})

simulateClick("管理员点击内容维护菜单进入攻略管理页", () => {
  const item = minePage.data.menuItems.find(entry => entry.key === "contentGuideMaintain")
  assert.ok(item, "管理员菜单缺少内容维护入口")
  minePage.handleMenuTap(makeEvent({ key: item.key, title: item.title }))
  assert.equal(pageStack[pageStack.length - 1].route, guideManageRoute)
})

logSuite("12. 分包页面: pages/booking-calendar/booking-calendar (预约档期日历)")
const calendarPage = loadPage("pages/booking-calendar/booking-calendar")
calendarPage.setData({
  vehicles: [{ id: "car-911", name: "保时捷 911 Carrera S" }],
  allBlocks: [{ id: "blk-001", vehicleId: "car-911", kind: "maintenance", startDate: "2026-10-15", endDate: "2026-10-16" }],
  allPriceRules: [{ id: "rule-001", vehicleId: "car-911", label: "国庆上浮", startDate: "2026-10-01", endDate: "2026-10-07", dailyPrice: 3500 }]
})

simulateClick("点击切换上一月 (handlePreviousMonth)", () => {
  calendarPage.handlePreviousMonth()
})

simulateClick("点击切换下一月 (handleNextMonth)", () => {
  calendarPage.handleNextMonth()
})

simulateClick("点击快速回到本月 (handleCurrentMonth)", () => {
  calendarPage.handleCurrentMonth()
})

simulateClick("点击日历网格日期单元格 (handleDateTap)", () => {
  const targetDate = `${calendarPage.data.monthKey}-15`
  calendarPage.handleDateTap(makeEvent({ date: targetDate }))
  if (calendarPage.data.selectedDate !== targetDate) throw new Error("选中日期不匹配")
})

simulateClick("输入停用锁档原因 (handleCalendarFormInput: reason)", () => {
  calendarPage.handleCalendarFormInput(makeEvent({ form: "blockForm", field: "reason" }, { value: "全车深度养护" }))
  if (calendarPage.data.blockForm.reason !== "全车深度养护") throw new Error("锁档原因未保存")
})

simulateClick("选择锁档适用车型 (handleBlockVehicleChange)", () => {
  calendarPage.handleBlockVehicleChange(makeEvent({}, { value: 0 }))
})

simulateClick("选择锁档类型 (handleBlockKindChange)", () => {
  calendarPage.handleBlockKindChange(makeEvent({}, { value: 0 }))
})

simulateClick("点击保存锁档规则 (handleSaveBlock)", () => {
  calendarPage.handleSaveBlock()
})

simulateClick("点击编辑已有锁档规则 (handleEditBlock)", () => {
  calendarPage.handleEditBlock(makeEvent({ id: "blk-001" }))
})

simulateClick("点击释放锁档占用 (handleReleaseBlock)", () => {
  calendarPage.handleReleaseBlock(makeEvent({ id: "blk-001" }))
})

simulateClick("点击重置锁档表单 (handleResetBlockForm)", () => {
  calendarPage.handleResetBlockForm()
})

simulateClick("选择改价适用车型 (handlePriceVehicleChange)", () => {
  calendarPage.handlePriceVehicleChange(makeEvent({}, { value: 0 }))
})

simulateClick("输入浮动价格调整比例 (handleCalendarFormInput: dailyPrice)", () => {
  calendarPage.handleCalendarFormInput(makeEvent({ form: "priceForm", field: "dailyPrice" }, { value: "3200" }))
})

simulateClick("点击保存价格规则 (handleSavePriceRule)", () => {
  calendarPage.handleSavePriceRule()
})

simulateClick("点击编辑已有价格规则 (handleEditPriceRule)", () => {
  calendarPage.handleEditPriceRule(makeEvent({ id: "rule-001" }))
})

simulateClick("点击停用已有价格规则 (handleReleasePriceRule)", () => {
  calendarPage.handleReleasePriceRule(makeEvent({ id: "rule-001" }))
})

simulateClick("点击重置价格规则表单 (handleResetPriceForm)", () => {
  calendarPage.handleResetPriceForm()
})

simulateClick("点击一键同步占用排期 (handleSyncBookingOccupancy)", () => {
  calendarPage.handleSyncBookingOccupancy(makeEvent({ id: "blk-001" }))
})

simulateClick("点击重试日历加载 (handleRetry)", () => {
  calendarPage.handleRetry()
})

// ========================================================================
// 3. 管理员分包页面交互点击仿真 (17 个页面)
// ========================================================================
logSuite("13. 分包页面: pages-admin/booking-workbench/booking-workbench (预约运营工作台)")
const wbPage = loadPage("pages-admin/booking-workbench/booking-workbench")

simulateClick("点击状态概览指标卡:「待确认」(handleSummaryTap: pending)", () => {
  wbPage.handleSummaryTap(makeEvent({ key: "pending" }))
})

simulateClick("点击优先级标签:「紧急加急」(handleFilterTap: urgent)", () => {
  wbPage.handleFilterTap(makeEvent({ filter: "urgent" }))
})

simulateClick("点击工作台列表排序:「创建时间倒序」(handleSortTap: created_desc)", () => {
  wbPage.handleSortTap(makeEvent({ sort: "created_desc" }))
})

simulateClick("点击按客户画像标签筛选 (handleTagFilter: 老客户)", () => {
  wbPage.handleTagFilter(makeEvent({ tag: "老客户" }))
  if (wbPage.data.selectedTag !== "老客户") throw new Error("标签筛选状态未保存")
  wbPage.handleTagFilter(makeEvent({ tag: "老客户" }))
  if (wbPage.data.selectedTag !== "") throw new Error("标签筛选状态未重置")
})

simulateClick("在工作台搜索框输入客户/单号并查询 (handleKeywordInput)", () => {
  wbPage.handleKeywordInput(makeEvent({}, { value: "张先生" }))
  if (wbPage.data.keyword !== "张先生") throw new Error("搜索关键字未保存")
})

simulateClick("点击清空工作台搜索关键词 (handleClearKeyword)", () => {
  wbPage.handleClearKeyword()
  if (wbPage.data.keyword !== "") throw new Error("搜索关键字未清空")
})

simulateClick("点击预约卡片快速呼叫客户 (handleCallPhone)", () => {
  wbPage.handleCallPhone(makeEvent({ phone: "13800000000" }))
})

simulateClick("点击一键复制客户电话 (handleCopyPhone)", () => {
  wbPage.handleCopyPhone(makeEvent({ phone: "13800000000" }))
})

simulateClick("点击调整单据优先级 (handlePriorityTap: high)", () => {
  wbPage.handlePriorityTap(makeEvent({ id: "bk-2026-001", priority: "high" }))
})

simulateClick("点击一键快捷调度确认 (handleQuickCoordination: confirm)", () => {
  wbPage.handleQuickCoordination(makeEvent({ id: "bk-2026-001", action: "confirm" }))
})

simulateClick("点击标记客户已电联对接 (handleMarkContacted)", () => {
  wbPage.handleMarkContacted(makeEvent({ id: "bk-2026-001" }))
})

simulateClick("点击打开工作台备注弹窗 (handleOpenRemark)", () => {
  wbPage.handleOpenRemark(makeEvent({ id: "bk-2026-001" }))
  if (wbPage.data.editingRemarkId !== "bk-2026-001") throw new Error("备注弹窗未打开")
})

simulateClick("在弹窗中输入内部跟进批注 (handleRemarkInput)", () => {
  wbPage.handleRemarkInput(makeEvent({}, { value: "已确认客户需要专人送车至虹桥机场" }))
  if (wbPage.data.remarkDraft !== "已确认客户需要专人送车至虹桥机场") throw new Error("批注未保存")
})

simulateClick("点击保存跟进批注 (handleSaveRemark)", () => {
  wbPage.handleSaveRemark()
})

simulateClick("点击取消备注弹窗 (handleCancelRemark)", () => {
  wbPage.handleCancelRemark()
  if (wbPage.data.editingRemarkId) throw new Error("备注弹窗未关闭")
})

simulateClick("点击跳转全量预约管理台 (handleOpenBookingManage)", () => {
  wbPage.handleOpenBookingManage()
})

simulateClick("点击手动全量刷新工作台数据 (handleManualRefresh)", () => {
  wbPage.handleManualRefresh()
})

simulateClick("点击重置工作台视图 (handleResetView)", () => {
  wbPage.handleResetView()
})

simulateClick("点击重试加载工作台 (handleRetry)", () => {
  wbPage.handleRetry()
})

simulateClick("点击按客户标签快速筛选待办 (handleTagFilter: 需要送车)", () => {
  wbPage.handleTagFilter(makeEvent({ tag: "需要送车" }))
  if (wbPage.data.selectedTag !== "需要送车") throw new Error("标签筛选未生效")
  wbPage.handleTagFilter(makeEvent({ tag: "需要送车" }))
  if (wbPage.data.selectedTag !== "") throw new Error("取消标签筛选未生效")
})

logSuite("14. 分包页面: pages-admin/booking-manage/booking-manage (预约管理列表)")
const bmPage = loadPage("pages-admin/booking-manage/booking-manage")

simulateClick("输入管理台过滤关键词 (handleKeywordInput)", () => {
  bmPage.handleKeywordInput(makeEvent({}, { value: "bk-2026-001" }))
  if (bmPage.data.keyword !== "bk-2026-001") throw new Error("关键词未保存")
})

simulateClick("回车确认关键词搜索 (handleKeywordConfirm)", () => {
  bmPage.handleKeywordConfirm()
})

simulateClick("点击搜索放大镜按钮 (handleSearch)", () => {
  bmPage.handleSearch()
})

simulateClick("点击清空关键词 (handleClearKeyword)", () => {
  bmPage.handleClearKeyword()
  if (bmPage.data.keyword !== "") throw new Error("关键词未清空")
})

simulateClick("点击状态过滤标签:「全部」(handleStatusTap: all)", () => {
  bmPage.handleStatusTap(makeEvent({ status: "all" }))
})

simulateClick("点击优先级过滤标签:「普通」(handlePriorityTap: normal)", () => {
  bmPage.handlePriorityTap(makeEvent({ priority: "normal" }))
})

simulateClick("点击调度过滤标签:「全部」(handleCoordinationTap: all)", () => {
  bmPage.handleCoordinationTap(makeEvent({ coordination: "all" }))
})

simulateClick("点击城市过滤标签:「全部」(handleCityTap: all)", () => {
  bmPage.handleCityTap(makeEvent({ city: "all" }))
})

simulateClick("点击重置全部筛选条件 (handleReset)", () => {
  bmPage.handleReset()
})

simulateClick("点击预约项进入管理详情 (handleViewDetail)", () => {
  bmPage.handleViewDetail(makeEvent({ id: "bk-2026-001" }))
})

simulateClick("快速变更预约单状态:「已确认」(handleUpdateStatus: confirmed)", () => {
  bmPage.handleUpdateStatus(makeEvent({ id: "bk-2026-001", status: "confirmed" }))
})

simulateClick("输入管理台行内备注 (handleRemarkInput)", () => {
  bmPage.handleRemarkInput(makeEvent({}, { value: "已安排值班专员" }))
})

simulateClick("保存管理台行内备注 (handleSaveRemark)", () => {
  bmPage.handleSaveRemark(makeEvent({ id: "bk-2026-001" }))
})

simulateClick("点击直接外呼客户电话 (handleCallPhone)", () => {
  bmPage.handleCallPhone(makeEvent({ phone: "13800000000" }))
})

simulateClick("点击导出预约台账 CSV (handleExport)", () => {
  bmPage.handleExport()
})

for (let i = 0; i < 4; i += 1) await Promise.resolve()
simulateClick("点击打开导出的 CSV 报表 (handleOpenExportedFile)", () => {
  prepareCsvPreview(bmPage)
  bmPage.handleOpenExportedFile()
})
await verifyCsvPreview(bmPage)

simulateClick("点击分享导出的 CSV 文件 (handleShareExportedFile)", () => {
  bmPage.setData({ exportedFilePath: "wxfile://tmp_download.csv" })
  bmPage.handleShareExportedFile()
})

simulateClick("点击清理已导出的本地文件缓存 (handleDeleteExportedFile)", () => {
  bmPage.setData({ exportedFilePath: "wxfile://tmp_download.csv" })
  bmPage.handleDeleteExportedFile()
})

simulateClick("点击上拉触底翻页 (handleLoadMore)", () => {
  bmPage.handleLoadMore()
})

logSuite("15. 分包页面: pages-admin/booking-manage-detail/booking-manage-detail (预约管理单据详情)")
const bmdPage = loadPage("pages-admin/booking-manage-detail/booking-manage-detail", { id: "bk-2026-001" })

simulateClick("流转更新单据状态 (handleUpdateStatus: in_progress)", () => {
  bmdPage.handleUpdateStatus(makeEvent({ status: "in_progress" }))
})

simulateClick("流转更新车辆调度状态 (handleUpdateCoordination: coordinating)", () => {
  bmdPage.handleUpdateCoordination(makeEvent({ field: "coordinationStatus", value: "coordinating" }))
})

simulateClick("点击点选客户画像标签 (handleToggleCustomerTag: 老客户)", () => {
  bmdPage.setData({ coordinationEditable: true })
  bmdPage.handleToggleCustomerTag(makeEvent({ tag: "老客户" }))
})

simulateClick("一键应用智能推荐画像标签 (handleApplyAllRecommendedTags)", () => {
  bmdPage.setData({
    coordinationEditable: true,
    recommendedTags: ["需要送车", "跨城用车"],
    booking: { ...bmdPage.data.booking, tags: ["老客户"], tagBaseline: ["老客户"] }
  })
  bmdPage.handleApplyAllRecommendedTags()
})

simulateClick("重复点击添加建议标签只保存一次，并保留人工标签", () => {
  bmdPage.setData({ booking: { ...bmdPage.data.booking, tags: ["老客户"], tagBaseline: ["老客户"], tagMap: { "老客户": true } } })
  const event = makeEvent({ tag: "长租意向", recommended: true })
  const before = cloudCalls.length
  bmdPage.handleToggleCustomerTag(event)
  bmdPage.handleToggleCustomerTag(event)
  if (cloudCalls.length !== before + 1) throw new Error("重复推荐标签点击没有保持幂等")
  if (!bmdPage.data.booking.tags.includes("长租意向") || !bmdPage.data.booking.tags.includes("老客户")) throw new Error("推荐标签或人工标签被误删")
})

simulateClick("外呼客户联系电话 (handleCallPhone)", () => {
  bmdPage.handleCallPhone()
})

simulateClick("一键复制客户完整联络资料 (handleCopyContact)", () => {
  bmdPage.handleCopyContact(makeEvent({ field: "phone" }))
})

simulateClick("输入管理员内部批注 (handleRemarkInput)", () => {
  bmdPage.handleRemarkInput(makeEvent({}, { value: "客户要求准时送达" }))
  if (bmdPage.data.booking.adminRemarkDraft !== "客户要求准时送达") throw new Error("批注未录入")
})

simulateClick("点击保存管理员内部批注 (handleSaveRemark)", () => {
  bmdPage.handleSaveRemark()
})

simulateClick("输入报价调整金额 (handleQuoteInput: baseRentalAmount)", () => {
  bmdPage.handleQuoteInput(makeEvent({ field: "baseRentalAmount" }, { value: "5800" }))
  if (bmdPage.data.quoteForm.baseRentalAmount !== "5800") throw new Error("报价金额未录入")
})

simulateClick("一键应用推荐长租阶梯折扣 (handleApplyRecommendedDiscount)", () => {
  bmdPage.handleApplyRecommendedDiscount()
})

simulateClick("选择报价截止有效时间 (handleQuoteValidUntilChange)", () => {
  bmdPage.handleQuoteValidUntilChange(makeEvent({}, { value: "2026-10-01 18:00" }))
})

simulateClick("点击保存报价草稿 (handleSaveQuoteDraft)", () => {
  bmdPage.handleSaveQuoteDraft()
})

simulateClick("点击正式下发报价单给客户 (handleSendQuote)", () => {
  bmdPage.handleSendQuote()
})

simulateClick("点击作废当前报价单 (handleExpireQuote)", () => {
  bmdPage.handleExpireQuote(makeEvent({ id: "quote-001" }))
})

simulateClick("切换验车交接流程环节:「取车交验」(handleHandoverStageChange: pickup)", () => {
  bmdPage.handleHandoverStageChange(makeEvent({ stage: "pickup" }))
})

simulateClick("选择车辆交接当前能源类型 (handleHandoverEnergyType)", () => {
  bmdPage.handleHandoverEnergyType(makeEvent({}, { value: 0 }))
})

simulateClick("录入交接表单当前里程数 (handleHandoverInput: mileageKm)", () => {
  bmdPage.handleHandoverInput(makeEvent({ field: "mileageKm" }, { value: "18500" }))
  if (bmdPage.data.handoverForm.mileageKm !== "18500") throw new Error("里程数未保存")
})

simulateClick("点击拍照/上传验车照片 (handleChooseHandoverPhoto)", () => {
  const start = cloudCalls.length
  bmdPage.handleChooseHandoverPhoto(makeEvent({ angle: "front" }))
  const actions = cloudCalls.slice(start).filter((call) => call.name === "adminImageUpload").map((call) => call.data.action)
  if (actions.join(",") !== "begin,chunk,complete") throw new Error("交接照片未完成鉴权分块上传")
  if (!bmdPage.data.handoverForm.photos[0].fileId.startsWith("cloud://")) throw new Error("交接照片未回填")
})

simulateClick("点击全屏预览验车照片 (handlePreviewHandoverPhoto)", () => {
  bmdPage.handlePreviewHandoverPhoto(makeEvent({ url: "wxfile://tmp_photo.jpg" }))
})

simulateClick("点击提交本次验车记录 (handleSubmitHandover)", () => {
  bmdPage.handleSubmitHandover()
})

simulateClick("点击归档交接档案 (handleArchiveHandover)", () => {
  bmdPage.handleArchiveHandover(makeEvent({ id: "ho-001", stage: "pickup" }))
})

simulateClick("点击导出交接验车留证单 (handleExportHandoverReport)", () => {
  bmdPage.handleExportHandoverReport(makeEvent({ id: "ho-001" }))
})

for (let i = 0; i < 4; i += 1) await Promise.resolve()
simulateClick("点击打开导出的验车留证单 (handleOpenExportedHandover)", () => {
  prepareCsvPreview(bmdPage, true)
  bmdPage.handleOpenExportedHandover()
})
await verifyCsvPreview(bmdPage)

simulateClick("点击转发分享导出的验车留证单 (handleShareExportedHandover)", () => {
  bmdPage.handleShareExportedHandover()
})

await simulateClick("点击清理本地验车留证单缓存 (handleDeleteExportedHandover)", async () => {
  const filePath = bmdPage.data.exportedHandoverPath
  if (!filePath || !mockLocalFiles.has(filePath)) throw new Error("未准备真实留证单缓存")
  await bmdPage.handleDeleteExportedHandover()
  if (bmdPage.data.exportedHandoverPath || mockLocalFiles.has(filePath)) throw new Error("留证单缓存未清除")
})

simulateClick("点击为客户打上跟进标签 (handleToggleCustomerTag: 高意向)", () => {
  if (!bmdPage.data.booking) bmdPage.setData({ booking: { tags: [] } })
  else if (!Array.isArray(bmdPage.data.booking.tags)) bmdPage.setData({ "booking.tags": [] })
  bmdPage.handleToggleCustomerTag(makeEvent({ tag: "高意向" }))
  if (!bmdPage.data.booking.tags.includes("高意向")) throw new Error("客户标签添加未生效")
  const saved = cloudCalls[cloudCalls.length - 1]
  if (saved.name !== "bookingUpdateCoordination" || !saved.data.tags.includes("高意向")) throw new Error("客户标签未保存到云端")
  bmdPage.handleToggleCustomerTag(makeEvent({ tag: "高意向" }))
  if (bmdPage.data.booking.tags.includes("高意向")) throw new Error("客户标签取消未生效")
})

simulateClick("点击返回管理列表 (handleBackManage)", () => {
  bmdPage.handleBackManage()
})

simulateClick("点击重试拉取单据详情 (handleRetryLoad)", () => {
  bmdPage.handleRetryLoad()
})

logSuite("16. 分包页面: pages-admin/vehicle-manage/vehicle-manage (车队管理列表)")
const vmPage = loadPage("pages-admin/vehicle-manage/vehicle-manage")

simulateClick("输入车辆搜索关键字 (handleKeywordInput)", () => {
  vmPage.handleKeywordInput(makeEvent({}, { value: "保时捷" }))
  if (vmPage.data.keyword !== "保时捷") throw new Error("车辆关键字未保存")
})

simulateClick("回车确认车辆搜索 (handleKeywordConfirm)", () => {
  vmPage.handleKeywordConfirm()
})

simulateClick("点击清空车辆搜索关键字 (handleClearKeyword)", () => {
  vmPage.handleClearKeyword()
  if (vmPage.data.keyword !== "") throw new Error("车辆关键字未清空")
})

simulateClick("切换车队状态标签:「在用」(handleStatusTap: active)", () => {
  vmPage.handleStatusTap(makeEvent({ status: "active" }))
})

simulateClick("点击重置车队筛选 (handleReset)", () => {
  vmPage.handleReset()
})

simulateClick("点击车辆卡片进入详情管理 (handleViewDetail)", () => {
  vmPage.handleViewDetail(makeEvent({ id: "car-911" }))
})

simulateClick("点击快速调整车辆运营状态 (handleUpdateStatus)", () => {
  vmPage.handleUpdateStatus(makeEvent({ id: "car-911", status: "idle" }))
})

simulateClick("点击编辑车辆信息 (handleEdit)", () => {
  vmPage.handleEdit(makeEvent({ id: "car-911" }))
})

simulateClick("点击临时停用车队座驾 (handleRetire)", () => {
  vmPage.handleRetire(makeEvent({ id: "car-911" }))
})

simulateClick("点击恢复停用车队座驾 (handleRestore)", () => {
  vmPage.handleRestore(makeEvent({ id: "car-911" }))
})

simulateClick("点击删除车辆记录 (handleDelete)", () => {
  vmPage.handleDelete(makeEvent({ id: "car-911" }))
})

simulateClick("点击右上角「新增车辆」入口 (handleGoCreate)", () => {
  vmPage.handleGoCreate()
})

simulateClick("点击切换维保预警过滤 (handleToggleMaintenanceFilter)", () => {
  vmPage.handleToggleMaintenanceFilter()
  if (!vmPage.data.filterMaintenanceOnly) throw new Error("维保过滤开启失败")
  vmPage.handleToggleMaintenanceFilter()
  if (vmPage.data.filterMaintenanceOnly) throw new Error("维保过滤关闭失败")
})

simulateClick("点击车辆快捷排期维保 (handleScheduleMaintenance)", () => {
  vmPage.handleScheduleMaintenance(makeEvent({ id: "car-911" }))
})

simulateClick("点击车队列表触底翻页 (handleLoadMore)", () => {
  vmPage.handleLoadMore()
})

logSuite("17. 分包页面: pages-admin/vehicle-create/vehicle-create (录入新座驾)")
const vcPage = loadPage("pages-admin/vehicle-create/vehicle-create")
vcPage.setData({ isSubmitting: false, pageAuthorized: true })
simulateClick("新增连租档位并填写自定义天数和折扣", () => {
  vcPage.handleAddDiscountTier()
  vcPage.handleDiscountTierInput(makeEvent({ index: 0, field: "minDays" }, { value: "5" }))
  vcPage.handleDiscountTierInput(makeEvent({ index: 0, field: "discount" }, { value: "9.2" }))
  const tier = vcPage.buildSubmitPayload().rentalDiscountTiers[0]
  if (!tier || tier.minDays !== 5 || tier.discountRate !== 0.92) throw new Error("连租配置未进入提交载荷")
})
simulateClick("删除新车连租档位，恢复不自动优惠", () => {
  vcPage.handleRemoveDiscountTier(makeEvent({ index: 0 }))
  if (vcPage.buildSubmitPayload().rentalDiscountTiers.length) throw new Error("连租配置未清空")
})

simulateClick("输入车辆品牌与型号 (handleTextInput: brandModel)", () => {
  vcPage.handleTextInput(makeEvent({ field: "brandModel" }, { value: "法拉利 SF90 Stradale" }))
  if (vcPage.data.form.brandModel !== "法拉利 SF90 Stradale") throw new Error("品牌型号录入失败")
})

simulateClick("输入车牌号码 (handlePlateInput)", () => {
  vcPage.handlePlateInput(makeEvent({}, { value: "沪A99999" }))
  if (vcPage.data.form.plateNumber !== "沪A99999") throw new Error("车牌录入失败")
})

simulateClick("选择车辆类型: 跑车 (handleVehicleTypeChange: sports)", () => {
  vcPage.handleVehicleTypeChange(makeEvent({}, { value: 3 }))
})

simulateClick("选择变速箱形式: 自动挡 (handleTransmissionChange: automatic)", () => {
  vcPage.handleTransmissionChange(makeEvent({}, { value: 1 }))
})

simulateClick("选择动力形式: 混动 (handleFuelTypeChange: hybrid)", () => {
  vcPage.handleFuelTypeChange(makeEvent({}, { value: 2 }))
})

simulateClick("选择初始运营状态: 闲置可用 (handleStatusChange: idle)", () => {
  vcPage.handleStatusChange(makeEvent({}, { value: 0 }))
})

simulateClick("选择上牌登记日期 (handleDateChange: registrationDate)", () => {
  vcPage.handleDateChange(makeEvent({ field: "registrationDate" }, { value: "2026-06-01" }))
})

simulateClick("点击确认提交录入车辆 (handleSubmit)", () => {
  vcPage.handleSubmit()
})

simulateClick("新建车辆维护和清空未来到期日及人工用车提示", () => {
  vcPage.setData({ isSubmitting: false })
  vcPage.handleDueDateChange(makeEvent({ field: "archiveDate" }, { value: "2030-01-01" }))
  if (vcPage.data.form.archiveDate !== "2030-01-01") throw new Error("保养到期日未保存")
  vcPage.handleClearOptionalField(makeEvent({ field: "archiveDate" }))
  vcPage.handleTextInput(makeEvent({ field: "publicDrivingTips" }, { value: "请检查车窗" }))
  if (vcPage.data.form.archiveDate !== "" || vcPage.data.form.publicDrivingTips !== "请检查车窗") throw new Error("字段编辑清空未生效")
})

logSuite("18. 分包页面: pages-admin/vehicle-edit/vehicle-edit (编辑车辆资料)")
const vePage = loadPage("pages-admin/vehicle-edit/vehicle-edit", { id: "car-911" })
vePage.setData({ isSubmitting: false, loading: false, pageAuthorized: true })
simulateClick("编辑车辆新增连租折扣并修改门槛", () => {
  vePage.setData({ discountRows: [] })
  vePage.handleAddDiscountTier()
  vePage.handleDiscountTierInput(makeEvent({ index: 0, field: "minDays" }, { value: "6" }))
  vePage.handleDiscountTierInput(makeEvent({ index: 0, field: "discount" }, { value: "8.8" }))
  const tier = vePage.buildSubmitPayload().rentalDiscountTiers[0]
  if (!tier || tier.minDays !== 6 || tier.discountRate !== 0.88) throw new Error("连租修改未生效")
})
simulateClick("编辑车辆清空全部折扣", () => {
  vePage.handleRemoveDiscountTier(makeEvent({ index: 0 }))
  if (vePage.buildSubmitPayload().rentalDiscountTiers.length) throw new Error("未关闭连租折扣")
})

simulateClick("修改车辆品牌型号 (handleTextInput: brandModel)", () => {
  vePage.handleTextInput(makeEvent({ field: "brandModel" }, { value: "保时捷 911 Carrera S (2026款)" }))
  if (vePage.data.form.brandModel !== "保时捷 911 Carrera S (2026款)") throw new Error("品牌型号未更新")
})

simulateClick("修改车辆车牌 (handlePlateInput)", () => {
  vePage.handlePlateInput(makeEvent({}, { value: "沪A91188" }))
})

simulateClick("修改车型分类 (handleVehicleTypeChange)", () => {
  vePage.handleVehicleTypeChange(makeEvent({}, { value: 3 }))
})

simulateClick("修改变速箱类型 (handleTransmissionChange)", () => {
  vePage.handleTransmissionChange(makeEvent({}, { value: 1 }))
})

simulateClick("修改能源类型 (handleFuelTypeChange)", () => {
  vePage.handleFuelTypeChange(makeEvent({}, { value: 0 }))
})

simulateClick("修改运营状态 (handleStatusChange)", () => {
  vePage.handleStatusChange(makeEvent({}, { value: 0 }))
})

simulateClick("修改上牌日期 (handleDateChange)", () => {
  vePage.handleDateChange(makeEvent({}, { value: "2025-05-20" }))
})

simulateClick("修改保养归档日期 (handleArchiveDateChange)", () => {
  vePage.handleArchiveDateChange(makeEvent({}, { value: "2026-09-01" }))
})

simulateClick("修改年检复核日期 (handleArchiveReviewChange)", () => {
  vePage.handleArchiveReviewChange(makeEvent({}, { value: "2027-05-01" }))
})

simulateClick("点击跳转相册图集维护 (handleManageImages)", () => {
  vePage.handleManageImages()
})

simulateClick("点击保存车辆修改 (handleSubmit)", () => {
  vePage.handleSubmit()
})

simulateClick("编辑车辆录入年检到期日并清除已有可选配置", () => {
  vePage.setData({ isSubmitting: false, loading: false })
  vePage.handleDueDateChange(makeEvent({ field: "archiveReview" }, { value: "2030-02-01" }))
  if (vePage.data.form.archiveReview !== "2030-02-01") throw new Error("年检到期日未回填")
  vePage.handleClearOptionalField(makeEvent({ field: "archiveReview" }))
  vePage.handleClearOptionalField(makeEvent({ field: "performance.drivetrain" }))
  if (vePage.data.form.archiveReview !== "" || vePage.buildSubmitPayload().performance.drivetrain !== "") throw new Error("清空值未透传")
})

simulateClick("点击返回车队列表 (handleBackList)", () => {
  vePage.handleBackList()
})

simulateClick("点击重试加载车辆资料 (handleRetryLoad)", () => {
  vePage.handleRetryLoad()
})

logSuite("19. 分包页面: pages-admin/vehicle-detail-manage/vehicle-detail-manage (车辆详情与相册管理)")
const vdmPage = loadPage("pages-admin/vehicle-detail-manage/vehicle-detail-manage", { id: "car-911" })

simulateClick("修改车辆运营状态 (handleUpdateStatus: maintenance)", () => {
  vdmPage.handleUpdateStatus(makeEvent({ status: "maintenance" }))
})

simulateClick("停用该车辆 (handleRetire)", () => {
  vdmPage.handleRetire()
})

simulateClick("恢复该车辆 (handleRestore)", () => {
  vdmPage.handleRestore()
})

simulateClick("点击跳转编辑车辆 (handleEdit)", () => {
  vdmPage.handleEdit()
})

simulateClick("点击批量上传车辆新照片 (handleUploadImages)", () => {
  const start = cloudCalls.length
  vdmPage.handleUploadImages()
  const calls = cloudCalls.slice(start)
  if (calls.filter((call) => call.name === "adminImageUpload").map((call) => call.data.action).join(",") !== "begin,chunk,complete") throw new Error("车辆照片未完成鉴权分块上传")
  if (!calls.some((call) => call.name === "vehicleImageUpdate")) throw new Error("车辆图片上传后未关联车辆")
})

simulateClick("点击取消正在进行的文件上传 (handleCancelUpload)", () => {
  vdmPage.handleCancelUpload()
})

simulateClick("点击重试上传失败的图片 (handleRetryFailedUploads)", () => {
  vdmPage.handleRetryFailedUploads()
})

simulateClick("点击设为车辆主封面图 (handleSetCover)", () => {
  vdmPage.handleSetCover(makeEvent({ url: "https://example.com/911-1.jpg" }))
})

simulateClick("点击删除图库中冗余照片 (handleRemoveImage)", () => {
  vdmPage.handleRemoveImage(makeEvent({ url: "https://example.com/911-2.jpg" }))
})

simulateClick("点击大图预览车辆照片 (handlePreviewImage)", () => {
  vdmPage.handlePreviewImage(makeEvent({ url: "https://example.com/911-1.jpg" }))
})

simulateClick("点击返回车队列表 (handleBackList)", () => {
  vdmPage.handleBackList()
})

logSuite("20. 分包页面: pages-admin/operations-overview/operations-overview (运营概览大盘)")
const ooPage = loadPage("pages-admin/operations-overview/operations-overview")

simulateClick("点击刷新大盘数据 (handleRefresh)", () => {
  ooPage.handleRefresh()
})

simulateClick("点击快速跳转车队管理模块 (handleRouteTap: vehicleManage)", () => {
  ooPage.handleRouteTap(makeEvent({ url: "/pages-admin/vehicle-manage/vehicle-manage" }))
})

simulateClick("点击快速跳转预约工作台模块 (handleRouteTap: bookingWorkbench)", () => {
  ooPage.handleRouteTap(makeEvent({ url: "/pages-admin/booking-workbench/booking-workbench" }))
})

simulateClick("点击智能预警告警卡片跳转预约管理 (handleRouteTap: alertBookingManage)", () => {
  ooPage.handleRouteTap(makeEvent({ url: "/pages-admin/booking-manage/booking-manage" }))
})

simulateClick("点击维保临期告警卡片跳转车辆管理 (handleRouteTap: alertVehicleManage)", () => {
  ooPage.handleRouteTap(makeEvent({ url: "/pages-admin/vehicle-manage/vehicle-manage" }))
})

simulateClick("点击隐私待办告警卡片跳转隐私管理 (handleRouteTap: alertPrivacyManage)", () => {
  ooPage.handleRouteTap(makeEvent({ url: "/pages-admin/privacy-request-manage/privacy-request-manage" }))
})

simulateClick("点击存储清理告警卡片跳转我的页面 (handleRouteTap: alertStorageCleanup)", () => {
  ooPage.handleRouteTap(makeEvent({ url: "/pages/mine/mine" }))
})

simulateClick("点击运营概览空路由容错 (handleRouteTap: empty)", () => {
  ooPage.handleRouteTap(makeEvent({ url: "" }))
})

simulateClick("点击快捷运维通道: 录入新车 (handleRouteTap: quickVehicleCreate)", () => {
  ooPage.handleRouteTap(makeEvent({ url: "/pages-admin/vehicle-create/vehicle-create" }))
})

simulateClick("点击快捷运维通道: 参数配置 (handleRouteTap: quickConfigManage)", () => {
  ooPage.handleRouteTap(makeEvent({ url: "/pages-admin/config-manage/config-manage" }))
})

simulateClick("点击快捷运维通道: 健康巡检 (handleRouteTap: quickSystemHealth)", () => {
  ooPage.handleRouteTap(makeEvent({ url: "/pages-admin/system-health/system-health" }))
})

logSuite("21. 分包页面: pages-admin/analytics-manage/analytics-manage (数据分析与指标统计)")
const amPage = loadPage("pages-admin/analytics-manage/analytics-manage")
amPage.setData({ loading: false, cleanupLoading: false, pageAuthorized: true })

simulateClick("点击切换时间周期:「近 30 天」(handlePeriodTap: 30)", () => {
  amPage.handlePeriodTap(makeEvent({ days: 30 }))
  if (amPage.data.days !== 30) throw new Error("周期未切换为 30")
})

simulateClick("点击切换热度排行:「Top 10」(handleTopNTap: 10)", () => {
  amPage.handleTopNTap(makeEvent({ topn: 10 }))
  if (amPage.data.topN !== 10) throw new Error("TopN 未切换为 10")
})

simulateClick("点击清理超期历史埋点日志 (handleCleanup)", () => {
  amPage.handleCleanup()
})

simulateClick("点击重试拉取统计图表 (handleRetry)", () => {
  amPage.handleRetry()
})

logSuite("22. 分包页面: pages-admin/role-manage/role-manage (管理员权限管理)")
const rmPage = loadPage("pages-admin/role-manage/role-manage")
rmPage.setData({ loading: false, saving: false, pageAuthorized: true })

simulateClick("输入目标用户的微信 OpenID (handleOpenidInput)", () => {
  rmPage.handleOpenidInput(makeEvent({}, { value: "user-openid-target-99" }))
  if (rmPage.data.formOpenid !== "user-openid-target-99") throw new Error("OpenID 未录入")
})

simulateClick("勾选/取消车辆管理权限 (handleTogglePermission: vehicle_manage)", () => {
  rmPage.handleTogglePermission(makeEvent({ value: "vehicle_manage" }))
  if (!rmPage.data.selectedPermissions.includes("vehicle_manage")) throw new Error("车辆管理权限未选中")
})

simulateClick("点击保存并下发权限配置 (handleSubmit)", () => {
  rmPage.handleSubmit()
})

simulateClick("点击已有管理员行编辑角色 (handleEditRole)", () => {
  rmPage.handleEditRole(makeEvent({ openid: "oTestUser1234567890abcdef", permissions: ["vehicle_manage"] }))
})

simulateClick("点击清空/重置表单 (handleResetForm)", () => {
  rmPage.handleResetForm()
  if (rmPage.data.formOpenid !== "") throw new Error("OpenID 未清空")
})

simulateClick("点击加载更多管理员列表 (handleLoadMore)", () => {
  rmPage.handleLoadMore()
})

simulateClick("权限列表刷新失败保留记录，点击重试从首页恢复 (handleRetryRoleList)", () => {
  const originalCallFunction = wx.cloud.callFunction
  const previous = [{ id: "role_previous", openid: "member_previous", permissions: [] }]
  rmPage.setData({ initialLoading: false, loading: false, saving: false, list: previous, page: 2, hasMore: true })
  wx.cloud.callFunction = (options) => options.fail({ errMsg: "网络暂不可用" })
  try {
    rmPage.onPullDownRefresh()
    if (rmPage.data.list !== previous || !rmPage.data.listError) throw new Error("刷新失败未保留列表或缺少错误提示")
  } finally {
    wx.cloud.callFunction = originalCallFunction
  }
  rmPage.handleRetryRoleList()
  const request = cloudCalls[cloudCalls.length - 1]
  if (request.name !== "roleList" || request.data.page !== 0 || rmPage.data.listError) throw new Error("重试未从首页恢复列表")
})

logSuite("23. 分包页面: pages-admin/config-manage/config-manage (系统参数配置)")
const cmPage = loadPage("pages-admin/config-manage/config-manage")

simulateClick("修改已开放的服务时间配置", () => {
  cmPage.handleInput(makeEvent({ field: "serviceHoursText" }, { value: "每日 10:00–18:00" }))
  if (cmPage.data.form.serviceHoursText !== "每日 10:00–18:00") throw new Error("服务时间未编辑")
})

simulateClick("修改首页热搜推荐词配置 (handleInput: hotSearchKeywordsText)", () => {
  cmPage.handleInput(makeEvent({ field: "hotSearchKeywordsText" }, { value: "迈凯伦、兰博基尼、阿斯顿马丁" }))
  if (cmPage.data.form.hotSearchKeywordsText !== "迈凯伦、兰博基尼、阿斯顿马丁") throw new Error("热搜推荐词未编辑")
})

simulateClick("新增服务网点并编辑城市地址坐标和类型", () => {
  const count = cmPage.data.form.serviceHubs.length
  cmPage.handleAddServiceHub()
  const hub = cmPage.data.form.serviceHubs[count]
  if (!hub || !hub.id) throw new Error("网点未创建")
  for (const [field, value] of Object.entries({ city: "上海", name: "测试上海网点", address: "测试地址二号", feeText: "预约确认", latitude: "31.2", longitude: "121.4" })) {
    cmPage.handleServiceHubInput(makeEvent({ id: hub.id, field }, { value }))
  }
  cmPage.handleServiceHubTypeChange(makeEvent({ id: hub.id }, { value: 1 }))
  const updated = cmPage.data.form.serviceHubs[count]
  if (updated.type !== "hub" || updated.latitude !== "31.2" || updated.city !== "上海") throw new Error("网点编辑未生效")
})

simulateClick("移除服务网点并保留其他已配置网点", () => {
  const hubs = cmPage.data.form.serviceHubs
  cmPage.handleRemoveServiceHub(makeEvent({ id: hubs[hubs.length - 1].id }))
  if (cmPage.data.form.serviceHubs.length !== hubs.length - 1) throw new Error("网点未移除")
})

simulateClick("点击提交保存全局参数 (handleSubmit)", () => {
  cmPage.handleSubmit()
})

simulateClick("原生加载提示异常时保存配置仍可完成并继续编辑", () => {
  const originalShowLoading = wx.showLoading
  const originalHideLoading = wx.hideLoading
  const before = cloudCalls.filter((call) => call.name === "operationConfigUpdate").length
  try {
    wx.showLoading = () => { throw new Error("native loading unavailable") }
    wx.hideLoading = () => { throw new Error("native loading unavailable") }
    cmPage.handleInput(makeEvent({ field: "serviceHoursText" }, { value: "每日 09:00–19:00" }))
    cmPage.handleSubmit()
    if (cmPage.data.saving || cmPage.data.isDirty) throw new Error("加载提示异常阻断了保存回执")
    if (cloudCalls.filter((call) => call.name === "operationConfigUpdate").length !== before + 1) throw new Error("未发送配置保存请求")
    cmPage.handleInput(makeEvent({ field: "serviceHoursText" }, { value: "每日 10:00–18:00" }))
    if (!cmPage.data.isDirty || cmPage.data.form.serviceHoursText !== "每日 10:00–18:00") throw new Error("保存后无法继续编辑")
  } finally {
    wx.showLoading = originalShowLoading
    wx.hideLoading = originalHideLoading
  }
})

simulateClick("点击重置还原参数表单 (handleReset)", () => {
  cmPage.handleReset()
})

simulateClick("点击重新拉取云端参数 (handleRetryLoad)", () => {
  cmPage.handleRetryLoad()
})

logSuite("24. 分包页面: pages-admin/system-health/system-health (系统健康度巡检)")
const shPage = loadPage("pages-admin/system-health/system-health")

simulateClick("点击执行一键健康度体检 (handleRefresh)", () => {
  shPage.handleRefresh()
})

simulateClick("点击勾选人工确认项:「数据库索引」(handleManualToggle: indexes)", () => {
  shPage.handleManualToggle(makeEvent({ key: "indexes" }))
  if (shPage.data.manualCompletedCount !== 1) throw new Error("人工确认项 indexes 未勾选生效")
})

simulateClick("点击勾选人工确认项:「安全规则禁直连」(handleManualToggle: security)", () => {
  shPage.handleManualToggle(makeEvent({ key: "security" }))
  if (shPage.data.manualCompletedCount !== 2) throw new Error("人工确认项 security 未勾选生效")
})

logSuite("25. 分包页面: pages-admin/audit-log-manage/audit-log-manage (安全审计日志)")
const almPage = loadPage("pages-admin/audit-log-manage/audit-log-manage")

simulateClick("点击操作行为分类标签:「全部」(handleActionTap: all)", () => {
  almPage.handleActionTap(makeEvent({ action: "all" }))
})

simulateClick("输入审计检索关键词 (handleKeywordInput)", () => {
  almPage.handleKeywordInput(makeEvent({}, { value: "vehicle" }))
  if (almPage.data.keyword !== "vehicle") throw new Error("检索词未保存")
})

simulateClick("点击执行审计搜索 (handleSearch)", () => {
  almPage.handleSearch()
})

simulateClick("点击清空检索关键词 (handleClearKeyword)", () => {
  almPage.handleClearKeyword()
  if (almPage.data.keyword !== "") throw new Error("检索词未清空")
})

simulateClick("点击重置全部审计筛选条件 (handleResetFilters)", () => {
  almPage.handleResetFilters()
})

simulateClick("点击导出安全审计台账 CSV (handleExport)", () => {
  almPage.handleExport()
})

for (let i = 0; i < 4; i += 1) await Promise.resolve()
simulateClick("点击打开导出的审计报表 (handleOpenExportedFile)", () => {
  prepareCsvPreview(almPage)
  almPage.handleOpenExportedFile()
})
await verifyCsvPreview(almPage)

simulateClick("点击转发分享审计报表 (handleShareExportedFile)", () => {
  almPage.setData({ exportedFilePath: "wxfile://tmp_download.csv" })
  almPage.handleShareExportedFile()
})

simulateClick("点击清理已导出审计报表缓存 (handleDeleteExportedFile)", () => {
  almPage.setData({ exportedFilePath: "wxfile://tmp_download.csv" })
  almPage.handleDeleteExportedFile()
})

simulateClick("点击上拉触底加载下一页审计记录 (handleLoadMore)", () => {
  almPage.handleLoadMore()
})

logSuite("26. 分包页面: pages-admin/error-log-manage/error-log-manage (系统异常错误日志)")
const elmPage = loadPage("pages-admin/error-log-manage/error-log-manage")

simulateClick("点击云函数名称分类筛选:「全部」(handleFuncTap: all)", () => {
  elmPage.handleFuncTap(makeEvent({ func: "all" }))
})

simulateClick("输入错误日志检索关键词 (handleKeywordInput)", () => {
  elmPage.handleKeywordInput(makeEvent({}, { value: "timeout" }))
  if (elmPage.data.keyword !== "timeout") throw new Error("错误检索词未保存")
})

simulateClick("点击执行错误日志搜索 (handleSearch)", () => {
  elmPage.handleSearch()
})

simulateClick("点击清空检索关键词 (handleClearKeyword)", () => {
  elmPage.handleClearKeyword()
  if (elmPage.data.keyword !== "") throw new Error("错误检索词未清空")
})

simulateClick("点击重置错误日志筛选条件 (handleResetFilters)", () => {
  elmPage.handleResetFilters()
})

simulateClick("点击导出错误排查台账 CSV (handleExport)", () => {
  elmPage.handleExport()
})

for (let i = 0; i < 4; i += 1) await Promise.resolve()
simulateClick("点击打开导出的错误排查文件 (handleOpenExportedFile)", () => {
  prepareCsvPreview(elmPage)
  elmPage.handleOpenExportedFile()
})
await verifyCsvPreview(elmPage)

simulateClick("点击分享错误排查文件 (handleShareExportedFile)", () => {
  elmPage.setData({ exportedFilePath: "wxfile://tmp_download.csv" })
  elmPage.handleShareExportedFile()
})

simulateClick("点击清理导出的本地错误文件缓存 (handleDeleteExportedFile)", () => {
  elmPage.setData({ exportedFilePath: "wxfile://tmp_download.csv" })
  elmPage.handleDeleteExportedFile()
})

simulateClick("点击上拉触底加载更多错误日志 (handleLoadMore)", () => {
  elmPage.handleLoadMore()
})

logSuite("27. 分包页面: pages-admin/privacy-request-manage/privacy-request-manage (用户隐私申请审批)")
const prmPage = loadPage("pages-admin/privacy-request-manage/privacy-request-manage")
prmPage.setData({
  list: [{ id: "req-001", canHandle: true, status: "pending", type: "delete" }]
})

simulateClick("点击状态过滤标签:「全部」(handleStatusTap: all)", () => {
  prmPage.handleStatusTap(makeEvent({ status: "all" }))
})

simulateClick("点击类型过滤标签:「全部」(handleTypeTap: all)", () => {
  prmPage.handleTypeTap(makeEvent({ type: "all" }))
})

simulateClick("输入申请人检索关键字 (handleKeywordInput)", () => {
  prmPage.handleKeywordInput(makeEvent({}, { value: "req-001" }))
  if (prmPage.data.keyword !== "req-001") throw new Error("申请检索词未保存")
})

simulateClick("点击执行隐私申请检索 (handleSearch)", () => {
  prmPage.handleSearch()
})

simulateClick("点击清空申请检索关键词 (handleClearKeyword)", () => {
  prmPage.handleClearKeyword()
  if (prmPage.data.keyword !== "") throw new Error("申请检索词未清空")
})

simulateClick("点击重置全部隐私审批筛选 (handleResetFilters)", () => {
  prmPage.handleResetFilters()
})

simulateClick("点击审批通过隐私请求 (handleRequestAction: approve)", () => {
  prmPage.handleRequestAction(makeEvent({ id: "req-001" }))
})

simulateClick("隐私处理原因框显示时连点另一申请，仍只提交原申请", () => {
  const originalShowActionSheet = wx.showActionSheet
  const originalShowModal = wx.showModal
  const before = cloudCalls.filter((call) => call.name === "privacyRequestUpdateStatus").length
  const menus = []
  let reason
  try {
    wx.showActionSheet = (options) => menus.push(options)
    wx.showModal = (options) => { reason = options }
    prmPage.setData({ list: ["req-confirm-a", "req-confirm-b"].map((id) => ({ id, canHandle: true, status: "pending", type: "correction" })) })
    prmPage.handleRequestAction(makeEvent({ id: "req-confirm-a" }))
    if (menus.length !== 1) throw new Error("未打开原申请菜单")
    menus[0].success({ tapIndex: 2 })
    if (!reason) throw new Error("未进入处理原因填写")
    prmPage.handleRequestAction(makeEvent({ id: "req-confirm-b" }))
    if (menus.length !== 1) throw new Error("连点打开了第二个处理菜单")
    reason.success({ confirm: true, content: "请补充需要更正的信息" })
    const writes = cloudCalls.filter((call) => call.name === "privacyRequestUpdateStatus")
    if (writes.length !== before + 1 || writes[writes.length - 1].data.id !== "req-confirm-a") throw new Error("原申请确认被吞掉或提交错申请")
  } finally {
    wx.showActionSheet = originalShowActionSheet
    wx.showModal = originalShowModal
  }
})

simulateClick("点击一键复制申请人 OpenID (handleCopyOpenid)", () => {
  prmPage.handleCopyOpenid(makeEvent({ openid: "user-openid-123" }))
})

simulateClick("点击跳转查看个人数据台账 (handleInventoryTap)", () => {
  prmPage.handleInventoryTap(makeEvent({ id: "req-001" }))
})

simulateClick("点击触底加载更多申请记录 (handleLoadMore)", () => {
  prmPage.handleLoadMore()
})

logSuite("28. 分包页面: pages-admin/privacy-data-inventory/privacy-data-inventory (个人数据台账)")
const pdiPage = loadPage("pages-admin/privacy-data-inventory/privacy-data-inventory", { id: "req-001" })

simulateClick("点击刷新个人数据台账 (handleRefresh)", () => {
  pdiPage.handleRefresh()
})

simulateClick("点击复制当前用户专属数据凭证 (handleCopyOpenid)", () => {
  pdiPage.handleCopyOpenid()
})

simulateClick("点击导出个人数据资产清单 (handleExport)", () => {
  pdiPage.handleExport()
})
for (let i = 0; i < 8; i++) await Promise.resolve()
simulateClick("个人数据文件保存后确认导出完成", () => {
  const exportCalls = cloudCalls.filter((call) => call.name === "privacyRequestDataInventory" && call.data.mode === "confirmExport")
  if (!pdiPage.data.exportFilePath || pdiPage.data.exporting || exportCalls.length !== 1) throw new Error("导出保存与确认未完成")
  if (exportCalls[0].data.exportToken !== "a".repeat(40)) throw new Error("导出确认令牌未透传")
})

for (let i = 0; i < 4; i += 1) await Promise.resolve()
simulateClick("点击打开导出的台账报表 (handleOpenExportedFile)", () => {
  prepareCsvPreview(pdiPage)
  pdiPage.handleOpenExportedFile()
})
await verifyCsvPreview(pdiPage)

simulateClick("点击分享导出的台账报表 (handleShareExportedFile)", () => {
  pdiPage.setData({ exportedFilePath: "wxfile://tmp_download.csv" })
  pdiPage.handleShareExportedFile()
})

simulateClick("点击删除台账报表缓存 (handleDeleteExportedFile)", () => {
  pdiPage.setData({ exportedFilePath: "wxfile://tmp_download.csv" })
  pdiPage.handleDeleteExportedFile()
})

simulateClick("点击台账中关联预约单跳转详情 (handleBookingTap)", () => {
  pdiPage.handleBookingTap(makeEvent({ id: "bk-2026-001" }))
})

logSuite(`29. 分包页面: ${guideManageRoute} (内容维护)`)
const guidePage = loadPage(guideManageRoute)
await new Promise(resolve => setImmediate(resolve))
const draftTitle = "周末自驾路线草稿"
simulateClick("从攻略列表新建草稿", () => {
  assert.equal(guidePage.data.pageAuthorized, true)
  assert.equal(guidePage.data.mode, "list")
  assert.ok(cloudCalls.some(call => call.name === "contentGuideManage" && call.data.action === "list"))
  guidePage.handleNew()
  assert.equal(guidePage.data.mode, "edit")
})
simulateClick("填写攻略标题并在本地预览", () => {
  guidePage.handleField(makeEvent({ field: "title" }, { value: draftTitle }))
  assert.equal(guidePage.data.form.title, draftTitle)
  guidePage.handlePreview()
  assert.equal(guidePage.data.mode, "preview")
})
simulateClick("预览返回编辑保留草稿，放弃修改后回到列表", () => {
  guidePage.handleBack()
  assert.equal(guidePage.data.mode, "edit")
  assert.equal(guidePage.data.form.title, draftTitle)
  guidePage.handleBack()
  assert.equal(guidePage.data.mode, "list")
  assert.ok(cloudCalls.filter(call => call.name === "contentGuideManage").every(call => call.data.action === "list"), "本地预览不应写入云端")
})

// ========================================================================
// 4. 汇总报告与通过率断言
// ========================================================================
assert.deepEqual(loadedPages.map(page => page.route).sort(), [...registeredRoutes].sort(), "点击仿真必须覆盖全部注册页面")
loadedPages.forEach((page) => {
  if (typeof page.onUnload === "function") page.onUnload()
})
console.log(`\n${c.bold}${c.magenta}========================================================================${c.reset}`)
console.log(`${c.bold}   自动化全组件与全页面点击测试执行完成   ${c.reset}`)
console.log(`${c.bold}${c.magenta}========================================================================${c.reset}`)
console.log(`  总模拟交互点击项 : ${c.bold}${totalSimulated}${c.reset}`)
console.log(`  成功通过 (PASS)  : ${c.green}${c.bold}${passedCount}${c.reset}`)
console.log(`  异常失败 (FAIL)  : ${failedCount === 0 ? c.green : c.red}${c.bold}${failedCount}${c.reset}`)
console.log(`  通过率           : ${c.bold}${failedCount === 0 ? "100%" : Math.round((passedCount / totalSimulated) * 100) + "%"}${c.reset}`)

if (failedCount > 0) {
  console.error(`\n${c.red}${c.bold}存在未通过项，请排查以上错误日志。${c.reset}`)
  process.exit(1)
} else {
  console.log(`\n${c.green}${c.bold}✓ 爱迦租车小程序所测组件及 ${registeredRoutes.length} 个页面全量交互点击均正常工作！${c.reset}\n`)
}
}

runSimulation().catch((error) => {
  loadedPages.forEach((page) => { if (typeof page.onUnload === "function") page.onUnload() })
  console.error(error)
  process.exitCode = 1
})
