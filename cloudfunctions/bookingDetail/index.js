const cloud = require("wx-server-sdk")
const { normalizeRentalDiscountTiers } = require("./rentalPricing")

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const AUTH_ROLE_FIELDS = {
  role: true,
  roles: true,
  permissions: true,
  isAdmin: true,
  admin: true
}
const BOOKING_MANAGE_DETAIL_FIELDS = {
  _id: true,
  openid: true,
  vehicleId: true,
  vehicleName: true,
  userName: true,
  phone: true,
  startDate: true,
  endDate: true,
  city: true,
  location: true,
  pickupLocation: true,
  returnLocation: true,
  note: true,
  adminRemark: true,
  adminRemarkUpdatedAt: true,
  schedulePriority: true,
  coordinationStatus: true,
  coordinationUpdatedAt: true,
  latestQuoteId: true,
  latestQuoteVersion: true,
  quotedAt: true,
  confirmedAt: true,
  adjustmentRequestedAt: true,
  latestPickupHandoverId: true,
  latestPickupHandoverVersion: true,
  latestReturnHandoverId: true,
  latestReturnHandoverVersion: true,
  pickupHandoverConfirmedAt: true,
  returnHandoverConfirmedAt: true,
  status: true,
  tags: true,
  createdAt: true,
  updatedAt: true
}
const BOOKING_QUOTE_DETAIL_FIELDS = {
  _id: true,
  bookingId: true,
  vehicleId: true,
  vehicleName: true,
  startDate: true,
  endDate: true,
  rentalDays: true,
  baseRentalCents: true,
  protectionCents: true,
  serviceFeeCents: true,
  deliveryFeeCents: true,
  otherFeeCents: true,
  totalCents: true,
  depositText: true,
  validUntil: true,
  customerNote: true,
  adjustmentNote: true,
  version: true,
  revision: true,
  status: true,
  responseStatus: true,
  createdAt: true,
  updatedAt: true,
  sentAt: true,
  confirmedAt: true,
  adjustmentRequestedAt: true,
  expiredAt: true
}
const BOOKING_CONFLICT_FIELDS = {
  _id: true,
  vehicleId: true,
  userName: true,
  phone: true,
  startDate: true,
  endDate: true,
  city: true,
  status: true,
  schedulePriority: true,
  coordinationStatus: true
}
const BOOKING_HANDOVER_DETAIL_FIELDS = {
  _id: true,
  bookingId: true,
  stage: true,
  version: true,
  status: true,
  mileageKm: true,
  energyType: true,
  energyLevelPercent: true,
  damageNote: true,
  additionalNote: true,
  photos: true,
  capturedAt: true,
  submittedAt: true,
  confirmedAt: true,
  supersededAt: true,
  archivedAt: true,
  archivedPhotoCount: true
}
const CONFLICT_BATCH_SIZE = 100
const MAX_CONFLICT_SCAN_RECORDS = 1000
const MAX_CONFLICT_RESULTS = 20

