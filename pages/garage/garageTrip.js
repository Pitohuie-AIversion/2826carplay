const { addDays, calculateRentalDays, getChinaToday, validTripRange } = require("../../shared/core/dateUtils")
const { isPageCurrent } = require("../../shared/core/pageNativeAction")

// Dates are an optional enquiry, never a claim that the list is available.
// Keep them on this page only, outside storage, analytics and share links.
function tripState(startDate = "", endDate = "", today = getChinaToday()) {
  if (!validTripRange(startDate, endDate, today)) startDate = endDate = ""
  const label = date => {
    if (!date) return "选择日期"
    return date.slice(date.slice(0, 4) === today.slice(0, 4) ? 5 : 2).replace(/-/g, "/")
  }
  return {
    today, startDate, endDate,
    endLimit: startDate ? addDays(startDate, 46) : "2999-12-31",
    startText: label(startDate), endText: label(endDate),
    days: calculateRentalDays(startDate, endDate)
  }
}

function cityPicker(options, selected) {
  const cityChoices = ["全部城市", ...options]
  return { cityChoices, cityIndex: Math.max(0, cityChoices.indexOf(selected)) }
}

const tripMethods = {
  refreshTrip() {
    const { startDate, endDate, today } = this.data.trip
    const now = getChinaToday()
    if (now !== today) this.applyState({ trip: tripState(startDate, endDate, now) })
    return this.data.trip
  },

  handleTripChange(event) {
    if (this._nativeActionsUnloaded || !isPageCurrent(this)) return
    const field = event.currentTarget.dataset.field
    const date = event.detail.value
    const { startDate, endDate, today } = this.refreshTrip()
    if (field !== "startDate" && field !== "endDate") return
    const start = field === "startDate" || !startDate ? date : startDate
    const end = field === "endDate" ? date : (validTripRange(start, endDate, today) ? endDate : start)
    if (!validTripRange(start, end, today)) {
      this.getController().showToast("请重选，租期最长47天")
      return
    }
    this.applyState({ trip: tripState(start, end, today), showHotSearch: false })
  },

  handleClearTrip() {
    this.applyState({ trip: tripState() })
  },

  handleCityPick(event) {
    if (this._nativeActionsUnloaded || !isPageCurrent(this)) return
    const index = Number(event.detail.value)
    const choice = this.data.cityChoices[index]
    if (!Number.isInteger(index) || !choice) return
    const city = index === 0 ? "" : choice
    if (city !== this.data.selectedCity) this.changeFilters({ city })
  },

  handleToggleHotSearch() {
    this.applyState({ showHotSearch: !this.data.showHotSearch })
  }
}

module.exports = { tripState, cityPicker, tripMethods }
