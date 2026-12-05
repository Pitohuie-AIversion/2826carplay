const { createHash } = require('crypto')
const { createError } = require('./vehicle')
const DAY = 86400000

function dateStamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN
  const stamp = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value ? stamp : NaN
}

async function readSchedule(db, { vehicleId, startDate, endDate }) {
  const start = dateStamp(startDate), end = dateStamp(endDate)
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
  if (typeof vehicleId !== 'string' || !vehicleId.trim() || vehicleId.length > 128 ||
      !Number.isFinite(start) || !Number.isFinite(end) || startDate < today || end < start || end - start >= 90 * DAY) {
    return createError('VALIDATION_ERROR', '请选择有效车辆和日期：不早于北京时间今天，含首尾最多 90 天')
  }
  const vehicle = await db.collection('vehicles').where({ _id: vehicleId }).field({ _id: true }).limit(1).get()
  if (!Array.isArray(vehicle.data)) throw new Error('Invalid schedule vehicle response')
  if (!vehicle.data.length) return createError('NOT_FOUND', '车辆不存在')

  const prefix = 'day_' + createHash('sha256').update(vehicleId).digest('hex').slice(0, 24) + '_'
  const occupiedRanges = []
  let range = null
  for (let batch = start; batch <= end; batch += 10 * DAY) {
    const days = new Map()
    for (let ts = batch; ts < batch + 10 * DAY && ts <= end; ts += DAY) {
      const date = new Date(ts).toISOString().slice(0, 10)
      days.set(prefix + date.replace(/-/g, ''), date)
    }
    const { data } = await db.collection('vehicle_calendar_days').where({ _id: db.command.in([...days.keys()]) })
      .field({ _id: true }).limit(days.size).get()
    if (!Array.isArray(data) || data.some(lock => !days.has(lock?._id))) throw new Error('Invalid day lock response')
    const occupied = new Set(data.map(lock => lock._id))
    for (const [id, date] of days) {
      if (!occupied.has(id)) range = null
      else if (range) range.endDate = date
      else { range = { startDate: date, endDate: date }; occupiedRanges.push(range) }
    }
  }
  return { ok: true, vehicleId, startDate, endDate, occupiedRanges }
}

module.exports = { readSchedule }
