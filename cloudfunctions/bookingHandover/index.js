const cloud = require("wx-server-sdk")
const crypto = require("crypto")
const { createHandoverImageLifecycle, validImage, revision } = require("./handoverImageLifecycle")

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const handoverImages = createHandoverImageLifecycle(db, cloud)
const AUTH_ROLE_FIELDS = {
  role: true,
  roles: true,
  permissions: true,
  isAdmin: true,
  admin: true
}
const STAGES = ["pickup", "return"]
const ANGLES = ["front", "rear", "left", "right"]
const ADMIN_ACTIONS = ["submit", "archive", "cleanupUpload"]
const BOOKING_FIELDS = {
  _id: true,
  openid: true,
  status: true,
  vehicleName: true,
  handoverImageRevision: true,
  latestPickupHandoverId: true,
  latestPickupHandoverVersion: true,
  latestReturnHandoverId: true,
  latestReturnHandoverVersion: true
}
const SUBMISSION_FIELDS = {
  bookingId: true,
  stage: true,
  version: true,
  submitRequestId: true,
  submitFingerprint: true,
  mileageKm: true,
  energyType: true,
  energyLevelPercent: true,
  damageNote: true,
  additionalNote: true,
  photos: true
}

function error(code, message, details) {
  const result = { ok: false, code, message }
  if (details !== undefined) result.details = details
  return result
}

function text(value, maxLength) {
  return String(value || "").trim().slice(0, maxLength)
}

function strings(value) {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map((item) => String(item || "").trim()).filter(Boolean))]
}

function numericInput(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return NaN
  return Number(value)
}

function hasAdminRole(record) {
  return Boolean(record && (
    record.role === "admin" ||
    (Array.isArray(record.roles) && record.roles.includes("admin")) ||
    record.isAdmin === true ||
    record.admin === true
  ))
}

async function canManage(openid) {
  if (!openid) return false
  const res = await db
    .collection("roles")
    .where({ openid })
    .field(AUTH_ROLE_FIELDS)
    .limit(20)
    .get()
  return (res.data || []).some((record) => {
    if (hasAdminRole(record)) return true
    const capabilities = strings([record.role].concat(record.roles || [], record.permissions || []))
    return capabilities.includes("booking_manage") || capabilities.includes("booking_manager")
  })
}

function normalizePhotos(value, bookingId, stage) {
  if (!Array.isArray(value)) return []
  const photos = value.map((item) => ({
    angle: text(item && item.angle, 20),
    fileId: text(item && (item.fileId || item.fileID), 1024)
  }))
  const angleSet = new Set(photos.map((item) => item.angle))
  const fileSet = new Set(photos.map((item) => item.fileId))
  if (
    photos.length !== ANGLES.length ||
    angleSet.size !== ANGLES.length ||
    fileSet.size !== ANGLES.length ||
    !ANGLES.every((angle) => angleSet.has(angle)) ||
    photos.some((item) => !validImage(item.fileId, bookingId, stage))
  ) return []
  return ANGLES.map((angle) => photos.find((item) => item.angle === angle))
}

function normalizeInput(event) {
  const source = event && typeof event === "object" ? event : {}
  return {
    action: text(source.action, 30),
    bookingId: text(source.bookingId, 128),
    handoverId: text(source.handoverId, 160),
    stage: text(source.stage, 20),
    requestId: typeof source.requestId === "string" ? source.requestId.trim() : "",
    expectedVersion: source.expectedVersion === undefined ? 0 : numericInput(source.expectedVersion),
    mileageKm: numericInput(source.mileageKm),
    energyType: text(source.energyType, 20),
    energyLevelPercent: numericInput(source.energyLevelPercent),
    damageNote: text(source.damageNote, 500),
    additionalNote: text(source.additionalNote, 500),
    photos: source.photos,
    fileList: strings(source.fileList)
  }
}

