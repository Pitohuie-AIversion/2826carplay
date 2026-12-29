const { addDays, validTripRange } = require("../shared/core/dateUtils")
const { tripState } = require("../pages/garage/garageTrip")

function mount() {
  let definition
  global.Page = page => { definition = page }
  global.wx = { navigateTo: jest.fn(), showToast: jest.fn() }
  global.getApp = () => ({ globalData: {} })
  jest.isolateModules(() => require("../pages/garage/garage"))
  const page = {
    ...definition, data: { ...definition.data },
    setData(patch) { Object.assign(this.data, patch) }
  }
  global.getCurrentPages = () => [page]
  page.onLoad({})
  return page
}

const pick = (field, value) => ({ currentTarget: { dataset: { field } }, detail: { value } })
const start = "2026-12-31"

describe("车库的待核验租期", () => {
  let page
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date("2026-12-31T15:59:59Z"))
    page = mount()
  })
  afterEach(() => {
    page.onUnload()
    jest.useRealTimers()
    delete global.wx
    delete global.Page
    delete global.getCurrentPages
    delete global.getApp
  })

  test("跨年显示年份，最多 47 天，越界不覆盖已选租期", () => {
    const last = addDays(start, 46)
    expect(validTripRange(start, last)).toBe(true)
    expect(validTripRange(start, addDays(start, 47))).toBe(false)
    expect(validTripRange(start, "2027-02-29")).toBe(false)
    page.handleTripChange(pick("startDate", start))
    expect(page.data.trip).toMatchObject({ days: 1, endLimit: last })
    page.handleTripChange(pick("endDate", last))
    expect(page.data.trip).toMatchObject({ startText: "12/31", endText: "27/02/15", days: 47 })
    page.handleTripChange(pick("endDate", addDays(start, 47)))
    expect(page.data.trip.endDate).toBe(last)
    expect(wx.showToast).toHaveBeenCalled()
  })

  test("只将日期带往详情，不传给车库列表或分享", () => {
    page.handleTripChange(pick("startDate", start))
    page.handleTripChange(pick("endDate", "2027-01-01"))
    page.handleCarTap({ detail: { carId: "demo-1" } })
    expect(wx.navigateTo.mock.calls[0][0].url).toBe("/pages/car-detail/car-detail?carId=demo-1&startDate=2026-12-31&endDate=2027-01-01")
    expect(page.onShareTimeline().query).toBe("channel=moments")
    expect(page.onShareAppMessage().path).toBe("/pages/garage/garage?channel=wechat_share")
    const { getFilters } = require("../pages/garage/garageList")
    expect(Object.keys(getFilters(page.data)).sort()).toEqual(["availableOnly", "category", "city", "keyword", "sortBy"])
    page.handleResetAllFilters()
    expect(page.data.trip.days).toBe(0)
  })

  test("同一页面跨过北京时间零点，过期选择在跳转前清空，有效的未来预约保留", () => {
    page.handleTripChange(pick("startDate", start))
    jest.advanceTimersByTime(1000)
    page.handleCarTap({ detail: { carId: "demo-2" } })
    expect(wx.navigateTo.mock.calls[0][0].url).toBe("/pages/car-detail/car-detail?carId=demo-2")
    expect(page.data.trip.days).toBe(0)
    page.handleTripChange(pick("startDate", "2027-01-03"))
    jest.advanceTimersByTime(86400000)
    expect(page.refreshTrip()).toMatchObject({ days: 1, startDate: "2027-01-03" })
  })

  test("不采纳离开页面后返回的城市或日期选择", () => {
    page.data.cityChoices = ["全部城市", "杭州"]
    global.getCurrentPages = () => [page, {}]
    page.handleTripChange(pick("endDate", start))
    page.handleCityPick({ detail: { value: 1 } })
    expect(page.data.trip).toEqual(tripState())
    expect(page.data.selectedCity).toBe("")
  })
})
