const cloud = require("wx-server-sdk")
const crypto = require("crypto")

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const BOOKING_FIELDS = { _id: true, openid: true, status: true, latestQuoteId: true, vehicleId: true, vehicleName: true, startDate: true, endDate: true, attribution: true }
const QUOTE_FIELDS = { _id: true, bookingId: true, status: true, validUntil: true, version: true, sentAt: true, confirmedAt: true, adjustmentRequestedAt: true, adjustmentNote: true }
const VEHICLE_FIELDS = { status: true, brandModel: true, plateNumber: true }
// Six fixed document operations plus one read and one write per occupied date.
const MAX_OCCUPANCY_DAYS = 47
const ATTRIBUTION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const ATTRIBUTION_CHANNELS = ["direct", "wechat_share", "moments", "qr", "official_account", "campaign"]
const ATTRIBUTION_SCENES = ["weekend_trip", "business_reception", "group_travel", "ev_experience"]

function createError(code, message, details) {
  const result = { ok: false, code: String(code || "VALIDATION_ERROR"), message: String(message || "参数校验失败") }
  if (details !== undefined) result.details = details
  return result
}

function normalizeEvent(event) {
  const payload = event && typeof event === "object" ? event : {}
  return {
    bookingId: String(payload.bookingId || payload.id || "").trim(),
    quoteId: String(payload.quoteId || "").trim(),
    action: String(payload.action || "").trim(),
    adjustmentNote: typeof payload.adjustmentNote === "string" ? payload.adjustmentNote.trim() : ""
  }
}

