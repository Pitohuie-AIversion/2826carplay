const fs = require("fs")
const { targets, file } = require("../scripts/syncWebIdentity")
const functions = ["getMyPermissions", ...targets]
jest.mock("wx-server-sdk")

const operator = { openid: "operator-A", webUid: "cloudbase-user-A", permissions: ["booking_manage"] }
const account = { uid: operator.webUid, isAnonymous: false }
const event = { webAdmin: true, uid: "spoofed", webUid: "spoofed", openid: "spoofed", role: "admin", isAdmin: true }
const booking = { _id: "B1", startDate: "2099-10-01", endDate: "2099-10-03", status: "contacted",
  openid: "customer-secret", phone: "customer-secret", adminRemark: "customer-secret" }

function load(name, user = account, roles = [operator], logs = { audit_logs: [{ _id: "log-A", action: "bookingQuoteSend" }] }) {
  jest.resetModules()
  const getUserInfo = jest.fn(() => user)
  jest.doMock("@cloudbase/node-sdk", () => ({ init: () => ({ auth: () => ({ getUserInfo }) }) }))
  const cloud = require("wx-server-sdk")
  cloud.__reset()
  // Even a valid WX identity cannot rescue a missing Web binding.
  cloud.__setMockContext({ OPENID: "different-wx-user" })
  const audit = jest.fn()
  function query(items) {
    return {
      where: jest.fn().mockReturnThis(), limit: jest.fn().mockReturnThis(), field: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(), orderBy: jest.fn().mockReturnThis(), get: async () => ({ data: items })
    }
  }
  const roleQuery = query(roles)
  const draft = { ...query(null), set: jest.fn(async () => ({})) }
  const quotes = { ...query([]), doc: () => draft }
  function logQuery(key) {
    const q = query([])
    // Apply the real projection. A missing field must fail the same way as on CloudBase.
    q.get = async () => {
      const [fields] = q.field.mock.calls[0]
      return { data: (logs[key] || []).map(row => Object.fromEntries(Object.entries(row).filter(([k]) => fields[k]))) }
    }
    return { ...q, add: key === "audit_logs" ? audit : jest.fn() }
  }
  const db = {
    serverDate: () => new Date(),
    runTransaction: jest.fn(callback => callback(db)),
    collection: jest.fn(key => {
      if (key === "roles") return roleQuery
      if (key === "bookings") return { ...query([booking]), doc: () => query(booking) }
      if (key === "booking_quotes") return quotes
      if (key === "audit_logs" || key === "error_logs") return logQuery(key)
      if (key === "vehicles") return query([{ _id: "v1", brandModel: "A", plateNumber: "vehicle-secret" }])
      throw new Error("Unexpected collection: " + key)
    })
  }
  cloud.__setMockDb(db)
  return { main: require("../cloudfunctions/" + name).main, getUserInfo, db, roleQuery, audit, draft, quotes }
}

