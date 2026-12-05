const cloud = require("wx-server-sdk")
const cloudbase = require("@cloudbase/node-sdk")
const vehicleUtils = require("./vehicle")

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const AUTH_ROLE_FIELDS = {
  role: true,
  roles: true,
  permissions: true,
  isAdmin: true,
  admin: true
}
const VEHICLE_MANAGE_LIST_FIELDS = {
  _id: true,
  plateNumber: true,
  vehicleType: true,
  brandModel: true,
  registerDate: true,
  status: true,
  vehicleVersion: true,
  location: true,
  transmission: true,
  fuelType: true,
  seats: true,
  priceDay: true,
  archiveDate: true,
  archiveReview: true,
  imageList: true,
  coverImage: true,
  publicMaterialsUpdatedDate: true,
  publicInspectionDate: true,
  publicInspectionSummary: true,
  publicExteriorSummary: true,
  publicInsuranceSummary: true,
  publicAssistanceSummary: true,
  publicArchiveReviewStatus: true,
  createdByOpenid: true,
  createdAt: true,
  updatedAt: true
}
const VEHICLE_BATCH_SIZE = 100
const MAX_VEHICLE_RECORDS = 2000

function normalizeStringArray(value) {
  if (!Array.isArray(value)) {
    return []
  }

  const list = []
  value.forEach((item) => {
    const text = String(item || "").trim()
    if (text && !list.includes(text)) {
      list.push(text)
    }
  })
  return list
}

function hasAdminRole(record) {
  if (!record || typeof record !== "object") {
    return false
  }

  if (record.role === "admin") {
    return true
  }

  if (Array.isArray(record.roles) && record.roles.includes("admin")) {
    return true
  }

  if (record.isAdmin === true || record.admin === true) {
    return true
  }

  return false
}

function hasCapability(record, capability) {
  if (hasAdminRole(record)) {
    return true
  }

  const merged = normalizeStringArray([record && record.role].concat((record && record.roles) || [], (record && record.permissions) || []))
  if (capability === "vehicle_manage") {
    return merged.includes("vehicle_manage") || merged.includes("vehicle_manager")
  }

  return false
}

async function hasOpenidCapability(openid, capability) {
  if (!openid) {
    return false
  }

  const res = await db
    .collection("roles")
    .where({ openid })
    .field(AUTH_ROLE_FIELDS)
    .limit(20)
    .get()
  const list = res && Array.isArray(res.data) ? res.data : []
  return list.some((item) => hasCapability(item, capability))
}

function normalizeFilters(input) {
  const payload = input && typeof input === "object" ? input : {}
  const keyword = String(payload.keyword || "").trim().toUpperCase()
  const status = String(payload.status || "").trim()

  return {
    keyword,
    status
  }
}

