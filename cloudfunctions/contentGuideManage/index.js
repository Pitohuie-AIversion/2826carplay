const cloud = require("wx-server-sdk")

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database({ throwOnNotFound: false })
const AUTH_ROLE_FIELDS = { role: true, roles: true, permissions: true, isAdmin: true, admin: true }
const CONTENT_TYPES = ["route", "guide", "vehicle_advice", "handover_guide", "vehicle_tip"]
const SCENARIOS = ["weekend_trip", "business_reception", "group_travel", "ev_experience", "handover_tips"]
const ACTIONS = ["list", "get", "create", "update", "publish", "archive"]
const STATUSES = ["draft", "published", "archived"]
const PAGE_SIZE = 20
const LIST_FIELDS = { _id: true, title: true, slug: true, status: true }
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

function error(code, message, details) {
  return { ok: false, code, message, ...(details ? { details } : {}) }
}

function text(value, max) {
  return String(value || "").trim().slice(0, max)
}

function trimmedString(value) {
  return typeof value === "string" ? value.trim() : ""
}

function strings(value, maxItems, maxLength) {
  return Array.from(new Set((Array.isArray(value) ? value : [])
    .map((item) => text(item, maxLength)).filter(Boolean))).slice(0, maxItems)
}

function isAdmin(record) {
  return Boolean(record && (record.role === "admin" || record.isAdmin === true || record.admin === true ||
    (Array.isArray(record.roles) && record.roles.includes("admin")) ||
    (Array.isArray(record.permissions) && record.permissions.includes("admin"))))
}

async function canManage(openid) {
  if (!openid) return false
  const res = await db
    .collection("roles")
    .where({ openid })
    .field(AUTH_ROLE_FIELDS)
    .limit(20)
    .get()
  return (res && Array.isArray(res.data) ? res.data : []).some(isAdmin)
}

function normalizeGuide(input) {
  input = input && typeof input === "object" && !Array.isArray(input) ? input : {}
  return {
    slug: trimmedString(input.slug),
    title: text(input.title, 100),
    summary: text(input.summary, 300),
    body: text(input.body, 20000),
    contentType: text(input.contentType, 32),
    scenario: text(input.scenario, 32),
    vehicleIds: Array.from(new Set((Array.isArray(input.vehicleIds) ? input.vehicleIds : [])
      .map(trimmedString).filter((id) => ID_PATTERN.test(id)))).slice(0, 20),
    tags: strings(input.tags, 20, 30),
    shareTitle: text(input.shareTitle, 100)
  }
}

function validateGuide(guide) {
  const fields = []
  if (!ID_PATTERN.test(guide.slug)) fields.push(`slug(${guide.slug})`)
  if (!guide.title) fields.push("title")
  if (!guide.summary) fields.push("summary")
  if (!guide.body) fields.push("body")
  if (!CONTENT_TYPES.includes(guide.contentType)) fields.push(`contentType(${guide.contentType})`)
  if (!SCENARIOS.includes(guide.scenario)) fields.push(`scenario(${guide.scenario})`)
  return fields
}

async function slugExists(slug, excludedId) {
  const res = await db.collection("content_guides").where({ slug }).field({ _id: true }).limit(2).get()
  return (res && Array.isArray(res.data) ? res.data : []).some((item) => item._id !== excludedId)
}

async function audit(openid, action, contentId) {
  try {
    await db.collection("audit_logs").add({ data: { openid, action: `contentGuide.${action}`, contentId, createdAt: db.serverDate() } })
  } catch (ignored) {}
}

async function updateExistingGuide(ref, data) {
  const result = await ref.update({ data })
  const updated = result && result.stats && result.stats.updated
  if (updated === 0) return false
  if (updated !== 1) throw new Error("Unexpected content update result")
  return true
}

function revisionOf(current) {
  const revision = current.revision === undefined ? 0 : current.revision
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error("Invalid stored content revision")
  return revision
}

async function listGuides(cursor = "") {
  if (typeof cursor !== "string" || (cursor && !ID_PATTERN.test(cursor))) return error("VALIDATION_ERROR", "分页游标无效")
  let query = db.collection("content_guides")
  if (cursor) query = query.where({ _id: db.command.gt(cursor) })
  const { data } = await query.orderBy("_id", "asc").field(LIST_FIELDS).limit(PAGE_SIZE + 1).get()
  if (!Array.isArray(data)) throw new Error("Unexpected content list result")
  const list = data.slice(0, PAGE_SIZE).map(({ _id, title, slug, status }) => ({ _id, title, slug, status }))
  return { ok: true, list, nextCursor: data.length > PAGE_SIZE ? list[list.length - 1]._id : "" }
}

