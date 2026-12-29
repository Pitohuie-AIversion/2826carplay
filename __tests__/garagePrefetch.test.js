describe("车库预拉取在微信后台与页面之间的时序", () => {
  let app, event, read, page
  const deliver = (callback, id, timeStamp) => callback({
    fetchType: "pre", timeStamp, fetchedData: JSON.stringify({ list: [{ id }] })
  })
  beforeEach(() => {
    jest.resetModules()
    jest.useFakeTimers().setSystemTime(new Date("2026-12-31T04:00:00Z"))
    global.App = definition => { app = definition }
    global.getApp = () => app
    global.Page = definition => {
      page = { ...definition, setData(patch) { Object.assign(this.data, patch) } }
    }
    global.wx = {
      getStorageSync: () => undefined, setStorageSync() {},
      cloud: { init() {}, callFunction: jest.fn() },
      onBackgroundFetchData(fn) { event = fn },
      getBackgroundFetchData(options) { read = options.success }
    }
    require("../app")
    app.onLaunch()
    require("../pages/garage/garage")
  })
  afterEach(() => {
    if (page && page.controller) page.onUnload()
    jest.clearAllTimers()
    jest.useRealTimers()
    delete global.App
    delete global.Page
    delete global.getApp
    delete global.wx
  })

  test.each(["before", "after"])("北京时间零点前的预取不能在次日展示（%s onLoad）", order => {
    jest.setSystemTime(new Date("2026-12-31T16:00:00Z"))
    const yesterday = Date.now() - 5000
    if (order === "before") deliver(read, "yesterday", yesterday)
    page.onLoad()
    if (order === "after") deliver(event, "yesterday", yesterday)
    expect(page.data.cars).toEqual([])
    expect(page.data.initialLoading).toBe(true)
    const fresh = Date.now()
    jest.advanceTimersByTime(3000)
    deliver(event, "today", fresh)
    expect(page.data.cars.map(car => car.id)).toEqual(["today"])
    expect(page._carsSnapshotSavedAt).toBe(fresh)
  })

  test("较迟返回的旧预览不能覆盖更新的事件，首次展示仍会请求实时列表", () => {
    const now = Date.now()
    deliver(event, "fresh", now - 2000)
    deliver(read, "older", now - 3000)
    deliver(event, "future", now + 1)
    deliver(event, "invalid", "invalid")
    expect(app.globalData._prefetchedGarageAt).toBe(now - 2000)
    page.onLoad()
    expect(page.data.cars.map(car => car.id)).toEqual(["fresh"])
    expect(page.data.showingSnapshot).toBe(true)
    page.onShow()
    expect(wx.cloud.callFunction).toHaveBeenCalledWith(expect.objectContaining({ name: "garageVehicleList" }))
  })

  test("从分享详情晚些返回车库时，按原拉取时间判断失效，后续新事件仍可显示", () => {
    deliver(read, "expired", Date.now() - 58000)
    jest.advanceTimersByTime(3000)
    page.onLoad()
    expect(page.data.cars).toEqual([])
    deliver(event, "new", Date.now())
    expect(page.data.cars.map(car => car.id)).toEqual(["new"])
  })
})
