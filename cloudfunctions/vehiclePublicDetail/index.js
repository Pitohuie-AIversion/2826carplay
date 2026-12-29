const cloud = require("wx-server-sdk")
const { normalizeRentalDiscountTiers } = require("./rentalPricing")
const { readCalendar, publicCalendar } = require("./calendar")
const { readDocument } = require("./priceRuleScan")

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const PUBLIC_VEHICLE_FIELDS = {
  _id: true,
  plateNumber: true,
  vehicleType: true,
  brandModel: true,
  registerDate: true,
  status: true,
  location: true,
  transmission: true,
  fuelType: true,
  seats: true,
  priceDay: true,
  rentalDiscountTiers: true,
  publicDescription: true,
  publicDrivingTips: true,
  performance: true,
  publicMaterialsUpdatedDate: true,
  publicInspectionDate: true,
  publicInspectionSummary: true,
  publicExteriorSummary: true,
  publicInsuranceSummary: true,
  publicAssistanceSummary: true,
  publicArchiveReviewStatus: true,
  imageList: true,
  coverImage: true,
  updatedAt: true,
  createdAt: true
}

const VEHICLE_TYPE_LABEL_MAP = {
  sedan: "轿车",
  suv: "SUV",
  mpv: "MPV",
  sports: "跑车",
  truck: "卡车",
  other: "其他"
}

const STATUS_MAP = {
  idle: {
    status: "available",
    statusText: "在库"
  },
  active: {
    status: "rented",
    statusText: "在用"
  },
  maintenance: {
    status: "maintenance",
    statusText: "维护中"
  }
}

const PERFORMANCE_BRANDS = ["PORSCHE", "FERRARI", "LAMBORGHINI", "MCLAREN", "LOTUS", "ASTON"]
const OFFROAD_BRANDS = [
  "JEEP",
  "WRANGLER",
  "DEFENDER",
  "BRONCO",
  "LAND",
  "RANGE",
  "G-CLASS",
  "G63",
  "G500",
  "坦克",
  "牧马人",
  "卫士",
  "普拉多",
  "陆巡",
  "帕杰罗",
  "途乐"
]
const LUXURY_BRANDS = [
  "BMW",
  "MERCEDES",
  "BENZ",
  "AUDI",
  "LEXUS",
  "CADILLAC",
  "VOLVO",
  "LAND",
  "RANGE",
  "LI",
  "理想",
  "问界",
  "腾势"
]
const MINI_FUN_BRANDS = ["MINI", "MAZDA", "MX-5", "ABARTH"]
const ARCHIVE_STALE_DAYS = 180
const { archiveDates } = require("./archiveDates")

function createError(code, message, details) {
  const result = {
    ok: false,
    code: String(code || "VALIDATION_ERROR"),
    message: String(message || "参数错误")
  }

  if (details !== undefined) {
    result.details = details
  }

  return result
}

function formatTime(input) {
  if (!input) {
    return ""
  }

  if (typeof input === "string") {
    return input
  }

  if (input instanceof Date) {
    return input.toISOString()
  }

  if (typeof input === "object" && typeof input.toDate === "function") {
    return input.toDate().toISOString()
  }

  return ""
}

function getBrand(brandModel) {
  const value = String(brandModel || "").trim()
  if (!value) {
    return "未知品牌"
  }

  return value.split(/\s+/)[0] || value
}

function maskPlateNumber(plateNumber) {
  const value = String(plateNumber || "").trim()
  if (!value) {
    return ""
  }

  if (value.length <= 3) {
    return "***"
  }

  if (value.length === 4) {
    return `${value.slice(0, 1)}**${value.slice(-1)}`
  }

  return `${value.slice(0, 2)}${"*".repeat(value.length - 4)}${value.slice(-2)}`
}

function inferCategory(vehicleType, brandModel, fuelType) {
  const upperBrandModel = String(brandModel || "").trim().toUpperCase()
  const normalizedFuelType = String(fuelType || "").trim().toLowerCase()

  if (vehicleType === "truck") {
    return "pickup"
  }

  if (normalizedFuelType === "electric") {
    return "commuter_ev"
  }

  if (vehicleType === "sports" || PERFORMANCE_BRANDS.some((item) => upperBrandModel.includes(item))) {
    return "supercar"
  }

  if (vehicleType === "suv" && OFFROAD_BRANDS.some((item) => upperBrandModel.includes(item))) {
    return "offroad"
  }

  if (vehicleType === "suv" || vehicleType === "mpv") {
    return "city_suv"
  }

  if (vehicleType === "sedan" || LUXURY_BRANDS.some((item) => upperBrandModel.includes(item)) || MINI_FUN_BRANDS.some((item) => upperBrandModel.includes(item))) {
    return "luxury_sedan"
  }

  return "luxury_sedan"
}

function buildNickname(plateNumber, vehicleTypeText) {
  if (plateNumber) {
    const suffix = plateNumber.slice(-2)
    if (suffix) {
      return `车牌尾号 ${suffix}`
    }
  }

  return vehicleTypeText || "精选车辆"
}