function createError(code, message, details) {
  const result = {
    ok: false,
    code: String(code || "VALIDATION_ERROR"),
    message: String(message || "参数校验失败")
  }

  if (details !== undefined) {
    result.details = details
  }

  return result
}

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
  if (capability === "booking_manage") {
    return merged.includes("booking_manage") || merged.includes("booking_manager")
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

function getBookingId(item) {
  return String((item && (item._id || item.id)) || "").trim()
}

function mapQuote(item) {
  return {
    id: String((item && (item._id || item.id)) || ""),
    bookingId: String((item && item.bookingId) || ""),
    vehicleId: String((item && item.vehicleId) || ""),
    vehicleName: String((item && item.vehicleName) || ""),
    startDate: String((item && item.startDate) || ""),
    endDate: String((item && item.endDate) || ""),
    rentalDays: Math.max(0, Number((item && item.rentalDays) || 0)),
    baseRentalCents: Math.max(0, Number((item && item.baseRentalCents) || 0)),
    protectionCents: Math.max(0, Number((item && item.protectionCents) || 0)),
    serviceFeeCents: Math.max(0, Number((item && item.serviceFeeCents) || 0)),
    deliveryFeeCents: Math.max(0, Number((item && item.deliveryFeeCents) || 0)),
    otherFeeCents: Math.max(0, Number((item && item.otherFeeCents) || 0)),
    totalCents: Math.max(0, Number((item && item.totalCents) || 0)),
    depositText: String((item && item.depositText) || ""),
    validUntil: String((item && item.validUntil) || ""),
    customerNote: String((item && item.customerNote) || ""),
    adjustmentNote: String((item && item.adjustmentNote) || ""),
    version: Math.max(0, Number((item && item.version) || 0)),
    revision: Math.max(0, Number((item && item.revision) || 0)),
    status: String((item && item.status) || "draft"),
    responseStatus: String((item && item.responseStatus) || ""),
    createdAt: formatTime(item && item.createdAt),
    updatedAt: formatTime(item && item.updatedAt),
    sentAt: formatTime(item && item.sentAt),
    confirmedAt: formatTime(item && item.confirmedAt),
    adjustmentRequestedAt: formatTime(item && item.adjustmentRequestedAt),
    expiredAt: formatTime(item && item.expiredAt)
  }
}

async function readBookingQuotes(bookingId) {
  const historyLimit = 20
  const unavailable = { draft: null, history: [], unavailable: true }
  try {
    // The single draft uses the next version. Select newest first, before
    // limiting, so older documents cannot push the current quote out of view.
    const res = await db
      .collection("booking_quotes")
      .where({ bookingId })
      .field(BOOKING_QUOTE_DETAIL_FIELDS)
      .orderBy("version", "desc")
      .limit(historyLimit + 1)
      .get()
    if (!res || !Array.isArray(res.data)) return unavailable
    const list = res.data.map(mapQuote)
    const draft = list.find((item) => item.status === "draft") || null
    const history = list
      .filter((item) => item.status !== "draft")
      .sort((prev, next) => next.version - prev.version)
      .slice(0, historyLimit)
    return { draft, history, unavailable: false }
  } catch (error) {
    const message = String(error && (error.message || error.errMsg) || error)
    if (message.includes("Unexpected collection:")) {
      return { draft: null, history: [], unavailable: false }
    }
    if (/not exist|COLLECTION_NOT_EXIST|INDEX_NOT_EXIST/i.test(message)) return unavailable
    throw error
  }
}

function recordedHandoverNumber(value, max) {
  if ((typeof value !== "number" && typeof value !== "string") || (typeof value === "string" && !value.trim())) return null
  const number = Number(value)
  return Number.isInteger(number) && number >= 0 && number <= max ? number : null
}

async function addHandoverPhotoUrls(records) {
  const list = Array.isArray(records) ? records : []
  const fileIds = [...new Set(list.flatMap((item) => Array.isArray(item.photos) ? item.photos.map((photo) => String(photo && photo.fileId || "").trim()) : []).filter(Boolean))]
  const urlMap = new Map()
  if (fileIds.length && typeof cloud.getTempFileURL === "function") {
    try {
      const result = await cloud.getTempFileURL({ fileList: fileIds })
      ;(result && result.fileList || []).forEach((item) => {
        const fileId = String(item && (item.fileID || item.fileId) || "").trim()
        const url = String(item && item.tempFileURL || "").trim()
        if (fileId && url && Number(item.status || 0) === 0) urlMap.set(fileId, url)
      })
    } catch (error) {}
  }
  return list.map((item) => ({
    id: String(item._id || item.id || ""),
    bookingId: String(item.bookingId || ""),
    stage: String(item.stage || ""),
    version: Math.max(0, Number(item.version || 0)),
    status: String(item.status || ""),
    mileageKm: recordedHandoverNumber(item.mileageKm, 5000000),
    energyType: String(item.energyType || ""),
    energyLevelPercent: recordedHandoverNumber(item.energyLevelPercent, 100),
    damageNote: String(item.damageNote || ""),
    additionalNote: String(item.additionalNote || ""),
    photos: (Array.isArray(item.photos) ? item.photos : []).map((photo) => ({ angle: String(photo.angle || ""), url: urlMap.get(String(photo.fileId || "")) || "" })),
    capturedAt: formatTime(item.capturedAt),
    submittedAt: formatTime(item.submittedAt),
    confirmedAt: formatTime(item.confirmedAt),
    supersededAt: formatTime(item.supersededAt),
    archivedAt: formatTime(item.archivedAt),
    archivedPhotoCount: Math.max(0, Number(item.archivedPhotoCount || 0))
  }))
}

async function readBookingHandovers(bookingId, booking) {
  let records = []
  let unavailable = false
  try {
    const res = await db.collection("booking_handovers").where({ bookingId }).field(BOOKING_HANDOVER_DETAIL_FIELDS).orderBy("submittedAt", "desc").orderBy("_id", "desc").limit(40).get()
    if (!res || !Array.isArray(res.data)) throw new Error("交接历史查询不完整")
    records = res.data
  } catch (error) {
    const message = String(error && (error.message || error.errMsg) || error)
    unavailable = !message.includes("Unexpected collection:") && !/COLLECTION_NOT_EXIST|collection.*not exist/i.test(message)
  }
  const current = []
  for (const [stage, id] of [["pickup", booking.latestPickupHandoverId], ["return", booking.latestReturnHandoverId]]) {
    if (!id) continue
    try {
      const res = await db.collection("booking_handovers").doc(id).field(BOOKING_HANDOVER_DETAIL_FIELDS).get()
      const record = res && res.data
      if (record && record.bookingId === bookingId && record.stage === stage) current.push({ ...record, _id: id })
    } catch (error) {
      const message = String(error && (error.code || error.errCode) || "") + " " + String(error && (error.message || error.errMsg) || error)
      if (!/DOCUMENT_NOT_FOUND|DATABASE_DOCUMENT_NOT_EXIST|document.*(?:not found|not exist)/i.test(message)) throw error
    }
  }
  const byId = new Map(records.map((record) => [String(record._id || record.id || ""), record]))
  current.forEach((record) => byId.set(record._id, record))
  const sorted = [...byId.values()].sort((left, right) => {
    const leftTime = Date.parse(formatTime(left.submittedAt || left.createdAt)) || 0
    const rightTime = Date.parse(formatTime(right.submittedAt || right.createdAt)) || 0
    return rightTime - leftTime || String(right._id || "").localeCompare(String(left._id || ""))
  })
  return { history: await addHandoverPhotoUrls(sorted), unavailable }
}

function hasValidDateRange(item) {
  const startDate = String((item && item.startDate) || "").trim()
  const endDate = String((item && (item.endDate || item.startDate)) || "").trim()
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(startDate) &&
    /^\d{4}-\d{2}-\d{2}$/.test(endDate) &&
    startDate <= endDate
  )
}