describe("Web 运营端云函数身份与数据边界", () => {
  test.each(functions)("%s 独立部署包的身份逻辑和依赖与基准一致", name => {
    expect(fs.readFileSync(file(name), "utf8")).toEqual(fs.readFileSync(file("getMyPermissions"), "utf8"))
    const dep = require("../cloudfunctions/" + name + "/package.json").dependencies["@cloudbase/node-sdk"]
    const lock = require("../cloudfunctions/" + name + "/package-lock.json").packages
    expect(dep).toBeTruthy()
    expect(lock[""].dependencies["@cloudbase/node-sdk"]).toBe(dep)
    expect(lock["node_modules/@cloudbase/node-sdk"].version).toBe(dep)
  })
  test.each(functions)("%s 不接受匿名身份、客户端声明或备用微信身份", async name => {
    const { main, db } = load(name, { ...account, isAnonymous: true })
    const result = await main({ ...event, action: "webReadVehicles" })
    expect(result.code).toBe(name === "getMyPermissions" ? "UNAUTHORIZED" : "FORBIDDEN")
    expect(db.collection).not.toHaveBeenCalled()
    expect(db.runTransaction).not.toHaveBeenCalled()
  })
  test.each([
    [{ uid: operator.webUid }, [operator]], [{ uid: "", isAnonymous: false }, [operator]],
    [account, []], [account, [operator, { ...operator, openid: "operator-B" }]],
    [account, [{ ...operator, webUid: "someone-else" }]], [account, [{ ...operator, openid: {} }]]
  ])("缺失、重复、错误或撤销的绑定直接拒绝 %#", async (user, roles) => {
    const { main } = load("getMyPermissions", user, roles)
    await expect(main(event)).resolves.toMatchObject({ ok: false, code: "UNAUTHORIZED" })
  })
  test("预约顾问只能读取工作所需信息，每次都核验服务端绑定", async () => {
    const roles = [operator]
    const { main, roleQuery } = load("getMyPermissions", account, roles)
    await expect(main(event)).resolves.toEqual({ ok: true, canManageBookings: true, canViewAuditLogs: false, canViewErrorLogs: false })
    expect(roleQuery.where).toHaveBeenCalledWith({ webUid: account.uid })
    expect(roleQuery.field).toHaveBeenCalledWith(expect.objectContaining({ webUid: true, openid: true, permissions: true }))
    expect(roleQuery.limit).toHaveBeenCalledWith(2)
    roles.length = 0
    await expect(main(event)).resolves.toMatchObject({ code: "UNAUTHORIZED" })
    expect(roleQuery.where).toHaveBeenCalledTimes(2)
  })
  test.each(["bookingList", "bookingDetail", "bookingQuoteManage", "bookingCalendarList", "vehicleCalendarManage", "bookingExportCsv"])(
    "%s 对只分配车辆管理的账号拒绝访问", async name => {
      const { main, db } = load(name, account, [{ ...operator, permissions: ["vehicle_manage"] }])
      await expect(main(event)).resolves.toMatchObject({ code: "FORBIDDEN" })
      expect(db.collection.mock.calls.map(([key]) => key)).toEqual(["roles"])
      expect(db.runTransaction).not.toHaveBeenCalled()
    })
  test.each(["auditLogList", "errorLogList", "logExportCsv"])("%s 仅允许管理员", async name => {
    const { main, db } = load(name)
    await expect(main(event)).resolves.toMatchObject({ code: "FORBIDDEN" })
    expect(db.collection.mock.calls.map(([key]) => key)).toEqual(["roles"])
  })
  test("管理员可按原通道排查日志", async () => {
    const { main } = load("auditLogList", account, [{ ...operator, role: "admin" }])
    await expect(main(event)).resolves.toMatchObject({ ok: true, list: [{ action: "bookingQuoteSend" }] })
  })
  test.each([
    ["audit", "normal standby", 1], ["audit", "pending coordinating", 1],
    ["audit", "REPLACE", 1], ["audit", "2099-01-10", 1], ["audit", "priceDay idle", 1],
    ["audit", "secret", 0], ["error", "B1 save", 1], ["error", "failed", 1], ["error", "hidden-tail", 0]
  ])("%s 日志按 %s 检索时，列表与 CSV 匹配同一批记录", async (logType, keyword, count) => {
    const roles = [{ ...operator, role: "admin" }]
    const logs = {
      audit_logs: [
        { action: "bookingUpdateCoordination", bookingId: "B1", fromPriority: "normal", toPriority: "standby",
          fromCoordinationStatus: "pending", toCoordinationStatus: "coordinating", before: "secret" },
        { action: "vehicleImageUpdate", vehicleId: "V1", imageAction: "replace" },
        { action: "analyticsCleanup", cutoffDate: "2099-01-10" },
        { action: "vehicleUpdate", changedKeys: ["priceDay"], fromStatus: "idle" }
      ],
      error_logs: [{ function: "bookingHandover", stage: "save", vehicleId: "V1", bookingId: "B1",
        errorMessage: "failed " + "x".repeat(293) + "hidden-tail", stack: "secret" }]
    }
    const list = await load(logType + "LogList", account, roles, logs).main({ webAdmin: true, keyword })
    const csv = await load("logExportCsv", account, roles, logs).main({ webAdmin: true, logType, keyword })
    expect(list).toMatchObject({ ok: true, total: count, truncated: false })
    expect(csv).toMatchObject({ ok: true, total: count, matchedTotal: count, truncated: false })
    expect(csv.csvText).not.toMatch(/hidden-tail|secret/)
    for (const record of list.list) {
      expect(csv.csvText).toContain(record.action || record.function)
      for (const key of ["fromPriority", "toPriority", "fromCoordinationStatus", "toCoordinationStatus", "imageAction", "cutoffDate"]) {
        if (record[key]) expect(csv.csvText).toContain(record[key])
      }
    }
  })
  test("车辆列表和预约报价只返回桌面所需字段，不生成交接照片链接", async () => {
    const fleet = await load("vehicleList").main({ ...event, action: "webReadVehicles" })
    expect(fleet).toMatchObject({ ok: true, vehicles: [{ id: "v1" }] })
    const bookings = await load("bookingList").main({ ...event, pageSize: 12 })
    expect(bookings).toMatchObject({ ok: true, list: [{ id: "B1" }] })
    const { main, db } = load("bookingDetail")
    const detail = await main({ ...event, id: "B1" })
    expect(detail).toMatchObject({ ok: true, detail: { id: "B1" }, quoteHistory: [] })
    expect(db.collection).not.toHaveBeenCalledWith("booking_handovers")
    expect(JSON.stringify([fleet, bookings, detail])).not.toContain("secret")
  })
  test("历史超过 50 版仍能核对最新草稿和最近 20 版正式报价", async () => {
    const { main, quotes } = load("bookingDetail")
    const rows = Array.from({ length: 62 }, (_, i) => ({
      _id: "Q" + (i + 1), bookingId: "B1", version: i + 1, status: i === 61 ? "draft" : "expired"
    }))
    quotes.get = async () => {
      const [field, direction] = quotes.orderBy.mock.calls[0] || []
      if (field === "version" && direction === "desc") rows.sort((a, b) => b.version - a.version)
      return { data: rows.slice(0, quotes.limit.mock.calls[0][0]) }
    }
    const detail = await main({ ...event, id: "B1" })
    expect(detail.quoteDraft).toMatchObject({ version: 62 })
    expect(detail.quoteHistory.map(item => item.version)).toEqual(Array.from({ length: 20 }, (_, i) => 61 - i))
  })
  test("报价索引缺失不能当作无历史报价", async () => {
    const { main, quotes } = load("bookingDetail")
    quotes.get = async () => { throw new Error("index not exist") }
    await expect(main({ ...event, id: "B1" })).resolves.toMatchObject({ ok: true, quotesUnavailable: true })
  })
  test("保存草稿沿用事务和审计，操作者来自角色绑定", async () => {
    const { main, audit, draft, db } = load("bookingQuoteManage")
    const result = await main({ ...event, action: "saveDraft", requestId: "request-web-01", bookingId: "B1",
      baseRentalAmount: "1200.50", protectionAmount: "0", serviceFeeAmount: "0", deliveryFeeAmount: "0",
      otherFeeAmount: "0", validUntil: "2099-10-01", depositText: "押金 1000" })
    expect(result).toMatchObject({ ok: true, quote: { totalCents: 120050 } })
    expect(db.runTransaction).toHaveBeenCalledTimes(1)
    expect(draft.set.mock.calls[0][0].data.createdBy).toBe(operator.openid)
    expect(audit.mock.calls[0][0].data.openid).toBe(operator.openid)
  })
  test("排期不开放价格变更，未提供幂等标识或超过 47 天时不进入事务", async () => {
    const { main, db } = load("vehicleCalendarManage")
    await expect(main({ ...event, action: "createPriceRule" })).resolves.toMatchObject({ code: "FORBIDDEN" })
    await expect(main({ ...event, action: "createBlock" })).resolves.toMatchObject({ code: "VALIDATION_ERROR" })
    const data = { ...event, action: "createBlock", requestId: "request-web-01", vehicleId: "v1",
      kind: "hold", reason: "预留", startDate: "2099-01-01", endDate: "2099-02-17" }
    const result = await main(data)
    expect(result.details.errors).toContainEqual(expect.objectContaining({ field: "endDate", message: expect.stringContaining("47") }))
    expect(db.runTransaction).not.toHaveBeenCalled()
  })
})