function validateSubmit(input) {
  const errors = []
  if (!input.bookingId) errors.push({ field: "bookingId", message: "预约 ID 不能为空" })
  if (!STAGES.includes(input.stage)) errors.push({ field: "stage", message: "交接类型不合法" })
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(input.requestId)) errors.push({ field: "requestId", message: "请求标识不合法" })
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) errors.push({ field: "expectedVersion", message: "交接版本不合法" })
  if (!Number.isInteger(input.mileageKm) || input.mileageKm < 0 || input.mileageKm > 5000000) errors.push({ field: "mileageKm", message: "里程须为 0 至 5000000 的整数" })
  if (!["fuel", "electric"].includes(input.energyType)) errors.push({ field: "energyType", message: "能源类型不合法" })
  if (!Number.isInteger(input.energyLevelPercent) || input.energyLevelPercent < 0 || input.energyLevelPercent > 100) errors.push({ field: "energyLevelPercent", message: "油量或电量须为 0 至 100 的整数" })
  if (!input.damageNote) errors.push({ field: "damageNote", message: "请填写已知损伤情况；无损伤时请明确填写未发现" })
  const photos = normalizePhotos(input.photos, input.bookingId, input.stage)
  if (!photos.length) errors.push({ field: "photos", message: "请上传前、后、左、右四个角度且不重复的照片" })
  return { errors, photos }
}

function submissionFingerprint(input, photos) {
  return crypto.createHash("sha256").update(JSON.stringify({
    bookingId: input.bookingId,
    stage: input.stage,
    expectedVersion: input.expectedVersion,
    mileageKm: input.mileageKm,
    energyType: input.energyType,
    energyLevelPercent: input.energyLevelPercent,
    damageNote: input.damageNote,
    additionalNote: input.additionalNote || "",
    photos
  })).digest("hex")
}

function matchesSubmission(record, input, fingerprint) {
  if (record.bookingId !== input.bookingId || record.stage !== input.stage || Number(record.version) !== input.expectedVersion + 1) return false
  if (record.submitFingerprint) return record.submitFingerprint === fingerprint
  // Legacy records can be checked while their photos still exist. New records
  // retain the digest when archive clears photos, so a true retry stays idempotent.
  const photos = normalizePhotos(record.photos, record.bookingId, record.stage)
  return photos.length > 0 && submissionFingerprint({ ...record, expectedVersion: Number(record.version) - 1 }, photos) === fingerprint
}

function isMissing(errorValue) {
  return /not found|not exist|DOCUMENT_NOT_FOUND|DATABASE_DOCUMENT_NOT_EXIST/i.test(String(errorValue && (errorValue.message || errorValue.errMsg || errorValue.code) || errorValue || ""))
}

async function getDocOrNull(collection, id, fields) {
  try {
    const res = await collection.doc(id).field(fields).get()
    return res && res.data ? res.data : null
  } catch (err) {
    if (isMissing(err)) return null
    throw err
  }
}

async function writeAudit(payload) {
  try {
    await db.collection("audit_logs").add({ data: { ...payload, createdAt: db.serverDate() } })
  } catch (err) {}
}

async function readHandoverTemplateId() {
  const envValue = String(process.env.BOOKING_HANDOVER_TEMPLATE_ID || process.env.BOOKING_STATUS_TEMPLATE_ID || "").trim()
  if (envValue) return envValue
  try {
    const res = await db.collection("app_configs").where({ key: "operation_settings" }).field({ value: true }).limit(1).get()
    const list = res && Array.isArray(res.data) ? res.data : []
    const val = list[0] && list[0].value
    if (val) return String(val.bookingHandoverTemplateId || val.bookingStatusTemplateId || "").trim()
  } catch (err) {}
  return ""
}

async function sendHandoverNotificationBestEffort(info) {
  try {
    const target = text(info && info.targetUser, 128)
    if (!target) return { status: "skipped", reason: "missing_target" }
    const templateId = await readHandoverTemplateId()
    if (!templateId) return { status: "skipped", reason: "not_configured" }
    if (!cloud.openapi || !cloud.openapi.subscribeMessage || typeof cloud.openapi.subscribeMessage.send !== "function") {
      return { status: "failed", reason: "api_unavailable" }
    }
    const envState = String(process.env.BOOKING_NOTIFY_STATE || "").trim()
    const miniprogramState = ["developer", "trial", "formal"].includes(envState) ? envState : "formal"
    const isPickup = info.stage === "pickup"
    const statusPhrase = "待核对"
    const remark = isPickup
      ? "取车记录已提交，请核对里程与车况"
      : "还车记录已提交，请核对里程与车况"
    await cloud.openapi.subscribeMessage.send({
      touser: target,
      templateId,
      page: `pages/booking-detail/booking-detail?id=${encodeURIComponent(String(info.bookingId || ""))}`,
      miniprogramState,
      lang: "zh_CN",
      data: {
        thing1: { value: String(info.vehicleName || "爱迦座驾").slice(0, 20) },
        phrase2: { value: statusPhrase },
        thing3: { value: remark },
        time4: { value: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(11, 16) }
      }
    })
    return { status: "sent", reason: "" }
  } catch (err) {
    const msg = String(err && (err.message || err.errMsg) || err)
    const refused = /43101|refuse|not subscribe|未订阅|拒绝/i.test(msg)
    if (refused) return { status: "not_subscribed", reason: "user_not_subscribed" }
    try {
      await db.collection("error_logs").add({
        data: {
          function: "bookingHandover",
          stage: "subscribeMessage",
          bookingId: info.bookingId,
          handoverStage: info.stage,
          errorMessage: msg.slice(0, 300),
          createdAt: db.serverDate()
        }
      })
    } catch (logErr) {}
    return { status: "failed", reason: "send_failed" }
  }
}

