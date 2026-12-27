const { normalizeRentalDiscountTiers, calculateRentalDiscount } = require("../../shared/domains/rentalPricing")
const { getClientVehicleStatusText, getClientVehicleStatusClass, normalizeClientVehicleStatus } = require("../../shared/domains/vehicleLabels")
const { getCachedPath, isImageLoaded, CARD_IMAGE, DETAIL_IMAGE, imageVariant } = require("../../shared/core/imageCache")
const { getChinaToday, addDays, formatMonthDay } = require("../../shared/core/dateUtils")
const RENTAL_TERM_KEYS = [
  "includedText", "protectionText", "serviceFeeText", "deliveryFeeText",
  "depositText", "cancellationText", "overtimeText", "energyText", "estimateDisclaimer"
]

function normalizeRentalTerms(raw) {
  const input = raw && typeof raw === "object" ? raw : {}
  return RENTAL_TERM_KEYS.reduce((result, key) => {
    result[key] = typeof input[key] === "string" ? input[key].trim() : ""
    return result
  }, {})
}

function buildTrialPricing(baseDailyRate, days, discountTiers, calendar) {
  const rate = Number(baseDailyRate) || 0
  const count = Number(days) || 1
  if (count <= 0 || (!rate && !calendar)) return null
  const estimate = calendar && calendar.slice(0, count)
  const unavailable = estimate && estimate.some(day => day.occupied)
  if (unavailable || (estimate && estimate.some(day => !day.dailyRate))) {
    return { days: count, rateText: unavailable ? "含不可用日期" : "待顾问确认" }
  }
  const originalTotal = estimate ? estimate.reduce((sum, day) => sum + day.dailyRate, 0) : rate * count
  const discountRes = calculateRentalDiscount(originalTotal, count, discountTiers)
  return {
    days: count,
    originalTotal,
    discountedTotal: discountRes.discountedTotal,
    savingsAmount: discountRes.savingsAmount,
    discountLabel: discountRes.discountTier ? discountRes.discountTier.label : "",
    rateText: `￥${discountRes.discountedTotal}`,
    savingsText: discountRes.savingsAmount > 0 ? `省 ￥${discountRes.savingsAmount}` : ""
  }
}

function buildPricingOverview(car, rentalTermsInput) {
  const source = car && typeof car === "object" ? car : {}
  const rentalTerms = normalizeRentalTerms(rentalTermsInput)
  const priceSummary = source.priceSummary && typeof source.priceSummary === "object"
    ? source.priceSummary
    : {}
  const priceDay = Number(source.priceDay)
  const hasBasePrice = priceSummary.hasBasePrice === true || (Number.isInteger(priceDay) && priceDay > 0)
  const baseDailyRate = Number(priceSummary.baseDailyRate) || (hasBasePrice ? priceDay : 0)
  const feeItems = [
    { key: "protection", label: "保障说明", text: rentalTerms.protectionText },
    { key: "service", label: "服务费用", text: rentalTerms.serviceFeeText },
    { key: "delivery", label: "取送车费用", text: rentalTerms.deliveryFeeText }
  ].filter(item => item.text)
  const ruleItems = [
    { key: "deposit", label: "押金与退还", text: rentalTerms.depositText },
    { key: "cancellation", label: "取消与改期", text: rentalTerms.cancellationText },
    { key: "overtime", label: "超时用车", text: rentalTerms.overtimeText },
    { key: "energy", label: "油量或电量", text: rentalTerms.energyText }
  ].filter(item => item.text)

  return {
    hasBasePrice,
    discountTiers: normalizeRentalDiscountTiers(source.rentalDiscountTiers).reverse().map((tier) => ({
      ...tier,
      discountText: `${Number((tier.discountRate * 10).toFixed(1))}折`
    })),
    baseDailyRateText: hasBasePrice
      ? String(priceSummary.baseDailyRateText || `￥${baseDailyRate}`)
      : "待顾问确认",
    billingUnit: String(priceSummary.billingUnit || "24小时"),
    estimateLabel: String(priceSummary.estimateLabel || "基础日租参考"),
    includedText: rentalTerms.includedText,
    feeItems,
    ruleItems,
    deliveryTerms: [...feeItems, ...ruleItems].filter(item => ["protection", "delivery", "deposit", "energy"].includes(item.key)),
    disclaimer: rentalTerms.estimateDisclaimer
  }
}