async function readGuide(ref, id) {
  const { data } = await ref.get()
  if (data === null) return null
  if (!data || data._id !== id) throw new Error("Unexpected content read result")
  return data
}

async function mutateGuide(id, guide, nextStatus, input, guarded) {
  return db.runTransaction(async (transaction) => {
    const ref = transaction.collection("content_guides").doc(id)
    const current = await readGuide(ref.field({ _id: true, status: true, revision: true }), id)
    if (!current) return error("NOT_FOUND", "内容不存在或已删除")
    if (nextStatus && current.status === nextStatus) return { ok: true, changed: false }
    const revision = revisionOf(current)
    if (guarded && (revision !== input.expectedRevision || current.status !== input.expectedStatus)) {
      return error("VERSION_CONFLICT", "内容已被更新，请重新加载后再操作")
    }
    if (!Number.isSafeInteger(revision + 1)) throw new Error("Content revision overflow")
    const data = { ...(guide || { status: nextStatus }), revision: revision + 1, updatedAt: db.serverDate() }
    if (nextStatus === "published") data.publishedAt = db.serverDate()
    return await updateExistingGuide(ref, data) ? { ok: true, changed: true } : error("NOT_FOUND", "内容不存在或已删除")
  })
}

module.exports._test = { normalizeGuide, text, strings, validateGuide }

exports.main = async (event) => {
  const openid = String((cloud.getWXContext() || {}).OPENID || "")
  const input = event && typeof event === "object" ? event : {}
  const action = trimmedString(input.action)
  const id = trimmedString(input.id)
  try {
    if (!(await canManage(openid))) return error("FORBIDDEN", "仅管理员可以维护内容")
    if (!ACTIONS.includes(action)) return error("VALIDATION_ERROR", "内容操作不支持")

    if (action === "list") return await listGuides(input.cursor)
    if (action !== "create" && !ID_PATTERN.test(id)) return error("VALIDATION_ERROR", "内容 ID 格式不正确")
    if (action === "get") {
      const current = await readGuide(db.collection("content_guides").doc(id), id)
      if (!current) return error("NOT_FOUND", "内容不存在或已删除")
      return { ok: true, guide: { _id: id, ...normalizeGuide(current), status: current.status, revision: revisionOf(current) } }
    }
    const guarded = action !== "create" && ("expectedRevision" in input || "expectedStatus" in input)
    if (guarded && (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 || !STATUSES.includes(input.expectedStatus))) {
      return error("VALIDATION_ERROR", "请提供有效的内容版本和状态")
    }
    let guide
    if (action === "create" || action === "update") {
      guide = normalizeGuide(input.guide)
      const invalidFields = validateGuide(guide)
      if (invalidFields.length) return error("VALIDATION_ERROR", "内容字段校验失败", { fields: invalidFields })
      if (await slugExists(guide.slug, action === "update" ? id : "")) return error("DUPLICATE_SLUG", "内容 slug 已存在")
      if (action === "create") {
        const res = await db.collection("content_guides").add({ data: { ...guide, status: "draft", revision: 1, createdAt: db.serverDate(), updatedAt: db.serverDate() } })
        const contentId = res && (res._id === undefined ? res.id : res._id)
        if (typeof contentId !== "string" || !ID_PATTERN.test(contentId)) {
          throw new Error("Unexpected content create result")
        }
        await audit(openid, action, contentId)
        return { ok: true, id: contentId, status: "draft" }
      }
    }

    const nextStatus = action === "update" ? undefined : action === "publish" ? "published" : "archived"
    const outcome = await mutateGuide(id, guide, nextStatus, input, guarded)
    if (!outcome.ok) return outcome
    if (outcome.changed) await audit(openid, action, id)
    return { ok: true, id, status: nextStatus }
  } catch (err) {
    console.error({
      function: "contentGuideManage",
      action: ACTIONS.includes(action) ? action : "",
      id: ID_PATTERN.test(id) ? id : "",
      authenticated: Boolean(openid),
      errorMessage: String(err && (err.message || err.errMsg) || err)
    })
    return error("INTERNAL_ERROR", "内容维护失败")
  }
}

// For testing purposes
if (process.env.NODE_ENV === 'test') {
  exports.text = text;
  exports.strings = strings;
  exports.isAdmin = isAdmin;
}