function overlapsTarget(item, target) {
  if (!hasValidDateRange(item) || !hasValidDateRange(target)) {
    return false
  }

  const itemStart = String(item.startDate || "")
  const itemEnd = String(item.endDate || item.startDate || "")
  const targetStart = String(target.startDate || "")
  const targetEnd = String(target.endDate || target.startDate || "")
  return itemStart <= targetEnd && itemEnd >= targetStart
}

async function readVehicleBookings(vehicleId) {
  const list = []

  for (
    let offset = 0;
    offset <= MAX_CONFLICT_SCAN_RECORDS;
    offset += CONFLICT_BATCH_SIZE
  ) {
    const remaining = MAX_CONFLICT_SCAN_RECORDS + 1 - list.length
    const batchSize = Math.min(CONFLICT_BATCH_SIZE, remaining)
    const res = await db
      .collection("bookings")
      .where({ vehicleId })
      .field(BOOKING_CONFLICT_FIELDS)
      .skip(offset)
      .limit(batchSize)
      .get()
    const batch = res && Array.isArray(res.data) ? res.data : []
    list.push(...batch)
    if (batch.length < batchSize || list.length > MAX_CONFLICT_SCAN_RECORDS) {
      break
    }
  }

  return {
    list: list.slice(0, MAX_CONFLICT_SCAN_RECORDS),
    truncated: list.length > MAX_CONFLICT_SCAN_RECORDS
  }
}

function mapConflictBooking(item) {
  const bookingStatus = String((item && item.status) || "pending").trim() || "pending"
  const schedulePriority = ["priority", "normal", "standby"].includes(item && item.schedulePriority)
    ? item.schedulePriority
    : "normal"
  const coordinationStatus = bookingStatus === "completed" || bookingStatus === "cancelled"
    ? "resolved"
    : ["pending", "coordinating", "resolved"].includes(item && item.coordinationStatus)
      ? item.coordinationStatus
      : "pending"
  return {
    id: getBookingId(item),
    userName: String((item && item.userName) || "").trim(),
    phone: String((item && item.phone) || "").trim(),
    startDate: String((item && item.startDate) || "").trim(),
    endDate: String((item && (item.endDate || item.startDate)) || "").trim(),
    city: String((item && item.city) || "").trim(),
    status: bookingStatus,
    schedulePriority,
    coordinationStatus
  }
}

