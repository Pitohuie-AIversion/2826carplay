function loadPage(route) {
  let definition
  global.Page = value => { definition = value }
  require(`../pages/${route}/${route}`)
  return {
    ...definition,
    data: JSON.parse(JSON.stringify(definition.data)),
    setData(patch) { Object.assign(this.data, patch) },
    loadOperationConfig: jest.fn()
  }
}

function queryOf(url) {
  return Object.fromEntries(new URLSearchParams(url.split("?").pop()))
}

function eventsOf(type) {
  return wx.cloud.callFunction.mock.calls
    .map(([request]) => request)
    .filter(request => request.name === "analyticsTrack" && request.data.eventType === type)
    .map(request => request.data)
}

describe("朋友圈分享落地归因", () => {
  beforeEach(() => {
    jest.resetModules()
    global.getApp = () => ({ globalData: {} })
    global.wx = {
      cloud: { callFunction: jest.fn() },
      navigateTo: jest.fn(), showToast: jest.fn(), setNavigationBarTitle: jest.fn()
    }
  })

  afterEach(() => {
    delete global.Page
    delete global.wx
    delete global.getApp
    delete global.getCurrentPages
  })

  test.each(["moments", "wechat_share"])("车辆详情转发至 %s 后，落地、预约开始与提交沿用同一渠道", channel => {
    const detail = loadPage("car-detail")
    const car = { id: "car_1", name: "预约车辆" }
    const guide = { contentId: "guide_1", scene: "weekend_trip" }
    const sender = { data: { car, attribution: { ...guide, channel: "qr" } } }
    const url = channel === "moments"
      ? detail.onShareTimeline.call(sender).query
      : detail.onShareAppMessage.call(sender).path
    const expected = { ...guide, channel, vehicleId: car.id }
    expect(queryOf(url)).toEqual(expected)
    expect(eventsOf("share")).toEqual([{ eventType: "share", vehicleId: car.id }])

    global.getCurrentPages = () => [detail]
    detail.loadCarDetail = () => detail.setData({ detailVerified: true, car })
    detail.loadFavoriteStatus = jest.fn()
    detail.updateServiceHub = jest.fn()
    detail.onLoad(queryOf(url))
    expect(eventsOf("share_open")).toEqual([{ eventType: "share_open", ...expected }])
    detail.handleBookingTap()
    const bookingUrl = wx.navigateTo.mock.calls[0][0].url
    expect(queryOf(bookingUrl)).toMatchObject(expected)

    const booking = loadPage("booking")
    global.getCurrentPages = () => [detail, booking]
    booking.loadBookingCar = jest.fn()
    booking.onLoad(queryOf(bookingUrl))
    expect(eventsOf("content_booking_start")).toEqual([{ eventType: "content_booking_start", ...expected }])
    Object.assign(booking.data, { carName: car.name, privacyAgreed: true })
    Object.assign(booking.data.form, {
      userName: "联系人", phone: "13800138000", city: "杭州", startDate: "2099-08-01", endDate: "2099-08-02"
    })
    booking.handleSubmit()
    const create = wx.cloud.callFunction.mock.calls.map(([request]) => request).find(request => request.name === "bookingCreate")
    expect(create.data.attribution).toEqual({ ...guide, channel })
    expect(eventsOf("content_booking_submit")).toEqual([])
    create.success({ result: { ok: true, id: "booking_1" } })
    expect(eventsOf("content_booking_submit")).toEqual([{ eventType: "content_booking_submit", ...expected }])
    expect(eventsOf("content_booking_confirmed")).toEqual([])
    booking.onUnload()
    detail.onUnload()
  })

  test.each(["garage", "favorites"])("%s 分享用包内封面，不带个人收藏或搜索词", route => {
    const page = loadPage(route)
    page.data.searchKeyword = "PRIVATE_KEYWORD"
    page.data.list = page.data.visibleList = [{ id: "PRIVATE_VEHICLE", cover: "PRIVATE_COVER" }]
    for (const share of [page.onShareAppMessage(), page.onShareTimeline()]) {
      expect(share.imageUrl).toBe("/assets/icons/jijing-garage-emblem.png")
      expect(require("fs").existsSync(require("path").join(__dirname, "..", share.imageUrl))).toBe(true)
      expect(JSON.stringify(share)).not.toContain("PRIVATE_")
    }
  })

  test.each(["garage", "favorites"])("%s 新分享使用 moments，旧版链接只在首层落地时上报", route => {
    const page = loadPage(route)
    page.fetchList = jest.fn()
    global.getCurrentPages = () => [page]
    expect(queryOf(page.onShareTimeline().query)).toEqual({ channel: "moments" })
    expect(queryOf(page.onShareAppMessage().path)).toEqual({ channel: "wechat_share" })
    page.onLoad({ channel: "timeline_share" })
    expect(eventsOf("share_open")).toEqual([{ eventType: "share_open", vehicleId: "", channel: "moments" }])
    page.onUnload()
  })

  test.each([
    ["garage", "moments", 2],
    ["favorites", "timeline_share", 2],
    ["car-detail", "moments", 2],
    ["car-detail", "", 1],
    ["car-detail", "unknown", 1]
  ])("%s 层级或渠道不符不记分享打开（渠道 %s，栈深 %i）", (route, channel, depth) => {
    const page = loadPage(route)
    global.getCurrentPages = () => depth === 2 ? [{}, page] : [page]
    page.fetchList = page.loadCarDetail = page.loadFavoriteStatus = jest.fn()
    page.onLoad({ channel, contentId: "guide_1", vehicleId: "car_1", scene: "weekend_trip" })
    expect(eventsOf("share_open")).toEqual([])
    page.onUnload()
  })
})
