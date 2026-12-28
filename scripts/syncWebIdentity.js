const fs = require("fs")
const path = require("path")

// Each CloudBase deployment must be self-contained.
const targets = [
  "vehicleList", "bookingList", "bookingDetail", "bookingQuoteManage", "bookingExportCsv",
  "bookingCalendarList", "vehicleCalendarManage", "auditLogList", "errorLogList", "logExportCsv"
]
const file = name => path.resolve(__dirname, "../cloudfunctions", name, "webIdentity.js")
if (require.main === module) {
  for (const name of targets) fs.copyFileSync(file("getMyPermissions"), file(name))
}
module.exports = { targets, file }
