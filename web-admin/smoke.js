// Exercise the shipped single-page UI with an offline CloudBase stub in an isolated browser profile.
const fs = require("node:fs")
const path = require("node:path")
const { pathToFileURL } = require("node:url")
const { spawnSync } = require("node:child_process")

function mockCloudBase() {
  const calls = window.mockCalls = []
  const booking = { id: "B1", vehicleName: "<b>Car</b>", startDate: "2099-01-01", endDate: "2099-01-03",
    latestQuoteVersion: 0, latestQuoteId: "", status: "contacted" }
  const vehicle = { id: "v1", name: "Car", brandModel: "Car", priceDay: 100, status: "active" }
  const blocks = [], history = []
  let draft = null, retry = true
  const auth = {
    signInWithPassword: async () => {
      if (window.delaySignIn) await new Promise(resolve => { window.finishSignIn = resolve })
      return { data: { session: {} } }
    },
    signOut: async () => ({}),
    onAuthStateChange: listener => { window.emitAuth = listener }
  }
  window.confirm = () => true
  window.prompt = () => "测试释放"
  HTMLAnchorElement.prototype.click = function () { window.exported = this.download }
  window.cloudbase = { init: () => ({
    auth: () => auth,
    async callFunction({ name, data }) {
      calls.push({ name, data })
      const ok = obj => ({ result: { ok: true, ...obj } })
      switch (name) {
        case "getMyPermissions": return window.readOnly ? { result: { ok: false, code: "UNAUTHORIZED" } }
          : ok({ canManageBookings: true, canViewAuditLogs: true, canViewErrorLogs: true })
        case "vehicleList": return data.action === "webReadFleetOverview"
          ? ok({ total: 1, counts: { active: 1, idle: 0, maintenance: 0, retired: 0, unknown: 0 }, countedAt: new Date().toISOString() })
          : ok({ vehicles: [vehicle], hasMore: false })
        case "bookingList":
          if (window.delayBookings) await new Promise(resolve => { window.finishBookings = resolve })
          if (window.roleRevoked) return { result: { ok: false, code: "FORBIDDEN", message: "权限已撤回" } }
          return ok({ list: [booking], total: 1 })
        case "bookingDetail": return ok({ detail: booking, quoteDraft: draft, quoteHistory: history })
        case "bookingQuoteManage":
          if (data.action === "saveDraft") {
            if (retry) { retry = false; throw new Error("模拟请求超时") }
            draft = { ...data, version: 1, revision: 2, status: "draft", totalCents: 10035, baseRentalCents: 10035 }
          } else if (data.action === "send") {
            history.push({ ...draft, id: "q1", status: "sent" })
            draft = null
            Object.assign(booking, { status: "quoted", latestQuoteId: "q1", latestQuoteVersion: 1 })
          }
          return ok({ message: "ok", bookingStatus: booking.status })
        case "bookingCalendarList":
          return ok({ month: data.month, monthStart: data.month + "-01", monthEnd: data.month + "-31",
            list: [], blocks, priceRules: [], vehicles: [vehicle] })
        case "vehicleCalendarManage":
          if (data.action === "createBlock") blocks.push({ ...data, id: "block", version: 3 })
          if (data.action === "releaseBlock") blocks.length = 0
          return ok({})
        case "errorLogList": return ok({ list: [{ function: "bookingQuoteManage", errorMessage: "<img src=x>" }], total: 1 })
        case "auditLogList":
          if (window.failLogs) throw new Error("模拟日志读取失败")
          return ok({ list: [{ action: "bookingUpdateCoordination", changedKeys: [], fromPriority: "normal",
            toPriority: "standby", fromCoordinationStatus: "pending", toCoordinationStatus: "coordinating" }], total: 1 })
        case "logExportCsv": case "bookingExportCsv": return ok({ csvText: "header", total: 0, fileName: name + ".csv" })
        default: throw new Error(name)
      }
    }
  }) }
}

