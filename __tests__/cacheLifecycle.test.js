describe("Public snapshots and cross-page refresh", () => {
  let storage, requests, cache
  beforeEach(() => {
    jest.resetModules()
    jest.useFakeTimers()
    storage = new Map()
    requests = []
    global.wx = {
      getStorageSync: key => storage.get(key),
      setStorageSync: (key, value) => storage.set(key, value),
      removeStorageSync: key => storage.delete(key),
      cloud: { callFunction: request => requests.push(request) }
    }
    cache = require("../shared/services/cloudDataCache")
  })
  afterEach(() => {
    jest.clearAllTimers()
    jest.useRealTimers()
    delete global.wx
    delete global.Page
    delete global.getApp
    delete global.getCurrentPages
  })

  function createPage(modulePath) {
    let page
    global.Page = definition => {
      page = { ...definition, setData(patch) { Object.assign(this.data, patch) } }
    }
    require(modulePath)
    global.getCurrentPages = () => [page]
    return page
  }

  test("an invalidated first garage read retries without hanging or caching the stale response", () => {
    const page = createPage("../pages/garage/garage")
    page.loadCars()
    cache.invalidateBookingData()
    requests[0].success({ result: { ok: true, list: [{ id: "old" }] } })
    expect(cache.getCached(cache.GARAGE_KEY)).toBeUndefined()
    expect(requests).toHaveLength(2)
    expect(requests[1].data).toMatchObject({ page: 0, refreshStats: true })
    requests[1].success({ result: { ok: true, list: [{ id: "current" }] } })
    expect(page.data.initialLoading).toBe(false)
    expect(page.data.cars[0].id).toBe("current")
    page.onUnload()
  })

  test("a stale price or availability result never overwrites an invalidated booking form", () => {
    const page = createPage("../pages/booking/booking")
    page.data.carId = "car1"
    page.data.form = { ...page.data.form, startDate: "2099-01-01", endDate: "2099-01-02" }
    page.loadBookingCar("car1")
    page.checkVehicleAvailability()
    cache.invalidateBookingData()
    requests[0].success({ result: { ok: true, car: { name: "old", priceDay: 100 } } })
    requests[1].success({ result: { ok: true, available: true } })
    expect(page.data.carName).not.toBe("old")
    expect(page.data.availabilityState).not.toBe("clear")
    const details = requests.filter(r => r.name === "vehiclePublicDetail")
    const checks = requests.filter(r => r.name === "vehicleAvailabilityCheck")
    expect(details).toHaveLength(2)
    expect(checks).toHaveLength(2)
    details[1].success({ result: { ok: true, car: { name: "current", priceDay: 200 } } })
    checks[1].success({ result: { ok: true, available: false, conflictCount: 1 } })
    expect(page.data.carName).toBe("current")
    expect(page.data.priceDay).toBe(200)
    expect(page.data.availabilityState).toBe("conflict")
    page.onUnload()
  })

  test("disk-only configuration cannot publish old terms or authorize a call on vehicle detail", () => {
    cache.setCache(cache.CONFIG_KEY, { servicePhone: "old", rentalTerms: { depositText: "押金预览" } }, 3)
    jest.resetModules()
    const page = createPage("../pages/car-detail/car-detail")
    page.loadOperationConfig()
    jest.advanceTimersByTime(1)
    expect(page.data.rentalTerms.depositText).toBe("")
    expect(page.data.pricingOverview.deliveryTerms).toEqual([])
    expect(page.data.servicePhone).not.toBe("old")
    const { requestOperationConfig } = require("../shared/services/operationConfigRequest")
    const contact = jest.fn()
    const cancel = requestOperationConfig({ onSuccess: contact })
    jest.advanceTimersByTime(1)
    expect(contact).not.toHaveBeenCalled()
    cancel()
    requests[0].success({ result: { ok: true, revision: 4, config: { servicePhone: "18800001111", rentalTerms: { depositText: "到店核对" } } } })
    expect(page.data.servicePhone).toBe("18800001111")
    expect(page.data.pricingOverview.deliveryTerms[0].text).toBe("到店核对")
    page.onUnload()
  })

  test("prefix invalidation prevents late operation configuration from repopulating storage", () => {
    const { requestOperationConfig } = require("../shared/services/operationConfigRequest")
    const onSuccess = jest.fn()
    const onInvalidated = jest.fn()
    requestOperationConfig({ onSuccess, onInvalidated })
    cache.invalidateCachePrefix("config:")
    requests[0].success({ result: { ok: true, revision: 1, config: { servicePhone: "old" } } })
    expect(onInvalidated).toHaveBeenCalledTimes(1)
    expect(onSuccess).not.toHaveBeenCalled()
    expect(cache.getCached(cache.CONFIG_KEY)).toBeUndefined()
    expect(storage.size).toBe(0)
  })

  test("app launch drops legacy private data, keeps upload drafts and accepts only recent prefetches", () => {
    let app, readPreview, receive
    global.App = config => { app = config }
    try {
      wx.cloud.init = jest.fn()
      for (const key of ["bookings_last_snapshot", "booking_detail_B1", "handover:draft:v1:prod:B1", "garage_last_snapshot"]) {
        storage.set(key, "existing")
      }
      wx.getStorageInfoSync = () => ({ keys: Array.from(storage.keys()) })
      wx.getBackgroundFetchData = options => { readPreview = options.success }
      wx.onBackgroundFetchData = fn => { receive = fn }
      require("../app")
      app.onLaunch()
      expect(wx.cloud.init).toHaveBeenCalledTimes(1)
      expect(storage.has("bookings_last_snapshot")).toBe(false)
      expect(storage.has("booking_detail_B1")).toBe(false)
      expect(storage.has("handover:draft:v1:prod:B1")).toBe(true)
      expect(storage.has("garage_last_snapshot")).toBe(true)
      app.onPrefetchGarageReady = jest.fn()
      receive({ fetchType: "periodic", fetchedData: [] })
      readPreview({ timeStamp: Date.now() - 60001, fetchedData: [] })
      readPreview({ fetchedData: "not-json" })
      expect(app.onPrefetchGarageReady).not.toHaveBeenCalled()
      const preview = { list: [{ id: "public" }] }
      readPreview({ timeStamp: Date.now(), fetchedData: JSON.stringify(preview) })
      expect(app.onPrefetchGarageReady).toHaveBeenCalledWith(preview)
      expect(app.globalData._prefetchedGarageList).toEqual(preview)
    } finally {
      delete global.App
    }
  })

  test("using the shared controller leaves optional poster code unloaded", () => {
    const poster = jest.fn(() => ({}))
    jest.doMock("../shared/core/canvasPoster", poster)
    try {
      const api = require("../shared/index")
      expect(typeof api.createPageController).toBe("function")
      expect(poster).not.toHaveBeenCalled()
      expect(api.core.canvasPoster).toBeDefined()
      expect(poster).toHaveBeenCalledTimes(1)
    } finally {
      jest.dontMock("../shared/core/canvasPoster")
    }
  })

  test("a cold start restores only public data, preserving expiry and server revision", () => {
    cache.setCache(cache.CONFIG_KEY, { rentalTerms: { depositText: "到店核对" } }, 7)
    cache.setCache("booking:detail:abc", { phone: "private" })
    cache.setCache("page_permissions_v1", { isAdmin: true })
    cache.setCache("calendar:internal", { id: "private" })
    expect(storage.size).toBe(1)
    jest.resetModules()
    const { requestOperationConfig } = require("../shared/services/operationConfigRequest")
    const onPreview = jest.fn()
    const onSuccess = jest.fn()
    requestOperationConfig({ onPreview, onSuccess })
    expect(onPreview).toHaveBeenCalledWith({ rentalTerms: { depositText: "到店核对" } })
    requests[0].success({ result: { ok: true, revision: 6, config: {} } })
    expect(onSuccess).toHaveBeenCalledWith(onPreview.mock.calls[0][0])
    jest.advanceTimersByTime(600001)
    expect(require("../shared/services/cloudDataCache").getCached(cache.CONFIG_KEY, 600000)).toBeUndefined()
    expect(storage.size).toBe(0)
  })

  test("one prefix clears disk-only and pending entries without disturbing unrelated domains", async () => {
    cache.setCache(cache.GARAGE_KEY, { savedAt: Date.now(), cars: [], filters: {} })
    cache.setCache(cache.CONFIG_KEY, { cityOptions: ["杭州"] })
    jest.resetModules()
    cache = require("../shared/services/cloudDataCache")
    const old = cache.fetchWithCache("vehicle:detail:c1", () => "old")
    cache.setCache("calendar:c1", "unrelated")
    cache.invalidateCachePrefix("vehicle:")
    await old
    expect(cache.getCached(cache.GARAGE_KEY)).toBeUndefined()
    expect(cache.getCached("vehicle:detail:c1")).toBeUndefined()
    expect(cache.getCached("calendar:c1")).toBe("unrelated")
    expect(cache.getCached(cache.CONFIG_KEY)).toEqual({ cityOptions: ["杭州"] })
    expect(storage.size).toBe(1)
  })

  test("a storage quota failure cannot resurrect the previous public config", () => {
    cache.setCache(cache.CONFIG_KEY, { version: 1 })
    wx.setStorageSync = () => { throw new Error("quota") }
    wx.removeStorageSync = () => { throw new Error("unavailable") }
    cache.setCache(cache.CONFIG_KEY, { version: 2 })
    expect(cache.getCached(cache.CONFIG_KEY).version).toBe(2)
    cache.invalidateCachePrefix("config:")
    expect(cache.getCached(cache.CONFIG_KEY)).toBeUndefined()
  })

  test("the bounded cache evicts the least recently read detail first", () => {
    for (let i = 0; i < 80; i++) cache.setCache("vehicle:" + i, i)
    expect(cache.getCached("vehicle:0")).toBe(0)
    cache.setCache("vehicle:80", 80)
    expect(cache.getCached("vehicle:1")).toBeUndefined()
    expect(cache.getCached("vehicle:0")).toBe(0)
  })

  test("a prefetch cannot override a live request, and a booking mutation bypasses freshness", () => {
    const app = { globalData: { _prefetchedGarageList: [{ id: "pre" }] } }
    global.getApp = () => app
    let page
    global.Page = def => { page = { ...def, setData(patch) { Object.assign(this.data, patch) } } }
    require("../pages/garage/garage")
    page.onLoad()
    expect(page.data.cars[0].id).toBe("pre")
    page.onShow()
    const reads = () => requests.filter(r => r.name === "garageVehicleList")
    reads()[0].success({ result: { ok: true, list: [{ id: "live" }] } })
    app.onPrefetchGarageReady([{ id: "late" }])
    expect(page.data.cars[0].id).toBe("live")
    cache.invalidateBookingData()
    expect(storage.has("garage_last_snapshot")).toBe(false)
    page.onShow()
    expect(reads()).toHaveLength(2)
    expect(reads()[1].data.refreshStats).toBe(true)
    page.onUnload()
    reads()[1].success({ result: { ok: true, list: [{ id: "obsolete" }] } })
    expect(page.data.cars[0].id).toBe("live")
    expect(app.onPrefetchGarageReady).toBeNull()
  })

  test("synchronous completion cannot detach a replacement read or leak its timer", () => {
    const controller = require("../shared/pageController").createPageController({ data: {}, setData() {} })
    const late = jest.fn()
    wx.cloud.callFunction = request => {
      requests.push(request)
      if (requests.length === 1) request.success({ result: { ok: true } })
    }
    const cancelOld = controller.read("x", {
      name: "first", onSuccess: () => controller.read("x", { name: "second", onSuccess: late })
    })
    cancelOld()
    expect(controller.isReading("x")).toBe(true)
    controller.dispose()
    requests[1].success({ result: { ok: true } })
    expect(late).not.toHaveBeenCalled()
    expect(jest.getTimerCount()).toBe(0)
  })
})
