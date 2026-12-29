const { getChinaToday, addDays, validTripRange, calculateRentalDays } = require("../../shared/core/dateUtils")
const { triggerHapticFeedback } = require("../../shared/core/hapticFeedback")
const { isPageCurrent } = require("../../shared/core/pageNativeAction")
const { buildTrialPricing, bookingAction, calendarView } = require("./detailView")

function dateLabel(date, today) {
  const year = date.slice(0, 4) === today.slice(0, 4) ? "" : date.slice(2, 4) + "/"
  return year + date.slice(5).replace("-", "/")
}

// Without an explicit selection the one-day example is a preview, never a booking date.
function tripView(input, car, calendar, verified) {
  const today = getChinaToday()
  const source = input || {}
  const explicit = Boolean(source.explicit && validTripRange(source.startDate, source.endDate, today))
  const expired = !explicit && Boolean(source.expired || source.explicit)
  const startDate = explicit ? source.startDate : today
  const endDate = explicit ? source.endDate : today
  const trialDays = calculateRentalDays(startDate, endDate)
  const days = verified && calendar && calendar.length && calendar[0].date === today ? calendar : null
  const slice = days ? days.filter(day => day.date >= startDate && day.date <= endDate) : []
  const conflict = slice.some(day => day.occupied)
  const covered = slice.length === trialDays
  // A partial window cannot be summed as a full trip. Any known conflict still matters.
  const trialPricing = !verified || !car ? null
    : conflict ? { days: trialDays, rateText: "含不可用日期" }
    : slice.some(day => !day.dailyRate) ? { days: trialDays, rateText: "待顾问确认" }
    : buildTrialPricing(car.priceDay, trialDays, car.rentalDiscountTiers, covered ? slice : null)
  const amount = trialPricing && trialPricing.discountedTotal > 0 ? trialPricing.rateText : ""
  const startLabel = dateLabel(startDate, today)
  const endLabel = dateLabel(endDate, today)
  const summary = startDate === endDate ? startLabel + " 当日取还" : startLabel + " – " + endLabel
  const trip = {
    today, explicit, expired, startDate, endDate, startLabel, endLabel,
    lastReturn: addDays(startDate, 46),
    selectingEnd: explicit && Boolean(source.selectingEnd),
    conflict, covered, summary, amount,
    estimateLabel: covered ? "租金预估" : "基础日租试算",
    hint: !verified ? "正在核对档期与价格"
      : conflict ? "所选日期含占用，可改期或咨询候补"
      : expired ? "原租期无效或已过，请重新选择"
      : !days ? "档期待核验，可下拉刷新或在预约时确认"
      : !covered ? "超出日历范围，所选租期及价格待核验"
      : !amount ? "部分日期价格待定，请咨询顾问"
      : "已按每日价格试算，提交意向不锁车"
  }
  const view = { trip, trialDays, trialPricing, ...calendarView(days, explicit ? trip : null) }
  if (car) {
    const action = bookingAction(car.status, conflict)
    if (car.primaryActionText !== action.primaryActionText) view.car = { ...car, ...action }
  }
  return view
}

function canInteract(page) {
  return !page._nativeActionsUnloaded && isPageCurrent(page)
}

const tripMethods = {
  handleToggleCalendar() {
    if (!canInteract(this) || this.refreshTripIfNeeded() || !this.data.calendarCells.length) return
    this.setData({ calendarExpanded: !this.data.calendarExpanded })
  },

  selectTrip(startDate, endDate, selectingEnd = false) {
    if (!canInteract(this)) return
    this.refreshTripIfNeeded()
    if (!validTripRange(startDate, endDate)) {
      wx.showToast({ title: "请重新选择租期", icon: "none" })
      return
    }
    triggerHapticFeedback("selection")
    const input = { startDate, endDate, selectingEnd, explicit: true }
    this.setData(tripView(input, this.data.car, this._calendar, this.data.detailVerified))
  },

  handleTripDate(event) {
    const field = event.currentTarget.dataset.field
    const value = event.detail.value
    const trip = this.data.trip
    if (field === "startDate") {
      const end = validTripRange(value, trip.endDate) ? trip.endDate : addDays(value, this.data.trialDays - 1)
      this.selectTrip(value, end)
    } else if (field === "endDate") {
      this.selectTrip(trip.startDate, value)
    }
  },

  handleCalendarDate(event) {
    if (!canInteract(this) || this.refreshTripIfNeeded()) return
    const date = event.detail.date
    const trip = this.data.trip
    if (!this.data.detailVerified || !this._calendar || !this._calendar.some(day => day.date === date)) return
    if (trip.selectingEnd && date >= trip.startDate) this.selectTrip(trip.startDate, date)
    else this.selectTrip(date, date, true)
  },

  handleTrialDaysChange(event) {
    const days = Number(event.currentTarget.dataset.days)
    if (![1, 3, 7, 30].includes(days)) return
    const trip = this.data.trip
    const today = getChinaToday()
    const start = trip && trip.startDate >= today ? trip.startDate : today
    this.selectTrip(start, addDays(start, days - 1))
  }
}

module.exports = { tripView, tripMethods }