async function submit(input, openid) {
  const validation = validateSubmit(input)
  if (validation.errors.length) return error("VALIDATION_ERROR", "交接记录校验失败", { errors: validation.errors })
  const fingerprint = submissionFingerprint(input, validation.photos)

  const result = await db.runTransaction(async (transaction) => {
    const booking = await getDocOrNull(transaction.collection("bookings"), input.bookingId, BOOKING_FIELDS)
    if (!booking) return { result: error("NOT_FOUND", "预约不存在") }
    const candidateId = `${input.bookingId}__${input.stage}__v${input.expectedVersion + 1}`
    const candidate = await getDocOrNull(transaction.collection("booking_handovers"), candidateId, SUBMISSION_FIELDS)
    if (candidate && candidate.submitRequestId === input.requestId) {
      if (!matchesSubmission(candidate, input, fingerprint)) {
        return { result: error("VERSION_CONFLICT", "该请求已提交不同的交接内容，请刷新核对后重新提交") }
      }
      return { result: { ok: true, action: "submit", duplicate: true, handoverId: candidateId, version: Number(candidate.version) || input.expectedVersion + 1 } }
    }
    if (booking.status !== "confirmed") return { result: error("STATUS_NOT_ALLOWED", "仅已确认预约可以提交交接记录") }

    const prefix = input.stage === "pickup" ? "Pickup" : "Return"
    const latestId = text(booking[`latest${prefix}HandoverId`], 160)
    const latest = latestId
      ? await getDocOrNull(transaction.collection("booking_handovers"), latestId, { _id: true, submitRequestId: true, status: true, version: true })
      : null
    if (latest && latest.submitRequestId === input.requestId) {
      return { result: error("VERSION_CONFLICT", "该请求对应的交接版本已变化，请刷新核对后重新提交") }
    }
    if (Math.max(Number(booking[`latest${prefix}HandoverVersion`]) || 0, Number(latest && latest.version) || 0) !== input.expectedVersion || candidate) {
      return { result: error("VERSION_CONFLICT", "交接记录已更新，请刷新") }
    }
    if (input.stage === "return") {
      const pickupId = text(booking.latestPickupHandoverId, 160)
      const pickup = pickupId
        ? await getDocOrNull(transaction.collection("booking_handovers"), pickupId, { status: true })
        : null
      if (!pickup || pickup.status !== "confirmed") return { result: error("PICKUP_NOT_CONFIRMED", "请先由用户核对取车记录") }
    }

    const version = Math.max(Number(booking[`latest${prefix}HandoverVersion`]) || 0, Number(latest && latest.version) || 0) + 1
    const handoverId = `${input.bookingId}__${input.stage}__v${version}`
    const retryAngles = []
    for (const photo of validation.photos) {
      if (!(await handoverImages.canAttach(transaction, input.bookingId, [photo.fileId]))) {
        retryAngles.push(photo.angle)
      }
    }
    if (retryAngles.length) {
      return { result: error("IMAGE_DELETION_CONFLICT", "交接图片已清理，请重新上传", { retryAngles }) }
    }
    if (latest && ["submitted", "confirmed"].includes(latest.status)) {
      await transaction.collection("booking_handovers").doc(latestId).update({ data: {
        status: "superseded", supersededAt: db.serverDate(), supersededByVersion: version, updatedAt: db.serverDate()
      } })
    }
    await transaction.collection("booking_handovers").doc(handoverId).set({ data: {
      bookingId: input.bookingId,
      stage: input.stage,
      version,
      status: "submitted",
      mileageKm: input.mileageKm,
      energyType: input.energyType,
      energyLevelPercent: input.energyLevelPercent,
      damageNote: input.damageNote,
      additionalNote: input.additionalNote,
      photos: validation.photos,
      submitRequestId: input.requestId,
      submitFingerprint: fingerprint,
      submittedBy: openid,
      capturedAt: db.serverDate(),
      submittedAt: db.serverDate(),
      createdAt: db.serverDate(),
      updatedAt: db.serverDate()
    } })
    await transaction.collection("bookings").doc(input.bookingId).update({ data: {
      [`latest${prefix}HandoverId`]: handoverId,
      [`latest${prefix}HandoverVersion`]: version,
      [`${input.stage}HandoverSubmittedAt`]: db.serverDate(),
      [`${input.stage}HandoverConfirmedAt`]: null,
      handoverImageRevision: revision(booking) + 1,
      updatedAt: db.serverDate()
    } })
    return {
      result: {
        ok: true,
        action: "submit",
        duplicate: false,
        handoverId,
        version,
        targetOpenid: text(booking.openid, 128),
        vehicleName: text(booking.vehicleName, 40)
      }
    }
  })
  const response = result && result.result ? result.result : result
  if (response && response.ok && !response.duplicate) {
    await writeAudit({ openid, action: "bookingHandoverSubmit", bookingId: input.bookingId, stage: input.stage, version: response.version, photoCount: ANGLES.length })
    await sendHandoverNotificationBestEffort({
      bookingId: input.bookingId,
      targetUser: response.targetOpenid,
      vehicleName: response.vehicleName,
      stage: input.stage,
      version: response.version,
      mileageKm: input.mileageKm
    })
    delete response.targetOpenid
    delete response.vehicleName
  }
  return response
}