async function findBookingConflicts(target, targetId) {
  const vehicleId = String((target && target.vehicleId) || "").trim()
  if (
    !vehicleId ||
    String((target && target.status) || "pending") === "cancelled" ||
    !hasValidDateRange(target)
  ) {
    return {
      list: [],
      total: 0,
      truncated: false,
      unavailable: false,
      skipped: true
    }
  }

  try {
    const records = await readVehicleBookings(vehicleId)
    const conflicts = records.list
      .filter((item) => {
        const itemId = getBookingId(item)
        return (
          itemId &&
          itemId !== targetId &&
          String((item && item.vehicleId) || "").trim() === vehicleId &&
          String((item && item.status) || "pending").trim() !== "cancelled" &&
          overlapsTarget(item, target)
        )
      })
      .map(mapConflictBooking)
      .sort((prev, next) => {
        const dateOrder = prev.startDate.localeCompare(next.startDate)
        return dateOrder || prev.id.localeCompare(next.id)
      })

    return {
      list: conflicts.slice(0, MAX_CONFLICT_RESULTS),
      total: conflicts.length,
      truncated: records.truncated || conflicts.length > MAX_CONFLICT_RESULTS,
      unavailable: false,
      skipped: false
    }
  } catch (error) {
    console.warn({
      function: "bookingDetail",
      stage: "conflictQuery",
      bookingId: targetId,
      vehicleId,
      errorMessage: error && (error.message || error.errMsg) ? error.message || error.errMsg : String(error),
      createdAt: new Date().toISOString()
    })
    return {
      list: [],
      total: 0,
      truncated: false,
      unavailable: true,
      skipped: false
    }
  }
}

async function writeErrorLogBestEffort(payload) {
  try {
    await db.collection("error_logs").add({
      data: {
        ...payload,
        createdAt: db.serverDate()
      }
    })
  } catch (error) {
    const message = error && (error.message || error.errMsg) ? error.message || error.errMsg : String(error)
    if (String(message).includes("Unexpected collection:")) {
      return
    }
    console.error({
      function: "bookingDetail",
      stage: "errorLog",
      errorMessage: message,
      stack: error && error.stack ? error.stack : "",
      createdAt: new Date().toISOString()
    })
  }
}