function buildPriceText(priceDay) {
  if (Number.isInteger(priceDay) && priceDay > 0) {
    return `￥${priceDay} / 24小时`
  }

  return "价格到店详询"
}

function buildPriceSummary(priceDay) {
  const hasBasePrice = Number.isInteger(priceDay) && priceDay > 0
  return {
    hasBasePrice,
    baseDailyRate: hasBasePrice ? priceDay : 0,
    currency: "CNY",
    currencySymbol: "￥",
    billingUnit: "24小时",
    baseDailyRateText: hasBasePrice ? `￥${priceDay}` : "待顾问确认",
    estimateLabel: "基础日租参考"
  }
}

function buildTags(vehicle, vehicleTypeText) {
  const tags = []

  if (vehicleTypeText) {
    tags.push(vehicleTypeText)
  }

  if (vehicle && vehicle.registerDate) {
    tags.push(`上牌 ${String(vehicle.registerDate).slice(0, 4)}`)
  }

  if (vehicle && vehicle.plateNumber) {
    tags.push(maskPlateNumber(vehicle.plateNumber))
  }

  if (vehicle && vehicle.transmission) {
    tags.push(vehicle.transmission === "manual" ? "手动挡" : vehicle.transmission === "automatic" ? "自动挡" : String(vehicle.transmission))
  }

  return tags.filter(Boolean).slice(0, 3)
}

function buildImages(vehicle) {
  const imageList = Array.isArray(vehicle && vehicle.imageList)
    ? vehicle.imageList.filter(item => typeof item === "string" && item.trim())
    : []
  const coverImage = String((vehicle && vehicle.coverImage) || "").trim()

  if (!coverImage) {
    return imageList
  }

  const restImages = imageList.filter((fileId) => fileId !== coverImage)
  return [coverImage].concat(restImages)
}

function normalizeArchiveText(value) {
  return String(value || "").trim().slice(0, 200)
}

function buildTrustArchive(vehicle) {
  const { materialsUpdatedDate, inspectionDate, lastUpdatedDate, freshnessDays } = archiveDates(vehicle || {})
  const inspectionSummary = normalizeArchiveText(vehicle && vehicle.publicInspectionSummary)
  const exteriorSummary = normalizeArchiveText(vehicle && vehicle.publicExteriorSummary)
  const insuranceSummary = normalizeArchiveText(vehicle && vehicle.publicInsuranceSummary)
  const assistanceSummary = normalizeArchiveText(vehicle && vehicle.publicAssistanceSummary)
  const requiredValues = [
    materialsUpdatedDate,
    inspectionDate,
    inspectionSummary,
    exteriorSummary,
    insuranceSummary,
    assistanceSummary
  ]
  const missingCount = requiredValues.filter((value) => !value).length
  const isStale = freshnessDays !== null && freshnessDays > ARCHIVE_STALE_DAYS
  const reviewStatus = String((vehicle && vehicle.publicArchiveReviewStatus) || "").trim()

  let status = "current"
  let statusText = "资料已复核"
  if (missingCount) {
    status = "missing"
    statusText = "资料缺失"
  } else if (isStale) {
    status = "stale"
    statusText = "资料已过期"
  } else if (reviewStatus !== "reviewed") {
    status = "pending"
    statusText = "资料待复核"
  }

  return {
    status,
    statusText,
    reviewStatus: reviewStatus || "pending",
    lastUpdatedDate,
    freshnessDays,
    staleAfterDays: ARCHIVE_STALE_DAYS,
    missingCount,
    items: [
      { key: "materials", label: "实拍/资料更新", value: materialsUpdatedDate || "待补充" },
      { key: "inspection", label: "最近保养/检查", value: inspectionDate || "待补充", summary: inspectionSummary || "待补充" },
      { key: "exterior", label: "已知外观情况", value: exteriorSummary || "待补充" },
      { key: "insurance", label: "商业保险摘要", value: insuranceSummary || "待补充" },
      { key: "assistance", label: "救援能力摘要", value: assistanceSummary || "待补充" }
    ]
  }
}