function attachStatusClass(car) {
  const source = car && typeof car === "object" ? car : {}
  return {
    ...source,
    statusText: getClientVehicleStatusText(source.status),
    statusClass: getClientVehicleStatusClass(source.status)
  }
}

function buildTrustArchiveView(input) {
  const source = input && typeof input === "object" ? input : {}
  const status = ["current", "pending", "stale", "missing"].includes(source.status)
    ? source.status
    : "missing"
  return {
    status,
    statusText: String(source.statusText || "资料缺失"),
    statusClass: `trust-status-${status}`,
    lastUpdatedDate: String(source.lastUpdatedDate || ""),
    lastUpdatedText: source.lastUpdatedDate ? `最近资料日期 ${source.lastUpdatedDate}` : "暂无有效更新日期",
    freshnessText: Number.isInteger(source.freshnessDays) ? `${source.freshnessDays} 天前更新` : "新鲜度待补充",
    missingCount: Number(source.missingCount) || 0,
    items: Array.isArray(source.items) ? source.items : []
  }
}

function buildPerformanceHighlights(car) {
  const source = car && typeof car === "object" ? car : {}
  const rawPerf = source.performance && typeof source.performance === "object" ? source.performance : {}

  const fallbackHighlights = ["具体配置以车辆实车为准", "建议到店体验后确认功能"]

  const rawAcceleration = String(rawPerf.acceleration != null ? rawPerf.acceleration : source.acceleration == null ? "" : source.acceleration).trim()
  const rawHorsepower = String(rawPerf.horsepower != null ? rawPerf.horsepower : source.horsepower == null ? "" : source.horsepower).trim()
  const rawDrivetrain = String(rawPerf.drivetrain != null ? rawPerf.drivetrain : source.drivetrain == null ? "" : source.drivetrain).trim()
  const rawTorque = String(rawPerf.torque != null ? rawPerf.torque : source.torque == null ? "" : source.torque).trim()
  const rawHighlights = Array.isArray(rawPerf.highlights) && rawPerf.highlights.length ? rawPerf.highlights.slice() : null
  const rawCabinHighlights = Array.isArray(rawPerf.cabinHighlights)
    ? rawPerf.cabinHighlights.filter(item => typeof item === "string").map(item => item.trim()).filter(Boolean) : []

  return {
    acceleration: rawAcceleration || "—",
    horsepower: rawHorsepower || "—",
    drivetrain: rawDrivetrain || "—",
    torque: rawTorque || "—",
    highlights: rawHighlights || fallbackHighlights.slice(),
    cabinHighlights: rawCabinHighlights
  }
}

function bookingAction(vehicleStatus, conflict = false) {
  const status = conflict ? "reserved" : normalizeClientVehicleStatus(vehicleStatus)
  const labels = {
    idle: ["立即预约", "提交意向后，由顾问确认档期、价格与服务规则"],
    reserved: ["咨询候补", "可先登记候补意向，由顾问协助确认档期"],
    active: ["咨询档期", "可先咨询后续档期，由顾问联系确认时间"],
    maintenance: ["咨询恢复时间", "可先咨询恢复时间或获取相近车型推荐"]
  }
  const [primaryActionText, actionHintText] = labels[status] || ["咨询车辆状态", "车辆状态待确认，请向顾问咨询。"]
  return { primaryActionText, actionHintText }
}

