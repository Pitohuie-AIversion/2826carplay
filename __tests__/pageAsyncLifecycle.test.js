const fs = require("fs")
const path = require("path")

const PROJECT_ROOT = path.resolve(__dirname, "..")

function read(relativePath) {
  return fs.readFileSync(path.join(PROJECT_ROOT, relativePath), "utf8")
}

const appConfig = JSON.parse(read("app.json"))
const allPageRoutes = [
  ...appConfig.pages,
  ...(appConfig.subPackages || []).flatMap(sub => sub.pages.map(p => `${sub.root}/${p}`))
]

// 递归扫描页面内的模块，包括 handoverEditor 间接引入的 handoverPhotos。
function pageResources(route) {
  const root = path.posix.dirname(route) + "/"
  const sources = new Map()
  function visit(file) {
    if (!file.startsWith(root) || sources.has(file)) return
    const source = read(file)
    sources.set(file, source)
    for (const [, name] of source.matchAll(/require\s*\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g)) {
      const child = path.posix.join(path.posix.dirname(file), name)
      if (!path.posix.extname(child) || child.endsWith(".js")) {
        visit(child.endsWith(".js") ? child : child + ".js")
      }
    }
  }
  visit(route + ".js")
  const source = [...sources.values()].join("\n")
  const timers = new Map()
  for (const [, field, kind] of source.matchAll(/\b(?:this|page)\.(\w+)\s*=\s*set(Timeout|Interval)\s*\(/g)) {
    timers.set(field, kind)
  }
  return { timers, usesController: /\b(?:getPageController|createPageController|definePage)\s*\(/.test(source) }
}

describe("页面异步生命周期覆盖", () => {
  test("扫描覆盖拆分到海报和交接照片模块的两种页面句柄", () => {
    expect(pageResources("pages/car-detail/car-detail").timers.has("_posterTimer")).toBe(true)
    expect(pageResources("pages-admin/booking-manage-detail/booking-manage-detail").timers.has("_handoverPhotoTimer")).toBe(true)
  })

  test.each(allPageRoutes)("%s 卸载时取消页面定时器及控制器中的在途读取", route => {
    const { timers, usesController } = pageResources(route)
    jest.useFakeTimers()
    let page
    global.Page = definition => { page = definition }
    global.wx = { cloud: { callFunction: jest.fn() }, hideLoading: jest.fn(), stopPullDownRefresh: jest.fn() }
    global.getCurrentPages = () => [page]
    try {
      require(`../${route}.js`)
      expect(page.onUnload).toEqual(expect.any(Function))
      const fired = jest.fn()
      timers.forEach((kind, field) => {
        page[field] = kind === "Interval" ? setInterval(fired, 100, field) : setTimeout(fired, 100, field)
      })
      if (usesController) {
        const { getPageController } = require("../shared/pageController")
        getPageController(page).read("pending", { name: "mockRead", onSuccess: fired, onFailure: fired })
        expect(wx.cloud.callFunction).toHaveBeenCalledTimes(1)
      }
      page.onUnload()
      expect(jest.getTimerCount()).toBe(0)
      if (usesController) wx.cloud.callFunction.mock.calls[0][0].success({ result: { ok: true } })
      expect(fired).not.toHaveBeenCalled()
    } finally {
      jest.useRealTimers()
      delete global.Page
      delete global.wx
      delete global.getCurrentPages
    }
  })

  test.each([
    "pages-admin/booking-manage/booking-manage.js",
    "pages-admin/vehicle-manage/vehicle-manage.js",
    "pages-admin/audit-log-manage/audit-log-manage.js",
    "pages-admin/error-log-manage/error-log-manage.js",
    "pages-admin/privacy-request-manage/privacy-request-manage.js"
  ])("%s 清空搜索直接显式传空关键词，不依赖渲染回调", (relativePath) => {
    const source = read(relativePath)
    const handler = source.match(/handleClearKeyword\(\)\s*\{([\s\S]*?)\n  \},/)
    expect(handler).not.toBeNull()
    expect(handler[1]).toMatch(/this\.setData\(\{\s*keyword:\s*""\s*\}\)\s*this\.fetchList\(\{\s*keyword:\s*""\s*\}\)/)
    expect(handler[1]).not.toMatch(/=>|listRequestId/)
  })

  test("详情页一次性事件通道在离页时解绑并拒绝迟到数据", () => {
    const cases = [
      [
        "pages/booking-detail/booking-detail.js",
        "acceptBookingDetail",
        "_bookingDetailUnloaded"
      ],
      [
        "pages-admin/booking-manage-detail/booking-manage-detail.js",
        "acceptManageBookingDetail",
        "isPageNativeActionActive(this, eventAction)"
      ]
    ]

    cases.forEach(([relativePath, eventName, lifecycleGuard]) => {
      const source = read(relativePath)
      expect(source).toContain(`eventChannel.on("${eventName}"`)
      expect(source).toContain(`.off(\n        "${eventName}"`)
      expect(source).toContain(lifecycleGuard)
    })
  })

  test("恢复刷新与进行中的写操作保持互斥", () => {
    const expectations = [
      ["pages-admin/vehicle-manage/vehicle-manage.js", "this.data.updatingId", "this.data.deletingId"],
      ["pages/bookings/bookings.js", "this._bookingCancelTimer", "this.data.loading"],
      ["pages-admin/booking-workbench/booking-workbench.js", "this.isWorkbenchWriteBusy()", "this.data.refreshing"],
      ["pages/booking-detail/booking-detail.js", "this.data.editing", "this.data.saving"],
      ["pages/mine/mine.js", "this._mineToolActive", "this.data.summaryLoading"]
    ]

    expectations.forEach(([relativePath, firstGuard, secondGuard]) => {
      const source = read(relativePath)
      expect(source).toContain(firstGuard)
      expect(source).toContain(secondGuard)
    })
  })

  test("列表读取与重试入口声明忙碌态保护", () => {
    const expectations = [
      ["pages-admin/vehicle-manage/vehicle-manage.js", "isVehicleMutationBusy()"],
      ["pages-admin/booking-manage/booking-manage.js", "if (this.data.loading)"],
      ["pages-admin/role-manage/role-manage.js", "this.data.saving"],
      ["pages-admin/analytics-manage/analytics-manage.js", "this.data.cleanupLoading"],
      ["pages/favorites/favorites.js", "this.data.removingId"],
      ["pages/privacy-request/privacy-request.js", "this.data.submitting"],
      ["pages-admin/config-manage/config-manage.js", "this.data.isDirty"],
      ["pages/booking-detail/booking-detail.js", "this.data.editing"],
      ["pages-admin/booking-manage-detail/booking-manage-detail.js", "this._bookingDetailMutationActive"]
    ]

    expectations.forEach(([relativePath, guard]) => {
      expect(read(relativePath)).toContain(guard)
    })
  })
})