function mapVehicle(vehicle) {
  const vehicleType = String((vehicle && vehicle.vehicleType) || "").trim()
  const vehicleTypeText = VEHICLE_TYPE_LABEL_MAP[vehicleType] || vehicleType || "其他"
  const mappedStatus = STATUS_MAP[vehicle.status]
  const images = buildImages(vehicle)
  const cover = images[0] || ""
  const brandModel = String((vehicle && vehicle.brandModel) || "").trim()
  const plateNumber = String((vehicle && vehicle.plateNumber) || "").trim()
  const maskedPlateNumber = maskPlateNumber(plateNumber)
  const publicDescription = String((vehicle && vehicle.publicDescription) || "").trim()
  const coverPlaceholderText = brandModel || maskedPlateNumber || vehicleTypeText
  const seats = Number.isInteger(vehicle && vehicle.seats) ? vehicle.seats : ""
  const priceDay = Number.isInteger(vehicle && vehicle.priceDay) ? vehicle.priceDay : 0
  const fuelType = String((vehicle && vehicle.fuelType) || "").trim() || "unknown"
  const rawPerformance = vehicle && vehicle.performance && typeof vehicle.performance === "object" ? vehicle.performance : {}
  const performance = {}
  ;["acceleration", "horsepower", "drivetrain", "torque"].forEach((field) => {
    performance[field] = String(rawPerformance[field] == null ? "" : rawPerformance[field]).trim().slice(0, field === "drivetrain" ? 30 : 20)
  })
  performance.highlights = Array.isArray(rawPerformance.highlights)
    ? rawPerformance.highlights.filter((item) => typeof item === "string").map((item) => item.trim()).filter(Boolean).slice(0, 8).map((item) => item.slice(0, 20))
    : []
  if (Array.isArray(rawPerformance.cabinHighlights)) {
    performance.cabinHighlights = rawPerformance.cabinHighlights.filter(item => typeof item === "string").map(item => item.trim()).filter(Boolean).slice(0, 8).map(item => item.slice(0, 20))
  }

  return {
    id: String((vehicle && vehicle._id) || (vehicle && vehicle.id) || "").trim(),
    name: brandModel || maskedPlateNumber || "未命名车辆",
    nickname: buildNickname(plateNumber, vehicleTypeText),
    brand: getBrand(brandModel),
    category: inferCategory(vehicleType, brandModel, fuelType),
    priceDay,
    rentalDiscountTiers: normalizeRentalDiscountTiers(vehicle && vehicle.rentalDiscountTiers),
    performance,
    publicDrivingTips: String((vehicle && vehicle.publicDrivingTips) || "").trim().slice(0, 500),
    priceText: buildPriceText(priceDay),
    priceSummary: buildPriceSummary(priceDay),
    status: mappedStatus.status,
    statusText: mappedStatus.statusText,
    location: String((vehicle && vehicle.location) || "").trim(),
    tags: buildTags(vehicle, vehicleTypeText),
    transmission: String((vehicle && vehicle.transmission) || "").trim() || "unknown",
    fuelType,
    seats,
    seatsText: seats ? `${seats} 座` : "—",
    cover,
    images,
    hasImages: images.length > 0,
    coverPlaceholderText,
    description:
      publicDescription ||
      `${brandModel || maskedPlateNumber || "该车"}支持到店咨询与预约服务。`,
    sort: new Date(formatTime(vehicle && (vehicle.updatedAt || vehicle.createdAt)) || 0).getTime() || 0,
    registerDate: String((vehicle && vehicle.registerDate) || "").trim(),
    vehicleYear: String((vehicle && vehicle.registerDate) || "").trim().slice(0, 4) || "—",
    trustArchive: buildTrustArchive(vehicle),
    updatedAt: formatTime(vehicle && vehicle.updatedAt),
    createdAt: formatTime(vehicle && vehicle.createdAt)
  }
}

function normalizeEvent(event) {
  const payload = event && typeof event === "object" ? event : {}
  return {
    id: String(payload.id || payload.carId || payload.vehicleId || "").trim()
  }
}

exports.main = async (event) => {
  const input = normalizeEvent(event)

  try {
    if (!input.id || input.id.length > 128) {
      return createError("VALIDATION_ERROR", "参数校验失败", {
        errors: [{ field: "id", message: "车辆 ID 格式不正确" }]
      })
    }

    const includeCalendar = event.includeCalendar === true
    const context = includeCalendar && cloud.getWXContext()
    const [res, calendar] = await Promise.all([
      db.collection("vehicles").doc(input.id).field(PUBLIC_VEHICLE_FIELDS).get(),
      context && String(context.OPENID || "").trim()
        ? readCalendar(db, input.id).catch(() => {
          console.warn({ function: "vehiclePublicDetail", code: "CALENDAR_UNAVAILABLE" })
          return null
        })
        : null
    ])
    const current = readDocument(res, input.id)
    if (!current) {
      return createError("NOT_FOUND", "车辆不存在")
    }

    const status = String(current.status || "").trim()
    if (status === "retired") {
      return createError("NOT_AVAILABLE", "车辆已停用")
    }
    if (!Object.prototype.hasOwnProperty.call(STATUS_MAP, status)) {
      return createError("NOT_AVAILABLE", "车辆状态待确认", { reason: "UNKNOWN_STATUS" })
    }

    const mapped = mapVehicle({
      ...current,
      status,
      _id: current._id || input.id
    })

    return {
      ok: true,
      car: mapped,
      ...(includeCalendar ? {
        calendar: calendar && status !== "maintenance" ? publicCalendar(calendar, mapped.priceDay) : null
      } : {})
    }
  } catch (error) {
    console.error({
      function: "vehiclePublicDetail",
      id: input.id,
      errorMessage: error && (error.message || error.errMsg) ? error.message || error.errMsg : String(error),
      stack: error && error.stack ? error.stack : "",
      createdAt: new Date().toISOString()
    })

    return createError("INTERNAL_ERROR", "获取车辆详情失败，请稍后重试")
  }
}
