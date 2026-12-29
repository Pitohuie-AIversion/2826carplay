jest.mock("../shared/services/analytics", () => ({ trackEvent: jest.fn() }))

describe("详情页旅行日期与租金", () => {
  let page
  let requests
  let today
  let addDays
  const car = { id: "car-1", name: "试驾车", priceDay: 100, status: "idle", location: "杭州" }
  const calendar = () => Array.from({ length: 47 }, (_, i) => ({
    date: addDays(today, i), dailyRate: 100 + i, special: i > 0, occupied: false
  }))
  const open = (query = {}) => {
    page.onLoad({ vehicleId: car.id, ...query })
    page.onShow()
  }
  const received = (days = calendar(), vehicle = car) => requests.at(-1).success({
    result: { ok: true, car: vehicle, calendar: days }
  })
  const quick = days => page.handleTrialDaysChange({ currentTarget: { dataset: { days } } })
  const pick = (field, value) => page.handleTripDate({ currentTarget: { dataset: { field } }, detail: { value } })
  const tap = date => page.handleCalendarDate({ detail: { date } })
  const booking = () => {
    page.handleBookingTap()
    return Object.fromEntries(new URLSearchParams(wx.navigateTo.mock.calls.at(-1)[0].url.split("?")[1]))
  }

  beforeEach(() => {
    jest.resetModules()
    jest.useFakeTimers().setSystemTime(new Date("2026-12-30T15:59:59Z"))
    requests = []
    today = "2026-12-30"
    addDays = require("../shared/core/dateUtils").addDays
    global.getApp = () => ({ globalData: {} })
    global.getCurrentPages = () => [page]
    global.wx = {
      cloud: { callFunction: req => { if (req.name === "vehiclePublicDetail") requests.push(req) } },
      navigateTo: jest.fn(), setNavigationBarTitle: jest.fn(), showToast: jest.fn()
    }
    global.Page = def => {
      page = { ...def, data: { ...def.data }, setData(patch) { Object.assign(this.data, patch) } }
    }
    require("../pages/car-detail/car-detail")
    page.loadOperationConfig = page.loadFavoriteStatus = jest.fn()
  })

  afterEach(() => {
    page.onUnload()
    expect(jest.getTimerCount()).toBe(0)
    jest.useRealTimers()
    delete global.Page
    delete global.wx
    delete global.getApp
    delete global.getCurrentPages
  })

  test("从车库带入跨年日期，从选择的起租日计差异价与折扣，预约保留地点和内容归因，分享不带行程", () => {
    const query = { startDate: "2026-12-31", endDate: "2027-01-02", channel: "moments", contentId: "guide_1" }
    open({ ...query, city: "上海" })
    received(calendar(), { ...car, rentalDiscountTiers: [{ minDays: 3, discountRate: 0.9 }] })
    expect(page.data.trip).toMatchObject({ explicit: true, covered: true, amount: "￥275", endLabel: "27/01/02" })
    expect(page.data.trialPricing.originalTotal).toEqual(101 + 102 + 103)
    expect(page.data.calendarCells.filter(cell => cell.isSelected).map(cell => cell.date))
      .toEqual(["2026-12-31", "2027-01-01", "2027-01-02"])
    expect(booking()).toMatchObject({ ...query, city: "杭州", vehicleId: car.id, days: "3" })
    expect(page.onShareTimeline().query).not.toMatch(/startDate|endDate|2026-12-31/)
    expect(page.onShareAppMessage().path).not.toMatch(/startDate|endDate|2026-12-31/)
  })

  test.each([
    ["2026-12-29", "2026-12-31"], ["2026-12-31", "2026-12-30"], ["2027-02-29", "2027-03-01"],
    ["2026-12-30", "2027-02-15"], ["2026-12-31", ""], ["2026-12-31&days=20", "2027-01-01"]
  ])("无效或超过 47 天的输入 %s 至 %s 不回传，不默认为用户预订今天", (startDate, endDate) => {
    open({ startDate, endDate })
    received()
    expect(page.data.trip.expired).toBe(true)
    expect(booking()).toEqual({ vehicleId: car.id, city: "杭州" })
  })

  test("价格日历独立选取两个端点，包含占用时不计算金额，可重选单日并恢复正常按钮", () => {
    open()
    const days = calendar()
    days[2].occupied = true
    received(days)
    expect(booking()).toEqual({ vehicleId: car.id, city: "杭州" })
    page.handleToggleCalendar()
    expect(page.data.calendarExpanded).toBe(true)
    tap(days[1].date)
    expect(page.data.trip.selectingEnd).toBe(true)
    tap(days[3].date)
    expect(page.data.trip).toMatchObject({ selectingEnd: false, conflict: true, amount: "" })
    expect(page.data.car.primaryActionText).toBe("咨询候补")
    expect(booking()).toMatchObject({ startDate: days[1].date, endDate: days[3].date })
    tap(days[6].date)
    tap(days[4].date)
    tap(days[4].date)
    expect(page.data.trip).toMatchObject({ selectingEnd: false, conflict: false, amount: "￥104" })
    expect(page.data.car.primaryActionText).toBe("立即预约")
    expect(booking()).toEqual({ vehicleId: car.id, city: "杭州", startDate: days[4].date, endDate: days[4].date })
    tap("2027-03-09")
    expect(page.data.trip.startDate).toBe(days[4].date)
  })

  test("日历仅覆盖部分租期时不对窗口内的天数求和，日期选择器可核对第 47 天上限", () => {
    open()
    received()
    pick("startDate", addDays(today, 45))
    quick(3)
    expect(page.data.trip).toMatchObject({ explicit: true, amount: "￥300", covered: false, estimateLabel: "基础日租试算" })
    const last = addDays(today, 45 + 46)
    pick("endDate", last)
    expect(page.data.trialDays).toBe(47)
    pick("endDate", addDays(last, 1))
    expect(wx.showToast).toHaveBeenCalled()
    expect(booking()).toMatchObject({ startDate: addDays(today, 45), endDate: last, days: "47" })
  })

  test("旧云函数没有日历时仍能指定日期，但显示基础试算与待核验提示", () => {
    open()
    received(null)
    pick("startDate", "2027-01-01")
    pick("endDate", "2027-01-03")
    expect(page.data.trip.hint).toContain("待核验")
    expect(page.data.trialPricing.originalTotal).toBe(300)
    expect(booking()).toMatchObject({ startDate: "2027-01-01", endDate: "2027-01-03", days: "3" })
  })

  test("前台跨北京时间零点后点击快捷租期，等待刷新时没有昨日试算，返回新值后只按今天起租", () => {
    open()
    const days = calendar()
    days[0].dailyRate = 1800
    received(days)
    expect(page.data.trip.amount).toBe("￥1800")
    jest.advanceTimersByTime(1000)
    today = "2026-12-31"
    quick(3)
    expect(requests).toHaveLength(2)
    expect(page.data.trialPricing).toBeNull()
    expect(page.data.calendarCells).toEqual([])
    expect(page.data.detailVerified).toBe(false)
    received()
    expect(page.data.trialPricing.originalTotal).toBe(303)
    expect(booking()).toMatchObject({ startDate: today, endDate: "2027-01-02", days: "3" })
  })

  test("跨日后直接点预约拦下昨日日期，合法的明日选期在切回时继续保留", () => {
    open({ startDate: today, endDate: "2027-01-01" })
    received()
    jest.advanceTimersByTime(1000)
    today = "2026-12-31"
    page.handleBookingTap()
    expect(wx.navigateTo).not.toHaveBeenCalled()
    expect(page.data.trip.explicit).toBe(false)
    received()
    pick("startDate", "2027-01-01")
    quick(3)
    page.onHide()
    jest.advanceTimersByTime(86400000)
    today = "2027-01-01"
    page.onShow()
    expect(page.data.trialPricing).toBeNull()
    expect(page.data.trip).toMatchObject({ startDate: today, endDate: "2027-01-03" })
    received()
    expect(booking()).toMatchObject({ startDate: today, endDate: "2027-01-03" })
  })

  test("位置不再当前时，日期回调不会修改已有选择或启动导航", () => {
    open()
    received()
    global.getCurrentPages = () => [page, {}]
    pick("startDate", today)
    tap(today)
    quick(3)
    page.handleBookingTap()
    expect(wx.navigateTo).not.toHaveBeenCalled()
    expect(page.data.trip.explicit).toBe(false)
  })

  test("公共价格日历仅可在显式启用选择时交互", () => {
    let component
    global.Component = value => { component = value }
    require("../components/date-calendar/date-calendar")
    delete global.Component
    const context = { data: { priceMode: true, selectable: true }, triggerEvent: jest.fn() }
    const tapCell = date => component.methods.selectDate.call(context, { currentTarget: { dataset: { date } } })
    tapCell("")
    tapCell(today)
    expect(context.triggerEvent.mock.calls).toEqual([["select", { date: today }]])
  })
})
