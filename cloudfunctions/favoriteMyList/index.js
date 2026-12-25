const cloud = require("wx-server-sdk")

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const DEFAULT_PAGE_SIZE = 10
const MAX_PAGE_SIZE = 20
const FALLBACK_MAX_RECORDS = 500
const FAVORITE_RECORD_FIELDS = {
  _id: true,
  vehicleId: true,
  createdAt: true
}
const FAVORITE_CARD_FIELDS = {
  _id: true,
  brandModel: true,
  plateNumber: true,
  vehicleType: true,
  status: true,
  transmission: true,
  fuelType: true,
  priceDay: true,
  coverImage: true,
  imageList: true
}
const STATUS_MAP = {
  idle: { status: "available", statusText: "可预约" },
  active: { status: "rented", statusText: "使用中" },
  maintenance: { status: "maintenance", statusText: "维护中" }
}

function normalizePage(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : fallback
}

function maskPlateNumber(value) {
  const text = String(value || "").trim()
  if (!text) {
    return ""
  }
  if (text.length <= 3) {
    return "***"
  }
  if (text.length === 4) {
    return `${text.slice(0, 1)}**${text.slice(-1)}`
  }
  return `${text.slice(0, 2)}${"*".repeat(text.length - 4)}${text.slice(-2)}`
}

function toTimestamp(value) {
  if (!value) {
    return 0
  }
  if (value instanceof Date) {
    return value.getTime()
  }
  if (typeof value === "object" && typeof value.toDate === "function") {
    return value.toDate().getTime()
  }
  const parsed = new Date(value).getTime()
  return Number.isFinite(parsed) ? parsed : 0
}

function isMissingDocument(error) {
  const message = String(error && (error.errMsg || error.message || error.code) || "").toLowerCase()
  return /document_not_found|document.*(?:not found|not exist)/.test(message)
}

function buildVehicleCard(vehicle) {
  if (!vehicle || String(vehicle.status || "") === "retired") {
    return null
  }

  const brandModel = String(vehicle.brandModel || "").trim()
  const brand = brandModel.split(/\s+/)[0] || "未知品牌"
  const plateNumber = String(vehicle.plateNumber || "").trim()
  const vehicleType = String(vehicle.vehicleType || "").trim()
  const vehicleTypeText =
    {
      sedan: "轿车",
      suv: "SUV",
      mpv: "MPV",
      sports: "跑车",
      truck: "卡车",
      other: "其他"
    }[vehicleType] || vehicleType || "精选车辆"
  const images = Array.isArray(vehicle.imageList) ? vehicle.imageList.filter(Boolean) : []
  const coverImage = String(vehicle.coverImage || "").trim()
  const cover = coverImage || images[0] || ""
  const priceDay = Number.isInteger(vehicle.priceDay) && vehicle.priceDay > 0 ? vehicle.priceDay : 0
  const statusMeta = Object.prototype.hasOwnProperty.call(STATUS_MAP, vehicle.status)
    ? STATUS_MAP[vehicle.status]
    : { status: "unknown", statusText: "状态待确认" }
  const tags = [vehicleTypeText]

  if (vehicle.transmission) {
    tags.push(
      vehicle.transmission === "manual"
        ? "手动挡"
        : vehicle.transmission === "automatic"
          ? "自动挡"
          : String(vehicle.transmission)
    )
  }
  if (plateNumber) {
    tags.push(maskPlateNumber(plateNumber))
  }

  return {
    id: String(vehicle._id || vehicle.id || "").trim(),
    name: brandModel || maskPlateNumber(plateNumber) || "未命名车辆",
    nickname: plateNumber ? `车牌尾号 ${plateNumber.slice(-2)}` : vehicleTypeText,
    vehicleType,
    transmission: String(vehicle.transmission || "").trim(),
    fuelType: String(vehicle.fuelType || "").trim(),
    brand,
    cover,
    coverPlaceholderText: brandModel || vehicleTypeText,
    priceDay: priceDay || 0,
    priceText: priceDay ? `今日 ￥${priceDay} / 24小时` : "价格到店详询",
    status: statusMeta.status,
    statusText: statusMeta.statusText,
    statusClass: statusMeta.status === "unknown" ? "status-pending" : `status-${statusMeta.status}`,
    tags: tags.filter(Boolean).slice(0, 3)
  }
}