function formatCarViewModel(car) {
  const transmissionMap = {
    manual: "手动挡",
    automatic: "自动挡",
    unknown: "—"
  }

  const fuelTypeMap = {
    gasoline: "燃油",
    electric: "纯电",
    hybrid: "混动",
    unknown: "—"
  }

  const statusNoticeMap = {
    reserved: "该车当前已被预约，可先提交咨询，由客服为您确认候补档期或推荐相近车型。",
    active: "该车当前正在使用中，可先提交咨询，由客服为您确认可预约时间。",
    maintenance: "该车当前维护中，可先提交咨询，由客服为您确认恢复时间或推荐相近车型。"
  }

  const statusCar = attachStatusClass(car)
  const status = normalizeClientVehicleStatus(car.status)
  const images = Array.isArray(car.images) && car.images.length ? car.images : car.cover ? [car.cover] : []
  const imageItems = images.map((src, index) => {
    const original = getCachedPath(src)
    const requestSrc = original === src ? imageVariant(src, DETAIL_IMAGE) : src
    const displaySrc = getCachedPath(requestSrc)
    const thumbnail = imageVariant(src, CARD_IMAGE)
    const previewSrc = thumbnail !== requestSrc && displaySrc === requestSrc && isImageLoaded(thumbnail)
      ? getCachedPath(thumbnail) : ""
    const isAlreadyLoaded = isImageLoaded(requestSrc) || isImageLoaded(displaySrc)
    return {
      key: `vehicle-image-${index}`,
      src, requestSrc, previewSrc,
      displaySrc: previewSrc && !isAlreadyLoaded ? "" : displaySrc,
      loaded: Boolean(isAlreadyLoaded),
      failed: false
    }
  })

  return {
    ...statusCar,
    images,
    imageItems,
    hasImages: images.length > 0,
    statusNoticeText: statusNoticeMap[status] || "",
    ...bookingAction(status),
    transmissionText: transmissionMap[car.transmission] || car.transmission || "—",
    fuelTypeText: fuelTypeMap[car.fuelType] || car.fuelType || "—",
    seatsText: car.seatsText || (car.seats ? `${car.seats} 座` : "—"),
    brand: car.brand || "未知品牌",
    location: String(car.location || "").trim(),
    performance: buildPerformanceHighlights(car),
    trustArchive: buildTrustArchiveView(car.trustArchive),
    vehicleYear: car.vehicleYear || (car.registerDate ? String(car.registerDate).slice(0, 4) : "—")
  }
}


// Reject incomplete or stale ranges instead of inventing free days or prices.
function parseCalendar(days) {
  if (!Array.isArray(days) || days.length !== 47) return null
  const today = getChinaToday()
  return days.every((day, index) =>
    day && day.date === addDays(today, index) && typeof day.occupied === "boolean" &&
    Number.isSafeInteger(day.dailyRate) && day.dailyRate >= 0
  ) ? days : null
}

function calendarView(days, selected) {
  if (!days) return { calendarCells: [], calendarRange: "" }
  const offset = new Date(days[0].date + "T00:00:00Z").getUTCDay()
  const calendarCells = Array.from({ length: offset }, (_, i) => ({ key: "blank" + i, empty: true }))
  days.forEach(({ date, occupied, dailyRate, special }, index) => {
    const month = Number(date.slice(5, 7))
    const day = Number(date.slice(8))
    const rateText = occupied ? "占用" : dailyRate ? String(dailyRate) : "待定"
    const isSelected = Boolean(selected && date >= selected.startDate && date <= selected.endDate)
    const edge = isSelected && (date === selected.startDate || date === selected.endDate)
    const role = !isSelected ? "" : !edge ? "，已选" :
      selected.startDate === selected.endDate ? "，当日取还" : date === selected.startDate ? "，取车" : "，还车"
    calendarCells.push({
      date, key: date, isToday: index === 0, hasBlocked: occupied, special, rateText, isSelected, edge,
      day: index === 0 || day === 1 ? month + "/" + day : day,
      ariaLabel: date + (occupied ? "，不可用" : dailyRate ? "，日租" + dailyRate + "元" : "，价格待定") + role
    })
  })
  return { calendarCells, calendarRange: formatMonthDay(days[0].date) + " 至 " + formatMonthDay(days[days.length - 1].date) }
}

module.exports = { normalizeRentalTerms, buildTrialPricing, buildPricingOverview, formatCarViewModel, bookingAction, parseCalendar, calendarView }
