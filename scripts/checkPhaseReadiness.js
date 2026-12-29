// Offline evidence inventory only. Never query the cloud, emit input rows, or enable a feature.
const fs = require("node:fs")
const path = require("node:path")

const CASES = {
  archive: "Phase 13 公开档案与内部记录隔离",
  pickup: "Phase 14 取车四角照片、里程和油电",
  returned: "Phase 14 还车四角照片、里程、油电与版本",
  retry: "Phase 14 地库断网后只补传失败照片",
  resume: "Phase 14 后台切回与进程重启后恢复同单草稿",
  quote: "Phase 15 报价不可变、确认前不占用",
  contention: "Phase 15 同车 47 天竞争仅一方成功且无部分写入",
  boundary: "Phase 15 48 天拒绝与取消、完成后释放",
  sharing: "Phase 16 分享落地、内容权限与预约归因",
  analytics: "Phase 16 确认事件去重、参数及匿名字段核对"
}
const DAY = 86400000
const MIN_DAYS = 28
const MIN_ORDERS = 30
const isRecord = value => value && typeof value === "object" && !Array.isArray(value)
const isAlias = value => typeof value === "string" && /^[a-zA-Z][a-zA-Z0-9_-]{1,63}$/.test(value)
const isoDay = ms => new Date(ms).toISOString().slice(0, 10)

function validDate(value, today) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value > today) return false
  const ms = Date.parse(value + "T00:00:00Z")
  return Number.isFinite(ms) && isoDay(ms) === value
}

function checkDevices(device, today) {
  const missing = []
  if (!isAlias(device.buildRef)) missing.push("版本记录")
  if (device.realDevices !== true || device.liveCloud !== true) missing.push("实云真机记录")
  if (!isAlias(device.adminAlias) || !isAlias(device.userAlias) || device.userAlias === device.adminAlias ||
      device.distinctAccounts !== true) missing.push("两个不同微信账号及角色记录")
  for (const [key, title] of Object.entries(CASES)) {
    const row = device.checks && device.checks[key]
    if (!row || row.passed !== true || !validDate(row.day, today) ||
        !isAlias(row.adminRef) || !isAlias(row.userRef)) missing.push(title)
  }
  return { passed: !missing.length, missing }
}

function checkOperations(rows, chinaNow) {
  // Count consecutive complete China calendar days through yesterday.
  const end = isoDay(chinaNow - DAY)
  const byDate = new Map()
  for (const row of rows) {
    if (!isRecord(row) || !validDate(row.day, end)) continue
    const stable = row.production === true && row.stable === true && isAlias(row.evidenceRef)
    byDate.set(row.day, stable && byDate.get(row.day) !== false)
  }
  let consecutiveDays = 0
  while (byDate.get(isoDay(chinaNow - (consecutiveDays + 1) * DAY))) consecutiveDays++
  return {
    passed: consecutiveDays >= MIN_DAYS, end, consecutiveDays,
    missingDays: Math.max(0, MIN_DAYS - consecutiveDays)
  }
}

function checkOrders(rows, today) {
  const orders = new Map()
  for (const row of rows) {
    if (!isRecord(row) || !isAlias(row.orderAlias)) continue
    const dates = [row.confirmedOn, row.pickedUpOn, row.returnedOn, row.completedOn]
    const complete = row.production === true && row.isTest === false && row.status === "completed" &&
      isAlias(row.evidenceRef) && dates.every((date, index) =>
        validDate(date, today) && (!index || dates[index - 1] <= date))
    const previous = orders.get(row.orderAlias)
    const history = complete ? dates.join("/") : null
    // Duplicate exports count once. A contradictory record needs review.
    orders.set(row.orderAlias, previous === undefined || previous === history ? history : null)
  }
  const fulfilled = [...orders.values()].filter(Boolean).length
  return {
    passed: fulfilled >= MIN_ORDERS, fulfilled,
    excludedOrDuplicate: rows.length - fulfilled,
    missingOrders: Math.max(0, MIN_ORDERS - fulfilled)
  }
}

function evaluate(input, now = Date.now()) {
  if (!isRecord(input) || input.schemaVersion !== 1) throw new Error("Invalid readiness document")
  const chinaNow = now + 8 * 3600000
  const today = isoDay(chinaNow)
  const devices = checkDevices(isRecord(input.device) ? input.device : {}, today)
  const operations = checkOperations(Array.isArray(input.operations) ? input.operations : [], chinaNow)
  const orders = checkOrders(Array.isArray(input.orders) ? input.orders : [], today)
  return { passed: devices.passed && operations.passed && orders.passed, devices, operations, orders }
}

function main(file = path.resolve(__dirname, "../docs/phase-readiness.template.json")) {
  let report
  try {
    report = evaluate(JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")))
  } catch {
    console.error("未通过。请核对脱敏证据文件路径、JSON 格式及 schemaVersion。")
    return 2
  }
  const { devices, operations, orders } = report
  console.log("Phase 13–16 双身份真机证据" + (devices.passed ? "已登记" : "未通过"))
  for (const item of devices.missing) console.log("  待核验 · " + item)
  console.log("截至 " + operations.end + " 连续稳定运营 " + operations.consecutiveDays + "/" + MIN_DAYS + " 天")
  console.log("真实确认并完成履约 " + orders.fulfilled + "/" + MIN_ORDERS + " 单，剔除或合并 " + orders.excludedOrDuplicate + " 行")
  console.log(report.passed ? "登记材料达到数量要求，须人工核验原始证据。" : "未通过，证据不足或存在待核验项。")
  console.log("本检查不验证材料真实性，也不会批准上线或开启 Phase 17。")
  return report.passed ? 0 : 1
}

if (require.main === module) process.exitCode = main(process.argv[2])
module.exports = { CASES, evaluate, main }