async function testUI() {
  const el = id => document.getElementById(id)
  const next = () => new Promise(resolve => setTimeout(resolve, 10))
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const tab = async id => { document.querySelector('[data-pane="' + id + '"]').click(); await next() }
  const click = async selector => { document.querySelector(selector).click(); await next() }
  const inputs = (values) => {
    for (const [id, value] of Object.entries(values)) el(id).value = value
  }
  const submitted = name => window.mockCalls.filter(call => call.name === name).map(call => call.data)
  try {
    await next()
    inputs({ username: "operator", password: "test" })
    await click("#login button")
    check(el("totalVehicles").textContent === "1" && el("password").value === "", "车队概览")
    await tab("quotesPane")
    check(!el("bookingRows").querySelector("b"), "预约文本转义")
    inputs({ bookingKeyword: "Car" })
    await click("#bookingSearch button")
    await click("#bookingRows button")
    inputs({ baseRental: "100.35", validUntil: "2099-01-01", depositText: "无押金" })
    await click("#draftForm button")
    check(el("quoteNotice").textContent.includes("超时"), "超时提示")
    await click("#draftForm button")
    const [a, b] = submitted("bookingQuoteManage")
    check(a.requestId && a.requestId === b.requestId && b.baseRentalAmount === "100.35", "草稿幂等和金额")
    check(!el("sendQuote").hidden, "发送入口")
    await click("#sendQuote")
    const sent = submitted("bookingQuoteManage")[2]
    check(sent.expectedQuoteVersion === 0 && sent.expectedDraftRevision === 2 && !el("expireQuote").hidden, "版本校验")
    inputs({ bookingKeyword: "" })
    await click("#exportBookings")
    check(!submitted("bookingExportCsv").length && el("bookingNotice").textContent.includes("请先查询"), "未查询不得扩大预约导出范围")
    inputs({ bookingKeyword: "Car" })
    await click("#exportBookings")
    check(window.exported === "bookingExportCsv.csv" && submitted("bookingExportCsv")[0].keyword === "Car", "导出预约")
    await tab("calendarPane")
    inputs({ month: "2099-01" })
    await click("#monthForm button")
    inputs({ endDate: "2099-02-17", reason: "test" })
    await click("#holdForm button")
    check(!submitted("vehicleCalendarManage").length && el("holdNotice").textContent.includes("47"), "拒绝 48 天")
    inputs({ endDate: "2099-02-16" })
    await click("#holdForm button")
    check(el("monthDays").querySelectorAll(".occupied").length === 31, "跨月占用")
    await click("#blockRows button")
    check(submitted("vehicleCalendarManage")[1].expectedVersion === 3, "按版本释放")
    await tab("logsPane")
    check(el("logRows").textContent.includes("<img") && !el("logRows").querySelector("img"), "日志文本转义")
    inputs({ logType: "audit", logKeyword: "standby", logFilter: "bookingUpdateCoordination" })
    await click("#logSearch button")
    check(el("logRows").textContent.includes("normal → standby") && el("logRows").textContent.includes("pending → coordinating"), "审计变更")
    inputs({ logFilter: "" })
    await click("#exportLogs")
    check(!submitted("logExportCsv").length, "未查询不得扩大日志导出范围")
    inputs({ logFilter: "bookingUpdateCoordination" })
    await click("#exportLogs")
    const [logExport] = submitted("logExportCsv")
    check(window.exported === "logExportCsv.csv" && logExport.filter === "bookingUpdateCoordination" &&
      logExport.logType === "audit" && logExport.keyword === "standby", "导出日志")
    window.failLogs = true
    await click("#logSearch button")
    check(el("exportLogs").disabled && !el("logRows").children.length, "查询失败时撤销导出")
    window.failLogs = false
    check(window.mockCalls.every(call => call.data.webAdmin === true), "Web 请求通道")
    await click("#logout")
    check(!el("login").hidden && !el("logRows").children.length && !el("quoteRows").children.length, "注销清屏")
    inputs({ username: "operator", password: "test" })
    await click("#login button")
    window.delayBookings = true
    await tab("quotesPane")
    window.emitAuth("SIGNED_OUT")
    window.finishBookings()
    await next()
    check(!el("login").hidden && !el("bookingRows").children.length, "过期回包不得渲染")
    window.delayBookings = false
    inputs({ username: "operator", password: "test" })
    await click("#login button")
    await tab("logsPane")
    check(el("logRows").children.length, "撤权前有已加载的日志")
    window.roleRevoked = true
    await tab("quotesPane")
    check(!el("login").hidden && !el("logRows").children.length && el("notice").textContent === "权限已撤回", "权限撤销后清空所有视图")
    window.roleRevoked = false
    window.delaySignIn = true
    inputs({ username: "operator", password: "test" })
    await click("#login button")
    const beforeHide = window.mockCalls.length
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }))
    window.finishSignIn()
    await next()
    check(!el("login").hidden && window.mockCalls.length === beforeHide, "隐藏页面不得用过期登录结果加载工作台")
    window.delaySignIn = false
    window.readOnly = true
    inputs({ username: "reader", password: "test" })
    await click("#login button")
    check(el("totalVehicles").textContent === "1" && el("tabs").querySelectorAll("button:not([hidden])").length === 1, "历史只读账号")
    document.body.textContent = "WEB_ADMIN_SMOKE_OK"
  } catch (error) {
    document.body.textContent = "WEB_ADMIN_SMOKE_FAILED " + error.message
  }
}

const browser = [
  process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium", "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
].find(command => command && fs.existsSync(command))
if (!browser) throw new Error("请用 CHROME_PATH 指定 Chrome 或 Edge 的本机可执行文件")
const source = fs.readFileSync(path.join(__dirname, "index.html"), "utf8")
const fixture = source.replace(/<script src="https:\/\/static\.cloudbase\.net\/[^>]+><\/script>/,
  () => "<script>(" + mockCloudBase.toString() + ")()</script>")
  .replace("</body>", () => "<script>(" + testUI.toString() + ")()</script></body>")
if (fixture.includes("<script src=") || !fixture.includes("window.mockCalls")) throw new Error("必须使用离线 SDK")
const cache = path.resolve(__dirname, "../node_modules/.cache")
fs.mkdirSync(cache, { recursive: true })
const temp = fs.mkdtempSync(path.join(cache, "web-admin-"))
try {
  const page = path.join(temp, "test.html")
  fs.writeFileSync(page, fixture)
  const result = spawnSync(browser, ["--headless", "--disable-background-networking", "--disable-sync",
    "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--user-data-dir=" + path.join(temp, "profile"),
    "--virtual-time-budget=5000", "--dump-dom", pathToFileURL(page).href],
  { timeout: 30000, windowsHide: true, encoding: "utf8" })
  if (result.error) throw result.error
  if (result.status !== 0 || !result.stdout.includes("<body>WEB_ADMIN_SMOKE_OK</body>")) {
    throw new Error(result.stdout.match(/<body>WEB_ADMIN_SMOKE_FAILED (.*?)<\/body>/)?.[1] || "浏览器未完成桌面端离线检查")
  }
  console.log("WEB_ADMIN_SMOKE_OK")
} finally {
  const resolved = fs.realpathSync(temp)
  if (path.dirname(resolved) === fs.realpathSync(cache) && /^web-admin-\w+$/.test(path.basename(resolved))) {
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5 })
  }
}
