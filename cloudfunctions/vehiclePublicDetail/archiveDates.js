// Dates refer to completed work in China. Ignore malformed legacy values
// instead of letting Date.parse normalize them into a later month.
function archiveDates(vehicle, now = Date.now()) {
  const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10)
  const valid = input => {
    const day = String(input || "").trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today) return ""
    const ms = Date.parse(day + "T00:00:00Z")
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day ? day : ""
  }
  const materialsUpdatedDate = valid(vehicle.publicMaterialsUpdatedDate)
  const inspectionDate = valid(vehicle.publicInspectionDate)
  const lastUpdatedDate = materialsUpdatedDate > inspectionDate ? materialsUpdatedDate : inspectionDate
  const freshnessDays = lastUpdatedDate ? (Date.parse(today) - Date.parse(lastUpdatedDate)) / 86400000 : null
  return { materialsUpdatedDate, inspectionDate, lastUpdatedDate, freshnessDays }
}

module.exports = { archiveDates }