function validateFilters(input) {
  const value = normalizeFilters(input)

  if (value.status && value.status !== "all" && !vehicleUtils.VEHICLE_STATUSES.includes(value.status)) {
    return vehicleUtils.createError("VALIDATION_ERROR", "筛选条件不合法", {
      errors: [
        {
          field: "status",
          message: "车辆状态不合法",
          value: value.status,
          allowed: ["all"].concat(vehicleUtils.VEHICLE_STATUSES)
        }
      ]
    })
  }

  return vehicleUtils.createOk(value)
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

function toTimestamp(input) {
  if (!input) {
    return 0
  }

  if (typeof input === "string") {
    return new Date(input).getTime() || 0
  }

  if (input instanceof Date) {
    return input.getTime() || 0
  }

  if (typeof input === "object" && typeof input.toDate === "function") {
    return input.toDate().getTime() || 0
  }

  return 0
}

function buildStats(list) {
  return {
    total: list.length,
    active: list.filter((item) => item.status === "active").length,
    idle: list.filter((item) => item.status === "idle").length,
    maintenance: list.filter((item) => item.status === "maintenance").length,
    retired: list.filter((item) => item.status === "retired").length
  }
}

function buildDashboardStats(list) {
  const now = Date.now()
  const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000

  return {
    idle: list.filter((item) => item.status === "idle").length,
    active: list.filter((item) => item.status === "active").length,
    maintenance: list.filter((item) => item.status === "maintenance").length,
    recentAdded7d: list.filter((item) => {
      const createdAt = toTimestamp(item.createdAt)
      return createdAt >= sevenDaysAgo && createdAt <= now
    }).length
  }
}

function buildArchiveHealth(item) {
  const source = item && typeof item === "object" ? item : {}
  const requiredValues = [
    source.publicMaterialsUpdatedDate,
    source.publicInspectionDate,
    source.publicInspectionSummary,
    source.publicExteriorSummary,
    source.publicInsuranceSummary,
    source.publicAssistanceSummary
  ].map((value) => String(value || "").trim())
  const missingCount = requiredValues.filter((value) => !value).length
  const timestamps = [source.publicMaterialsUpdatedDate, source.publicInspectionDate]
    .map((value) => new Date(`${String(value || "").trim()}T00:00:00+08:00`).getTime())
    .filter((value) => Number.isFinite(value))
  const latestTimestamp = timestamps.length ? Math.max(...timestamps) : 0
  const freshnessDays = latestTimestamp
    ? Math.max(0, Math.floor((Date.now() - latestTimestamp) / (24 * 60 * 60 * 1000)))
    : null
  let status = "current"
  let statusText = "资料已复核"
  if (missingCount) {
    status = "missing"
    statusText = "资料缺失"
  } else if (freshnessDays !== null && freshnessDays > 180) {
    status = "stale"
    statusText = "资料已过期"
  } else if (String(source.publicArchiveReviewStatus || "") !== "reviewed") {
    status = "pending"
    statusText = "资料待复核"
  }
  return {
    status,
    statusText,
    missingCount,
    freshnessDays,
    lastUpdatedDate: String(source.publicMaterialsUpdatedDate || source.publicInspectionDate || "")
  }
}

function buildArchiveDashboard(list) {
  const counts = { current: 0, pending: 0, stale: 0, missing: 0 }
  list.forEach((item) => {
    const status = item && item.archiveHealth && item.archiveHealth.status
    if (Object.prototype.hasOwnProperty.call(counts, status)) {
      counts[status] += 1
    }
  })
  return {
    ...counts,
    attention: counts.pending + counts.stale + counts.missing
  }
}

function matchesKeyword(item, keyword) {
  if (!keyword) {
    return true
  }

  const source = [item.plateNumber, item.brandModel, item.vehicleType, item.status]
    .concat([item.location, item.transmission, item.fuelType, item.priceDay])
    .filter(Boolean)
    .join(" ")
    .toUpperCase()

  return source.includes(keyword)
}

function sortList(list) {
  return list.slice().sort((prev, next) => {
    const nextTime = new Date(next.updatedAt || next.createdAt || 0).getTime()
    const prevTime = new Date(prev.updatedAt || prev.createdAt || 0).getTime()
    return nextTime - prevTime
  })
}

function buildRecentAddedList(list) {
  const now = Date.now()
  const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000

  return list
    .filter((item) => {
      const createdAt = toTimestamp(item.createdAt)
      return createdAt >= sevenDaysAgo && createdAt <= now
    })
    .sort((prev, next) => toTimestamp(next.createdAt) - toTimestamp(prev.createdAt))
    .slice(0, 5)
    .map((item) => ({
      id: item.id,
      plateNumber: item.plateNumber,
      brandModel: item.brandModel,
      status: item.status,
      location: item.location,
      createdAt: item.createdAt
    }))
}

async function readVehiclesByMode(ordered) {
  const list = []

  for (let offset = 0; offset <= MAX_VEHICLE_RECORDS; offset += VEHICLE_BATCH_SIZE) {
    const remaining = MAX_VEHICLE_RECORDS + 1 - list.length
    const batchSize = Math.min(VEHICLE_BATCH_SIZE, remaining)
    let query = db.collection("vehicles").field(VEHICLE_MANAGE_LIST_FIELDS)
    if (ordered) {
      query = query.orderBy("updatedAt", "desc")
    }
    const res = await query.skip(offset).limit(batchSize).get()
    const batch = res && Array.isArray(res.data) ? res.data : []

    list.push(...batch)
    if (batch.length < batchSize || list.length > MAX_VEHICLE_RECORDS) {
      break
    }
  }

  return {
    list: list.slice(0, MAX_VEHICLE_RECORDS),
    truncated: list.length > MAX_VEHICLE_RECORDS
  }
}

async function readVehicles() {
  try {
    return await readVehiclesByMode(true)
  } catch (indexError) {
    console.warn({
      function: "vehicleList",
      stage: "indexFallback",
      errorMessage:
        indexError && (indexError.message || indexError.errMsg)
          ? indexError.message || indexError.errMsg
          : String(indexError),
      createdAt: new Date().toISOString()
    })
    return readVehiclesByMode(false)
  }
}

exports.main = async (event) => {
  const wxContext = cloud.getWXContext()
  const openid = wxContext && wxContext.OPENID ? wxContext.OPENID : ""
  const pageRaw = Number(event && event.page)
  const pageSizeRaw = Number(event && event.pageSize)
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 0
  const pageSize = Number.isFinite(pageSizeRaw) && pageSizeRaw > 0 ? Math.min(Math.max(Math.floor(pageSizeRaw), 1), 100) : 0

  try {
    if (event && ["webReadVehicles", "webReadVehicleSchedule", "webReadFleetOverview"].includes(event.action)) {
      const { uid, isAnonymous } = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV }).auth().getUserInfo()
      if (typeof uid !== "string" || !uid || isAnonymous || uid !== process.env.WEB_VEHICLE_READER_UID) {
        return vehicleUtils.createError("FORBIDDEN", "当前账号没有车辆只读权限")
      }
      if (event.action === "webReadVehicleSchedule") return await require('./webSchedule').readSchedule(db, event)
      if (event.action === "webReadFleetOverview") {
        const statuses = vehicleUtils.VEHICLE_STATUSES
        const { list } = await db.collection('vehicles').aggregate().group({
          _id: { $cond: [{ $in: [{ $ifNull: ['$status', null] }, statuses] }, '$status', 'unknown'] },
          count: { $sum: 1 }
        }).end()
        if (!Array.isArray(list)) throw new Error('Invalid fleet aggregate response')
        const counts = Object.fromEntries([...statuses, 'unknown'].map(key => [key, 0]))
        let total = 0
        for (const { _id, count } of list) {
          if (typeof _id !== 'string' || !Object.hasOwn(counts, _id) || counts[_id] !== 0 || !Number.isSafeInteger(count) || count <= 0) throw new Error('Invalid fleet aggregate bucket')
          counts[_id] = count
          total += count
        }
        if (!Number.isSafeInteger(total)) throw new Error('Invalid fleet total')
        return { ok: true, total, counts, countedAt: new Date().toISOString() }
      }
      const after = event.after
      if (after !== undefined && (typeof after !== "string" || !after.length || after.length > 1024)) {
        return vehicleUtils.createError("VALIDATION_ERROR", "无效的车辆分页位置")
      }
      const vehicles = db.collection("vehicles")
      const query = after === undefined ? vehicles : vehicles.where({ _id: db.command.gt(after) })
      const { data } = await query
        .field({ _id: true, brandModel: true, status: true, priceDay: true })
        .orderBy("_id", "asc").limit(51).get()
      if (!Array.isArray(data)) throw new Error("Invalid vehicles query response")
      return { ok: true, vehicles: data.slice(0, 50).map(({ _id, brandModel, status, priceDay }) =>
        ({ id: _id, brandModel, status, priceDay })), hasMore: data.length > 50,
        ...(data.length > 50 ? { nextCursor: data[49]._id } : {}) }
    }
    const allowed = await hasOpenidCapability(openid, "vehicle_manage")
    if (!allowed) {
      return vehicleUtils.createError("FORBIDDEN", "权限不足")
    }

    const filterCheck = validateFilters(event)
    if (!filterCheck.ok) {
      return filterCheck
    }

    const filters = filterCheck.value
    const vehicleRecords = await readVehicles()
    const rawList = vehicleRecords.list

    const formattedList = rawList.map((item) => ({
      id: item._id || item.id || "",
      plateNumber: vehicleUtils.normalizePlateNumber(item.plateNumber),
      vehicleType: item.vehicleType || "",
      brandModel: item.brandModel || "",
      registerDate: item.registerDate || "",
      status: item.status || "",
      vehicleVersion: Math.max(0, Math.floor(Number(item.vehicleVersion) || 0)),
      location: item.location || "",
      transmission: item.transmission || "",
      fuelType: item.fuelType || "",
      seats: item.seats === undefined ? null : item.seats,
      priceDay: item.priceDay === undefined ? null : item.priceDay,
      archiveDate: item.archiveDate || "",
      archiveReview: item.archiveReview || "",
      imageCount: Array.isArray(item.imageList) ? item.imageList.filter(Boolean).length : 0,
      coverImage: item.coverImage || "",
      archiveHealth: buildArchiveHealth(item),
      createdByOpenid: item.createdByOpenid || "",
      createdAt: formatTime(item.createdAt),
      updatedAt: formatTime(item.updatedAt)
    }))

    const filteredList = sortList(
      formattedList.filter((item) => {
        if (filters.status && filters.status !== "all" && item.status !== filters.status) {
          return false
        }

        return matchesKeyword(item, filters.keyword)
      })
    )

    const offset = pageSize ? page * pageSize : 0
    const list = pageSize ? filteredList.slice(offset, offset + pageSize) : filteredList

    const pagination = pageSize
      ? {
          page,
          pageSize,
          hasMore: Boolean(offset + pageSize < filteredList.length)
        }
      : {}

    return {
      ok: true,
      filters,
      total: filteredList.length,
      truncated: vehicleRecords.truncated,
      stats: buildStats(filteredList),
      dashboard: buildDashboardStats(formattedList),
      archiveDashboard: buildArchiveDashboard(formattedList),
      recentAddedList: buildRecentAddedList(formattedList),
      ...pagination,
      list
    }
  } catch (error) {
    console.error({
      function: "vehicleList",
      authenticated: Boolean(openid),
      errorMessage: error && (error.message || error.errMsg) ? error.message || error.errMsg : String(error),
      stack: error && error.stack ? error.stack : "",
      createdAt: new Date().toISOString()
    })

    return vehicleUtils.createError("INTERNAL_ERROR", "查询车辆列表失败，请稍后重试")
  }
}