function todayInChina() {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

function isValidDateOnly(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return false
  const time = Date.parse(`${value}T00:00:00.000Z`)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

function enumerateDates(startDate, endDate) {
  if (!isValidDateOnly(startDate) || !isValidDateOnly(endDate) || endDate < startDate) return []
  const dates = []
  const end = Date.parse(`${endDate}T00:00:00.000Z`)
  for (let time = Date.parse(`${startDate}T00:00:00.000Z`); time <= end && dates.length <= MAX_OCCUPANCY_DAYS; time += 86400000) {
    dates.push(new Date(time).toISOString().slice(0, 10))
  }
  return dates
}

function hashId(value) {
  return crypto.createHash("sha256").update(String(value || "")).digest("hex").slice(0, 24)
}

function dayDocumentId(vehicleId, date) {
  return `day_${hashId(vehicleId)}_${String(date || "").replace(/-/g, "")}`
}

function documentMissing(error) {
  const code = String(error && (error.code || error.errCode) || "").toUpperCase()
  if (["DOCUMENT_NOT_FOUND", "DATABASE_DOCUMENT_NOT_EXIST"].includes(code)) return true
  if (code && code !== "-1") return false
  const message = String(error && (error.errMsg || error.message) || error || "").toLowerCase()
  // A failed collection/resource read cannot establish that an individual day is free.
  if (/database_collection_not_exist|-502005|\b(?:collection|table|database|environment|resource)\b.*(?:not\s+found|not\s+exist)/.test(message)) return false
  return /document_not_found|database_document_not_exist|document.*(?:not\s+found|not\s+exist)|文档不存在/.test(message)
}

async function getDocOrNull(collection, id, fields) {
  try {
    const res = await collection.doc(id).field(fields).get()
    // A failed SDK read is not evidence that a day is unoccupied.
    if (!res || res.ok === false || res.success === false || (res.errCode && res.errCode !== "0") ||
        (res.code && res.code !== "0") || (res.data !== null && (!res.data || typeof res.data !== "object" ||
        Array.isArray(res.data) || (res.data._id !== undefined && res.data._id !== id)))) {
      throw new Error("Invalid document read result")
    }
    return res.data
  } catch (error) {
    if (documentMissing(error)) return null
    throw error
  }
}

async function writeAuditLogBestEffort(payload) {
  try {
    await db.collection("audit_logs").add({ data: { ...payload, createdAt: db.serverDate() } })
  } catch (error) {
    const message = String(error && (error.message || error.errMsg) || error)
    if (!message.includes("Unexpected collection:")) console.error({ function: "bookingQuoteRespond", stage: "auditLog", errorMessage: message, createdAt: new Date().toISOString() })
  }
}

async function writeErrorLogBestEffort(payload) {
  try {
    await db.collection("error_logs").add({ data: { ...payload, createdAt: db.serverDate() } })
  } catch (error) {
    const message = String(error && (error.message || error.errMsg) || error)
    if (!message.includes("Unexpected collection:")) console.error({ function: "bookingQuoteRespond", stage: "errorLog", errorMessage: message, createdAt: new Date().toISOString() })
  }
}

async function writeContentConfirmationBestEffort(attribution, vehicleId) {
  const contentId = String(attribution && attribution.contentId || "").trim()
  const normalizedVehicleId = String(vehicleId || "").trim()
  if (!ATTRIBUTION_ID_PATTERN.test(contentId) || !ATTRIBUTION_ID_PATTERN.test(normalizedVehicleId)) return
  const requestedChannel = String(attribution && attribution.channel || "").trim()
  const requestedScene = String(attribution && attribution.scene || "").trim()
  const channel = ATTRIBUTION_CHANNELS.includes(requestedChannel) ? requestedChannel : "direct"
  const scene = ATTRIBUTION_SCENES.includes(requestedScene) ? requestedScene : ""
  try {
    await db.collection("analytics_events").add({ data: {
      eventType: "content_booking_confirmed",
      contentId,
      vehicleId: normalizedVehicleId,
      channel,
      ...(scene ? { scene } : {}),
      createdAt: db.serverDate()
    } })
  } catch (error) {
    console.warn({ function: "bookingQuoteRespond", stage: "contentAttribution", errorMessage: String(error && (error.message || error.errMsg) || error) })
  }
}

exports.main = async (event) => {
  const context = cloud.getWXContext()
  const openid = String(context && context.OPENID || "").trim()
  const input = normalizeEvent(event)
  try {
    if (!openid) return createError("UNAUTHORIZED", "未获取到用户身份")
    if (!input.bookingId || !input.quoteId) return createError("VALIDATION_ERROR", "预约 ID 和报价 ID 不能为空")
    if (!["confirm", "requestAdjustment"].includes(input.action)) return createError("VALIDATION_ERROR", "报价响应操作不合法")
    if (input.action === "requestAdjustment" && !input.adjustmentNote) return createError("VALIDATION_ERROR", "请填写需要调整的内容")
    if (input.action === "requestAdjustment" && input.adjustmentNote.length > 200) return createError("VALIDATION_ERROR", "调整说明不能超过200字")

    const outcome = await db.runTransaction(async (transaction) => {
      const booking = await getDocOrNull(transaction.collection("bookings"), input.bookingId, BOOKING_FIELDS)
      if (!booking) return { error: createError("NOT_FOUND", "预约不存在") }
      if (String(booking.openid || "").trim() !== openid) return { error: createError("FORBIDDEN", "只能处理自己的报价") }
      const quote = await getDocOrNull(transaction.collection("booking_quotes"), input.quoteId, QUOTE_FIELDS)
      if (!quote || String(quote.bookingId || "") !== input.bookingId) return { error: createError("NOT_FOUND", "报价不存在") }

      const targetStatus = input.action === "confirm" ? "confirmed" : "adjustment_requested"
      if (booking.latestQuoteId === input.quoteId && booking.status === targetStatus && quote.status === targetStatus) {
        const savedAdjustmentNote = typeof quote.adjustmentNote === "string" ? quote.adjustmentNote.trim() : ""
        if (input.action === "requestAdjustment" && savedAdjustmentNote !== input.adjustmentNote) {
          return { error: createError("VERSION_CONFLICT", "调整申请已提交不同内容，请查看最新申请后再操作") }
        }
        return { duplicate: true, targetStatus, quote, adjustmentNote: savedAdjustmentNote, attribution: booking.attribution, vehicleId: booking.vehicleId }
      }
      if (booking.status !== "quoted" || booking.latestQuoteId !== input.quoteId || quote.status !== "sent") return { error: createError("STATUS_NOT_ALLOWED", "当前报价状态已变化，请刷新后重试") }

      if (!isValidDateOnly(quote.validUntil)) return { error: createError("QUOTE_INVALID", "报价有效期无效，请联系顾问重新报价") }
      if (String(quote.validUntil || "") < todayInChina()) {
        await transaction.collection("booking_quotes").doc(input.quoteId).update({ data: { status: "expired", responseStatus: "expired", expiredAt: db.serverDate(), updatedAt: db.serverDate() } })
        await transaction.collection("bookings").doc(input.bookingId).update({ data: { status: "contacted", updatedAt: db.serverDate() } })
        return { expired: true, quote }
      }

      let occupancy = null
      if (input.action === "confirm") {
        const vehicleId = String(booking.vehicleId || "").trim()
        const dates = enumerateDates(String(booking.startDate || ""), String(booking.endDate || booking.startDate || ""))
        if (!vehicleId || !dates.length) {
          return { error: createError("BOOKING_DATES_INVALID", "预约车辆或日期无效，请联系顾问调整后重试") }
        }
        if (dates.length > MAX_OCCUPANCY_DAYS) {
          return { error: createError("BOOKING_RANGE_TOO_LONG", "一次最多确认47个占用日期，请联系顾问分段安排", { maxOccupancyDays: MAX_OCCUPANCY_DAYS }) }
        }
        const vehicle = await getDocOrNull(transaction.collection("vehicles"), vehicleId, VEHICLE_FIELDS)
        if (!vehicle) return { error: createError("VEHICLE_NOT_FOUND", "预约车辆已删除，不能确认档期") }
        const vehicleStatus = String(vehicle.status || "").trim()
        if (["maintenance", "retired"].includes(vehicleStatus)) {
          return { error: createError("VEHICLE_NOT_OCCUPIABLE", "车辆维修或已停用，不能确认档期") }
        }
        if (!["idle", "active"].includes(vehicleStatus)) {
          return { error: createError("VEHICLE_NOT_OCCUPIABLE", "车辆状态待核对，请联系顾问后再确认档期") }
        }
        // Await each transaction request so failed work cannot outlive rollback.
        for (const date of dates) {
          const occupied = await getDocOrNull(transaction.collection("vehicle_calendar_days"), dayDocumentId(vehicleId, date), { blockId: true, bookingId: true, kind: true })
          if (occupied && String(occupied.bookingId || "") !== input.bookingId) {
            return { error: createError("AVAILABILITY_CONFLICT", `${date} 已被占用，请联系顾问调整日期`, { date }) }
          }
        }
        occupancy = {
          id: `booking_${hashId(input.bookingId)}`,
          vehicleId,
          vehicleName: String(booking.vehicleName || vehicle.brandModel || vehicle.plateNumber || "车辆"),
          startDate: String(booking.startDate || ""),
          endDate: String(booking.endDate || booking.startDate || ""),
          dates
        }
      }

      const quoteUpdate = input.action === "confirm"
        ? { status: "confirmed", responseStatus: "confirmed", confirmedAt: db.serverDate(), updatedAt: db.serverDate() }
        : { status: "adjustment_requested", responseStatus: "adjustment_requested", adjustmentNote: input.adjustmentNote, adjustmentRequestedAt: db.serverDate(), updatedAt: db.serverDate() }
      const bookingUpdate = input.action === "confirm"
        ? { status: "confirmed", confirmedAt: db.serverDate(), updatedAt: db.serverDate() }
        : { status: "adjustment_requested", adjustmentRequestedAt: db.serverDate(), updatedAt: db.serverDate() }
      await transaction.collection("booking_quotes").doc(input.quoteId).update({ data: quoteUpdate })
      await transaction.collection("bookings").doc(input.bookingId).update({ data: bookingUpdate })
      if (occupancy) {
        await transaction.collection("vehicle_availability_blocks").doc(occupancy.id).set({ data: {
          vehicleId: occupancy.vehicleId,
          vehicleName: occupancy.vehicleName,
          kind: "booking",
          bookingId: input.bookingId,
          startDate: occupancy.startDate,
          endDate: occupancy.endDate,
          reason: "用户确认有效报价",
          status: "active",
          version: 1,
          createdAt: db.serverDate(),
          updatedAt: db.serverDate()
        } })
        // Keep writes sequential for the same transaction failure boundary.
        for (const date of occupancy.dates) {
          await transaction.collection("vehicle_calendar_days").doc(dayDocumentId(occupancy.vehicleId, date)).set({ data: {
            vehicleId: occupancy.vehicleId,
            date,
            blockId: occupancy.id,
            kind: "booking",
            bookingId: input.bookingId,
            createdAt: db.serverDate(),
            updatedAt: db.serverDate()
          } })
        }
      }
      return { duplicate: false, targetStatus, quote, adjustmentNote: input.adjustmentNote, attribution: booking.attribution, vehicleId: booking.vehicleId }
    })

    if (outcome.error) return outcome.error
    if (outcome.expired) {
      await writeAuditLogBestEffort({ openid, action: "bookingQuoteExpire", bookingId: input.bookingId, quoteId: input.quoteId, actor: "customer", fromStatus: "quoted", toStatus: "contacted" })
      return createError("QUOTE_EXPIRED", "报价已过有效期，请联系顾问重新报价")
    }
    if (!outcome.duplicate) await writeAuditLogBestEffort({ openid, action: input.action === "confirm" ? "bookingQuoteConfirm" : "bookingQuoteAdjustmentRequest", bookingId: input.bookingId, quoteId: input.quoteId, version: Number(outcome.quote.version || 0), fromStatus: "quoted", toStatus: outcome.targetStatus })
    if (!outcome.duplicate && input.action === "confirm") await writeContentConfirmationBestEffort(outcome.attribution, outcome.vehicleId)
    return { ok: true, action: input.action, updated: !outcome.duplicate, bookingStatus: outcome.targetStatus, quoteId: input.quoteId, ...(input.action === "requestAdjustment" ? { adjustmentNote: outcome.adjustmentNote } : {}), message: input.action === "confirm" ? "报价已确认，所选档期已保留（尚未付款）" : "调整申请已提交" }
  } catch (error) {
    const errorMessage = String(error && (error.message || error.errMsg) || error).slice(0, 300)
    await writeErrorLogBestEffort({ function: "bookingQuoteRespond", bookingId: input.bookingId, quoteId: input.quoteId, action: input.action, authenticated: Boolean(openid), errorMessage })
    console.error({ function: "bookingQuoteRespond", bookingId: input.bookingId, action: input.action, authenticated: Boolean(openid), errorMessage, stack: error && error.stack || "", createdAt: new Date().toISOString() })
    return createError("INTERNAL_ERROR", "报价响应失败，请稍后重试")
  }
}
