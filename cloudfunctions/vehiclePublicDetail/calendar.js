const crypto = require("crypto")

const DAY_MS = 86400000
const WINDOW_DAYS = 47
const { readRows, readActivePrices } = require("./priceRuleScan")
const CALENDAR_TIMEOUT_MS = 3000

// Use exactly the keys locked by vehicleCalendarManage and bookingUpdateStatus.
// The public projection never needs a booking ID, customer, block type or reason.
async function readOccupiedDates(db, vehicleId, dates) {
  const hash = crypto.createHash("sha256").update(vehicleId).digest("hex").slice(0, 24)
  const keys = new Map(dates.map(date => [`day_${hash}_${date.replace(/-/g, "")}`, date]))
  const result = await db.collection("vehicle_calendar_days")
    .where({ _id: db.command.in(Array.from(keys.keys())) })
    .field({ _id: true }).limit(keys.size).get()
  return new Set(readRows(result, keys.size).map(day => {
    if (!keys.has(day._id)) throw new Error("Invalid day key")
    return keys.get(day._id)
  }))
}

async function readPriceRules(db, vehicleId, deadline) {
  const rules = await readActivePrices(db, vehicleId, {
    fields: { startDate: true, endDate: true, dailyPrice: true, version: true }, deadline
  })
  if (!rules) throw new Error("Incomplete price rules")
  return rules
}

async function readCalendar(db, vehicleId) {
  const chinaNow = Date.now() + 8 * 3600000
  const dates = Array.from({ length: WINDOW_DAYS }, (_, i) =>
    new Date(chinaNow + DAY_MS * i).toISOString().slice(0, 10))
  // Keep a slow optional collection from timing out the entire archive read.
  let timer
  try {
    const [occupied, rules] = await Promise.race([
      Promise.all([
        readOccupiedDates(db, vehicleId, dates),
        readPriceRules(db, vehicleId, Date.now() + CALENDAR_TIMEOUT_MS)
      ]),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Calendar timeout")), CALENDAR_TIMEOUT_MS)
      })
    ])
    return { dates, occupied, rules }
  } finally {
    clearTimeout(timer)
  }
}

function publicCalendar({ dates, occupied, rules }, baseRate) {
  return dates.map(date => {
    let match = null
    for (const rule of rules) {
      if (date < rule.startDate || date > (rule.endDate || rule.startDate)) continue
      if (!match || Number(rule.version || 0) > Number(match.version || 0)) match = rule
    }
    // A malformed special price cannot be replaced with a cheaper base price.
    const rate = match ? match.dailyPrice : baseRate
    const dailyRate = Number.isInteger(rate) && rate > 0 && (!match || rate <= 99999) ? rate : 0
    return { date, occupied: occupied.has(date), dailyRate, special: Boolean(match) }
  })
}

module.exports = { readCalendar, publicCalendar }