async function confirm(input, openid) {
  if (!input.bookingId || !input.handoverId || !STAGES.includes(input.stage)) return error("VALIDATION_ERROR", "交接确认参数不完整")
  const result = await db.runTransaction(async (transaction) => {
    const booking = await getDocOrNull(transaction.collection("bookings"), input.bookingId, BOOKING_FIELDS)
    if (!booking) return { result: error("NOT_FOUND", "预约不存在") }
    if (text(booking.openid, 128) !== openid) return { result: error("FORBIDDEN", "只能核对自己的交接记录") }
    if (!["confirmed", "completed"].includes(booking.status)) return { result: error("STATUS_NOT_ALLOWED", "当前预约不能核对交接记录") }
    const prefix = input.stage === "pickup" ? "Pickup" : "Return"
    if (text(booking[`latest${prefix}HandoverId`], 160) !== input.handoverId) return { result: error("VERSION_CONFLICT", "交接记录已更新，请刷新后核对") }
    const record = await getDocOrNull(transaction.collection("booking_handovers"), input.handoverId, { bookingId: true, stage: true, status: true, version: true })
    if (!record || record.bookingId !== input.bookingId || record.stage !== input.stage) return { result: error("NOT_FOUND", "交接记录不存在") }
    if (record.status === "confirmed") return { result: { ok: true, action: "confirm", duplicate: true, handoverId: input.handoverId, version: Number(record.version) || 1 } }
    if (record.status !== "submitted") return { result: error("STATUS_NOT_ALLOWED", "当前版本不能确认") }
    await transaction.collection("booking_handovers").doc(input.handoverId).update({ data: { status: "confirmed", confirmedBy: openid, confirmedAt: db.serverDate(), updatedAt: db.serverDate() } })
    await transaction.collection("bookings").doc(input.bookingId).update({ data: { [`${input.stage}HandoverConfirmedAt`]: db.serverDate(), updatedAt: db.serverDate() } })
    return { result: { ok: true, action: "confirm", duplicate: false, handoverId: input.handoverId, version: Number(record.version) || 1 } }
  })
  const response = result && result.result ? result.result : result
  if (response && response.ok && !response.duplicate) await writeAudit({ openid, action: "bookingHandoverConfirm", bookingId: input.bookingId, stage: input.stage, version: response.version })
  return response
}