async function readVehicle(vehicleId) {
  try {
    const res = await db
      .collection("vehicles")
      .doc(vehicleId)
      .field(FAVORITE_CARD_FIELDS)
      .get()
    return res && res.data ? res.data : null
  } catch (error) {
    if (isMissingDocument(error)) return null
    throw error
  }
}

async function readFavoritePage(openid, page, pageSize) {
  try {
    const res = await db
      .collection("favorites")
      .where({ openid })
      .field(FAVORITE_RECORD_FIELDS)
      .orderBy("createdAt", "desc")
      .skip(page * pageSize)
      .limit(pageSize + 1)
      .get()
    const records = res && Array.isArray(res.data) ? res.data : []
    return {
      records: records.slice(0, pageSize),
      hasMore: records.length > pageSize
    }
  } catch (indexError) {
    console.warn({
      function: "favoriteMyList",
      stage: "indexFallback",
      errorMessage:
        indexError && (indexError.message || indexError.errMsg)
          ? indexError.message || indexError.errMsg
          : String(indexError),
      createdAt: new Date().toISOString()
    })
    const records = []
    while (records.length <= FALLBACK_MAX_RECORDS) {
      const limit = Math.min(100, FALLBACK_MAX_RECORDS + 1 - records.length)
      const res = await db.collection("favorites").where({ openid })
        .field(FAVORITE_RECORD_FIELDS).skip(records.length).limit(limit).get()
      const batch = res && Array.isArray(res.data) ? res.data : []
      records.push(...batch)
      if (batch.length < limit) break
    }
    if (records.length > FALLBACK_MAX_RECORDS) {
      const error = new Error("收藏数量超过降级读取上限，请配置收藏查询索引")
      error.code = "INDEX_REQUIRED"
      throw error
    }
    records.sort((prev, next) => toTimestamp(next.createdAt) - toTimestamp(prev.createdAt) ||
      String(prev._id || "").localeCompare(String(next._id || "")))
    const start = page * pageSize
    return {
      records: records.slice(start, start + pageSize),
      hasMore: start + pageSize < records.length
    }
  }
}

exports.main = async (event) => {
  const wxContext = cloud.getWXContext()
  const openid = wxContext && wxContext.OPENID ? wxContext.OPENID : ""
  const input = event && typeof event === "object" ? event : {}
  const page = normalizePage(input.page, 0)
  const pageSize = Math.min(
    Math.max(normalizePage(input.pageSize, DEFAULT_PAGE_SIZE), 1),
    MAX_PAGE_SIZE
  )

  try {
    if (!openid) {
      return {
        ok: false,
        code: "UNAUTHORIZED",
        message: "未获取到用户身份"
      }
    }

    const favoritePage = await readFavoritePage(openid, page, pageSize)
    const pageRecords = favoritePage.records

    // Deduplicate vehicle IDs to prevent unnecessary database queries
    const uniqueVehicleIds = Array.from(new Set(pageRecords.map((item) => String(item.vehicleId || "").trim()).filter(Boolean)))
    const fetchedVehicles = await Promise.all(
      uniqueVehicleIds.map((id) => readVehicle(id))
    )

    // Map back to the original order
    const vehicleMap = new Map(uniqueVehicleIds.map((id, index) => [id, fetchedVehicles[index]]))
    const vehicles = pageRecords.map(item => vehicleMap.get(String(item.vehicleId || "").trim()) || null)

    const list = vehicles
      .map((vehicle, index) => {
        const car = buildVehicleCard(vehicle)
        if (!car) {
          return null
        }
        return {
          ...car,
          favoriteId: String(pageRecords[index]._id || "")
        }
      })
      .filter(Boolean)

    return {
      ok: true,
      page,
      pageSize,
      hasMore: favoritePage.hasMore,
      list
    }
  } catch (error) {
    console.error({
      function: "favoriteMyList",
      authenticated: Boolean(openid),
      errorMessage: error && (error.message || error.errMsg) ? error.message || error.errMsg : String(error),
      stack: error && error.stack ? error.stack : "",
      createdAt: new Date().toISOString()
    })
    return {
      ok: false,
      code: error && error.code === "INDEX_REQUIRED" ? "INDEX_REQUIRED" : "INTERNAL_ERROR",
      message: "收藏列表加载失败，请稍后重试"
    }
  }
}
