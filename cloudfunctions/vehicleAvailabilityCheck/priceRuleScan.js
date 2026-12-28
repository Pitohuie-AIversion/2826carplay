// Bundled with each standalone function. Keep the three readers in sync.
const MAX_PRICE_RULES = 2000
const BATCH = 100

function checkRead(result) {
  if (!result || result.ok === false || result.success === false ||
      (result.errCode && result.errCode !== "0") || (result.code && result.code !== "0")) {
    throw new Error("Calendar read failed")
  }
}

function readDocument(result, id) {
  checkRead(result)
  const row = result.data
  if (row !== null && (!row || typeof row !== "object" || Array.isArray(row) ||
      (row._id !== undefined && row._id !== id))) throw new Error("Invalid calendar document")
  return row
}

function readRows(result, limit) {
  checkRead(result)
  const rows = result.data
  if (!Array.isArray(rows) || rows.length > limit ||
      rows.some(row => !row || typeof row !== "object" || Array.isArray(row))) {
    throw new Error("Invalid calendar query")
  }
  return rows
}

function validDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const ms = Date.parse(value + "T00:00:00Z")
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value
}

function priceRuleVersion(vehicle) {
  const version = Number(vehicle && vehicle.priceRuleVersion || 0)
  if (!Number.isSafeInteger(version) || version < 0) throw new Error("Invalid price rule revision")
  return version
}

async function readActivePrices(db, vehicleId, options) {
  const { fields, deadline = Infinity, transactionGuard, editingId } = options
  const checkTime = () => { if (Date.now() >= deadline) throw new Error("Calendar timeout") }
  async function page(offset) {
    checkTime()
    const limit = Math.min(BATCH, MAX_PRICE_RULES + 1 - offset)
    const result = await db.collection("vehicle_price_rules").where({ vehicleId, status: "active" })
      .field(fields).orderBy("_id", "asc").skip(offset).limit(limit).get()
    const rows = readRows(result, limit)
    for (const rule of rows) {
      if (transactionGuard && (typeof rule._id !== "string" || !rule._id)) throw new Error("Missing rule ID")
      if (editingId && rule._id === editingId) continue // Allow an invalid legacy rule to be repaired.
      if (!validDay(rule.startDate) || (rule.endDate != null && rule.endDate !== "" &&
          (!validDay(rule.endDate) || rule.startDate > rule.endDate))) throw new Error("Invalid price range")
    }
    return rows
  }
  async function scan(first) {
    const rows = first.slice()
    while (rows.length && rows.length % BATCH === 0 && rows.length <= MAX_PRICE_RULES) {
      const next = await page(rows.length)
      if (!next.length) break
      rows.push(...next)
    }
    return rows.length > MAX_PRICE_RULES ? null : rows
  }

  let first = await page(0)
  if (first.length < BATCH) return first
  // The writer already brackets its scan with a version check inside the
  // committing transaction. Readers need the same protection across pages.
  if (transactionGuard) return scan(first)
  const revision = async () => {
    checkTime()
    const row = readDocument(await db.collection("vehicles").doc(vehicleId).field({ priceRuleVersion: true }).get(), vehicleId)
    if (!row) throw new Error("Vehicle no longer exists")
    return priceRuleVersion(row)
  }
  // Public detail loads page one in parallel with the vehicle. Only reuse it
  // when the vehicle revision was known before starting the price query.
  const before = options.vehicle ? priceRuleVersion(options.vehicle) : await revision()
  if (!options.vehicle) first = await page(0)
  const rows = await scan(first)
  const after = await revision()
  if (before === after) return rows
  // A removal can shift an entry across a page boundary. Retry once from
  // the new revision, then withhold prices if the snapshot is still moving.
  const retry = await scan(await page(0))
  return after === await revision() ? retry : null
}

module.exports = { MAX_PRICE_RULES, readDocument, readRows, readActivePrices, priceRuleVersion }