async function archive(input, openid) {
  if (!input.bookingId || !input.handoverId || !STAGES.includes(input.stage)) return error("VALIDATION_ERROR", "归档参数不完整")
  const result = await db.runTransaction(async (transaction) => {
    const booking = await getDocOrNull(transaction.collection("bookings"), input.bookingId, BOOKING_FIELDS)
    if (!booking) return { result: error("NOT_FOUND", "预约不存在") }
    const prefix = input.stage === "pickup" ? "Pickup" : "Return"
    if (text(booking[`latest${prefix}HandoverId`], 160) !== input.handoverId) return { result: error("VERSION_CONFLICT", "只能归档当前交接版本") }
    const record = await getDocOrNull(transaction.collection("booking_handovers"), input.handoverId, { bookingId: true, stage: true, status: true, photos: true, version: true })
    if (!record || record.bookingId !== input.bookingId || record.stage !== input.stage) return { result: error("NOT_FOUND", "交接记录不存在") }
    if (record.status === "archived") return { result: { ok: true, action: "archive", duplicate: true, fileList: [], version: Number(record.version) || 1 } }
    const fileList = (record.photos || []).map((item) => item && item.fileId).filter(Boolean)
    if (fileList.length) {
      const queueId = `handover_archive_${crypto.createHash("sha256").update(input.handoverId).digest("hex").slice(0, 32)}`
      await transaction.collection("pending_file_deletions").doc(queueId).set({ data: {
        fileList,
        source: "bookingHandoverArchive",
        context: { bookingId: input.bookingId, handoverId: input.handoverId, stage: input.stage },
        attemptCount: 0,
        notBeforeAt: new Date(),
        createdAt: db.serverDate()
      } })
    }
    await transaction.collection("booking_handovers").doc(input.handoverId).update({ data: {
      status: "archived", photos: [], archivedPhotoCount: fileList.length, archivedBy: openid, archivedAt: db.serverDate(), updatedAt: db.serverDate()
    } })
    await transaction.collection("bookings").doc(input.bookingId).update({ data: {
      [`${input.stage}HandoverConfirmedAt`]: null,
      handoverImageRevision: revision(booking) + 1,
      updatedAt: db.serverDate()
    } })
    return { result: { ok: true, action: "archive", duplicate: false, fileList, version: Number(record.version) || 1 } }
  })
  const response = result && result.result ? result.result : result
  if (response && response.ok && !response.duplicate) {
    await writeAudit({ openid, action: "bookingHandoverArchive", bookingId: input.bookingId, stage: input.stage, version: response.version, photoCount: response.fileList.length })
  }
  if (response) delete response.fileList
  return response
}

async function cleanupUpload(input, openid) {
  if (!input.bookingId || !STAGES.includes(input.stage)) return error("VALIDATION_ERROR", "清理参数不完整")
  const fileList = input.fileList.filter((fileId) => validImage(fileId, input.bookingId, input.stage))
  if (!fileList.length || fileList.length > 9 || fileList.length !== input.fileList.length) return error("VALIDATION_ERROR", "待清理图片路径或数量不合法")
  await handoverImages.queueUpload(input.bookingId, input.stage, fileList)
  await writeAudit({ openid, action: "bookingHandoverUploadCleanup", bookingId: input.bookingId, stage: input.stage, photoCount: fileList.length })
  return { ok: true, action: "cleanupUpload", queued: fileList.length }
}

exports.main = async (event) => {
  const openid = text(cloud.getWXContext() && cloud.getWXContext().OPENID, 128)
  const input = normalizeInput(event)
  try {
    if (!openid) return error("UNAUTHORIZED", "未获取到用户身份")
    if (ADMIN_ACTIONS.includes(input.action)) {
      if (!(await canManage(openid))) return error("FORBIDDEN", "权限不足")
      if (input.action === "submit") return await submit(input, openid)
      if (input.action === "archive") return await archive(input, openid)
      return await cleanupUpload(input, openid)
    }
    if (input.action === "confirm") return await confirm(input, openid)
    return error("VALIDATION_ERROR", "交接操作不合法")
  } catch (err) {
    const errorMessage = text(err && (err.message || err.errMsg) || err, 300)
    try { await db.collection("error_logs").add({ data: { function: "bookingHandover", stage: input.action || "main", bookingId: input.bookingId, authenticated: Boolean(openid), errorMessage, createdAt: db.serverDate() } }) } catch (logError) {}
    console.error({ function: "bookingHandover", stage: input.action || "main", bookingId: input.bookingId, authenticated: Boolean(openid), errorMessage })
    return error("INTERNAL_ERROR", "交接记录处理失败，请稍后重试")
  }
}