exports.main = async (event) => {
  const wxContext = cloud.getWXContext()
  let openid = wxContext && wxContext.OPENID ? wxContext.OPENID : ""
  const id = String((event && event.id) || "").trim()

  try {
    const web = event?.webAdmin === true
    const webRole = web ? await require("./webIdentity")(db, AUTH_ROLE_FIELDS) : null
    if (web) openid = webRole?.openid || ""
    const allowed = web ? hasCapability(webRole, "booking_manage") : await hasOpenidCapability(openid, "booking_manage")
    if (!allowed) {
      return createError("FORBIDDEN", "权限不足")
    }

    if (!id) {
      return createError("VALIDATION_ERROR", "参数校验失败", {
        errors: [{ field: "id", message: "预约 ID 不能为空" }]
      })
    }

    const res = await db
      .collection("bookings")
      .doc(id)
      .field(web ? {
        _id: true, vehicleName: true, startDate: true, endDate: true, status: true,
        latestQuoteId: true, latestQuoteVersion: true
      } : BOOKING_MANAGE_DETAIL_FIELDS)
      .get()
    const item = res && res.data ? res.data : null
    if (!item) {
      return createError("NOT_FOUND", "预约不存在")
    }

    if (web) {
      const quotes = await readBookingQuotes(id)
      return {
        ok: true,
        detail: {
          id, vehicleName: item.vehicleName || "", startDate: item.startDate || "", endDate: item.endDate || "",
          status: item.status || "pending", latestQuoteId: item.latestQuoteId || "",
          latestQuoteVersion: Number(item.latestQuoteVersion || 0)
        },
        quoteDraft: quotes.draft, quoteHistory: quotes.history, quotesUnavailable: quotes.unavailable
      }
    }
    const conflictResult = await findBookingConflicts(item, id)
    const quoteResult = await readBookingQuotes(id)
    const handovers = await readBookingHandovers(id, item)
    let rentalDiscountTiers = []
    let rentalDiscountUnavailable = false
    if (item.vehicleId) {
      try {
        const vehicleRes = await db.collection("vehicles").doc(item.vehicleId).field({ rentalDiscountTiers: true }).get()
        rentalDiscountTiers = normalizeRentalDiscountTiers(vehicleRes && vehicleRes.data && vehicleRes.data.rentalDiscountTiers)
      } catch (error) {
        // A missing vehicle or failed lookup must never create a discount recommendation.
        rentalDiscountUnavailable = true
      }
    }

    return {
      ok: true,
      detail: {
        id: item._id || item.id || "",
        openid: item.openid || "",
        vehicleId: item.vehicleId || "",
        rentalDiscountTiers,
        rentalDiscountUnavailable,
        vehicleName: item.vehicleName || "",
        userName: item.userName || "",
        phone: item.phone || "",
        startDate: item.startDate || "",
        endDate: item.endDate || "",
        city: item.city || "",
        location: item.location || "",
        pickupLocation: item.pickupLocation || "",
        returnLocation: item.returnLocation || "",
        note: item.note || "",
        adminRemark: item.adminRemark || "",
        adminRemarkUpdatedAt: formatTime(item.adminRemarkUpdatedAt),
        schedulePriority: ["priority", "normal", "standby"].includes(item.schedulePriority)
          ? item.schedulePriority
          : "normal",
        coordinationStatus:
          item.status === "completed" || item.status === "cancelled"
            ? "resolved"
            : ["pending", "coordinating", "resolved"].includes(item.coordinationStatus)
              ? item.coordinationStatus
              : "pending",
        coordinationUpdatedAt: formatTime(item.coordinationUpdatedAt),
        latestQuoteId: item.latestQuoteId || "",
        latestQuoteVersion: Math.max(0, Number(item.latestQuoteVersion || 0)),
        quotedAt: formatTime(item.quotedAt),
        confirmedAt: formatTime(item.confirmedAt),
        adjustmentRequestedAt: formatTime(item.adjustmentRequestedAt),
        latestPickupHandoverId: item.latestPickupHandoverId || "",
        latestPickupHandoverVersion: Math.max(0, Number(item.latestPickupHandoverVersion || 0)),
        latestReturnHandoverId: item.latestReturnHandoverId || "",
        latestReturnHandoverVersion: Math.max(0, Number(item.latestReturnHandoverVersion || 0)),
        pickupHandoverConfirmedAt: formatTime(item.pickupHandoverConfirmedAt),
        returnHandoverConfirmedAt: formatTime(item.returnHandoverConfirmedAt),
        status: item.status || "pending",
        ...(Array.isArray(item.tags) ? { tags: item.tags } : {}),
        createdAt: formatTime(item.createdAt),
        updatedAt: formatTime(item.updatedAt)
      },
      conflicts: conflictResult.list,
      conflictTotal: conflictResult.total,
      conflictsTruncated: conflictResult.truncated,
      conflictsUnavailable: conflictResult.unavailable,
      conflictCheckSkipped: conflictResult.skipped
      ,quoteDraft: quoteResult.draft
      ,quoteHistory: quoteResult.history
      ,quotesUnavailable: quoteResult.unavailable
      ,handoverHistory: handovers.history
      ,...(handovers.unavailable ? { handoverHistoryUnavailable: true } : {})
    }
  } catch (error) {
    const errorMessage = String(
      error && (error.message || error.errMsg) ? error.message || error.errMsg : error
    ).slice(0, 300)
    console.error({
      function: "bookingDetail",
      authenticated: Boolean(openid),
      id,
      errorMessage,
      stack: error && error.stack ? error.stack : "",
      createdAt: new Date().toISOString()
    })

    await writeErrorLogBestEffort({
      function: "bookingDetail",
      bookingId: id,
      stage: "main",
      authenticated: Boolean(openid),
      errorMessage,
      occurredAt: new Date().toISOString()
    })

    return createError("INTERNAL_ERROR", "查询预约详情失败，请稍后重试")
  }
}
