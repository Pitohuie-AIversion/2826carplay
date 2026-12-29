jest.mock("wx-server-sdk")

function createDb({ failRelease = false, beforeTransaction, dayCount = 2, queryDays, readReceipt } = {}) {
  let state = {
    booking: { _id: "booking_1", status: "confirmed", latestPickupHandoverId: "pickup", latestReturnHandoverId: "return", pickupHandoverConfirmedAt: "yes", returnHandoverConfirmedAt: "yes" },
    days: Object.fromEntries(Array.from({ length: dayCount }, (_, index) => [`day_${index + 1}`, { bookingId: "booking_1" }])),
    block: { bookingId: "booking_1", status: "active" }
  }
  let operations = 0
  const api = {
    serverDate: () => "now",
    collection(name) {
      if (name === "roles") return { where: () => ({ field: () => ({ limit: () => ({ get: async () => ({ data: [{ role: "admin" }] }) }) }) }) }
      if (name === "bookings") return { doc: () => ({ field: () => ({ get: async () => ({ data: { ...state.booking } }) }) }) }
      if (name === "vehicle_calendar_days") return { where: () => ({ field: () => ({ limit: () => ({
        get: queryDays || (async () => ({ data: Object.keys(state.days).map((_id) => ({ _id })) }))
      }) }) }) }
      if (["audit_logs", "error_logs"].includes(name)) return { add: async () => ({ _id: "log" }) }
      throw new Error(`Unexpected collection: ${name}`)
    },
    runTransaction: jest.fn(async (callback) => {
      if (beforeTransaction) beforeTransaction(state)
      const snapshot = JSON.parse(JSON.stringify(state))
      operations = 0
      const recordOperation = () => { if (++operations > 100) throw new Error("transaction operation limit exceeded") }
      const tx = { collection: (name) => ({
        // CloudBase transactions intentionally expose no query API in this mock.
        doc: (id) => {
          const read = () => name === "bookings" ? state.booking : name === "vehicle_calendar_days" ? state.days[id] : state.block
          const get = async () => {
            recordOperation()
            const receipt = { data: read() ? { ...read() } : null }
            return readReceipt ? readReceipt(name, id, receipt) : receipt
          }
          return {
            get, field: () => ({ get }),
            update: async ({ data }) => {
              recordOperation()
              if (name === "vehicle_availability_blocks" && failRelease) throw new Error("release failed")
              Object.assign(read(), data)
            },
            remove: async () => { recordOperation(); delete state.days[id] }
          }
        }
      }) }
      try { return await callback(tx) } catch (error) { state = snapshot; throw error }
    })
  }
  return { db: api, state: () => state, operations: () => operations, allowRelease: () => { failRelease = false } }
}

async function load(db) {
  jest.resetModules()
  const cloud = require("wx-server-sdk")
  cloud.__reset()
  cloud.__setMockContext({ OPENID: "admin" })
  cloud.__setMockDb(db)
  return require("../cloudfunctions/bookingUpdateStatus/index")
}

describe("管理员状态与日占用原子更新", () => {
  afterEach(() => jest.restoreAllMocks())

  test("含占用区间归属核验，48 个历史占用日共 100 次操作，49 日拒绝且不改变状态", async () => {
    const allowed = createDb({ dayCount: 48 })
    let mod = await load(allowed.db)
    expect(await mod.main({ id: "booking_1", status: "cancelled" })).toMatchObject({ ok: true })
    expect(allowed.state().days).toEqual({})
    expect(allowed.operations()).toBe(100)
    const oversized = createDb({ dayCount: 49 })
    mod = await load(oversized.db)
    expect(await mod.main({ id: "booking_1", status: "cancelled" })).toMatchObject({ ok: false, code: "OCCUPANCY_REQUIRES_REVIEW" })
    expect(oversized.state().booking.status).toBe("confirmed")
    expect(Object.keys(oversized.state().days)).toHaveLength(49)
    expect(oversized.db.runTransaction).not.toHaveBeenCalled()
  })

  test.each([
    ["空回执", null], ["缺少数据", {}], ["字段类型不符", { data: {} }], ["查询失败", { errCode: -1, data: [] }],
    ["缺失编号", { data: [{ _id: "day_1" }, {}] }], ["非法编号", { data: [{ _id: "  day_1" }] }],
    ["非文本编号", { data: [{ _id: ["day_1"] }] }], ["重复编号", { data: [{ _id: "day_1" }, { _id: "day_1" }] }]
  ])("候选日%s时拒绝完成，保留全部占用", async (_, receipt) => {
    const mock = createDb({ queryDays: async () => receipt })
    const before = JSON.parse(JSON.stringify(mock.state()))
    const mod = await load(mock.db)
    expect(await mod.main({ id: "booking_1", status: "completed" })).toMatchObject({
      ok: false, code: "OCCUPANCY_REQUIRES_REVIEW", message: expect.stringContaining("核对档期")
    })
    expect(mock.db.runTransaction).not.toHaveBeenCalled()
    expect(mock.state()).toEqual(before)
  })

  test.each([
    ["day_2", {}], ["day_2", { data: [] }], ["day_2", { data: { bookingId: ["booking_1"] } }],
    ["day_2", { data: { _id: "day_1", bookingId: "booking_1" } }],
    ["block", { data: {} }], ["block", { code: "FAILED", data: null }]
  ])("事务末段 %s 回执异常时连第一天也不会提前释放 %j", async (target, receipt) => {
    const mock = createDb({ readReceipt: (name, id, original) =>
      (name === "vehicle_availability_blocks" ? "block" : id) === target ? receipt : original
    })
    const before = JSON.parse(JSON.stringify(mock.state()))
    const mod = await load(mock.db)
    expect(await mod.main({ id: "booking_1", status: "cancelled" })).toMatchObject({ ok: false, code: "OCCUPANCY_REQUIRES_REVIEW" })
    expect(mock.state()).toEqual(before)
  })

  test("正常空候选日且历史区间不存在时仍可完成", async () => {
    const mock = createDb({ dayCount: 0, beforeTransaction: state => { delete state.block } })
    const mod = await load(mock.db)
    expect(await mod.main({ id: "booking_1", status: "completed" })).toMatchObject({ ok: true })
    expect(mock.state().booking.status).toBe("completed")
  })

  test.each([
    ["vehicle_calendar_days", { code: -502005, message: "database.getDocument:fail collection does not exist" }],
    ["vehicle_availability_blocks", new Error("database.getDocument:fail collection not found")],
    ["vehicle_availability_blocks", { errMsg: "database.getDocument:fail -502005" }]
  ])("读取集合 %s 失败 %j 不能按缺失文档继续释放", async (target, error) => {
    jest.spyOn(console, "error").mockImplementation(() => {})
    const mock = createDb({ readReceipt: (name, id, original) => {
      if (name === target) throw error
      return original
    } })
    const before = JSON.parse(JSON.stringify(mock.state()))
    const mod = await load(mock.db)
    expect(await mod.main({ id: "booking_1", status: "completed" })).toMatchObject({ ok: false, code: "INTERNAL_ERROR" })
    expect(mock.state()).toEqual(before)
  })

  test("事务中日记录明确不存在时跳过，绝不更新其他预约的区间", async () => {
    const mock = createDb({
      beforeTransaction: state => {
        delete state.days.day_2
        state.block.bookingId = "booking_2"
      },
      readReceipt: (name, id, original) => {
        if (id === "day_2") throw Object.assign(new Error("已移除"), { code: "DOCUMENT_NOT_FOUND" })
        return original
      }
    })
    const mod = await load(mock.db)
    expect(await mod.main({ id: "booking_1", status: "cancelled" })).toMatchObject({ ok: true })
    expect(mock.state().days).toEqual({})
    expect(mock.state().block).toEqual({ bookingId: "booking_2", status: "active" })
  })

  test.each(["cancelled", "completed"])("%s 与释放档期一起提交，重复操作不会再次写入", async (status) => {
    const mock = createDb()
    const mod = await load(mock.db)
    expect(await mod.main({ id: "booking_1", status })).toMatchObject({ ok: true, updated: true })
    expect(mock.state().booking.status).toBe(status)
    expect(mock.state().days).toEqual({})
    expect(mock.state().block.status).toBe(status === "completed" ? "completed" : "released")
    expect(await mod.main({ id: "booking_1", status })).toMatchObject({ ok: true, updated: false })
    expect(mock.db.runTransaction).toHaveBeenCalledTimes(1)
  })

  test("档期释放故障回滚预约状态，重试能够完成释放", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {})
    const mock = createDb({ failRelease: true })
    const mod = await load(mock.db)
    expect(await mod.main({ id: "booking_1", status: "cancelled" })).toMatchObject({ ok: false, code: "INTERNAL_ERROR" })
    expect(mock.state().booking.status).toBe("confirmed")
    expect(Object.keys(mock.state().days)).toHaveLength(2)
    mock.allowRelease()
    expect(await mod.main({ id: "booking_1", status: "cancelled" })).toMatchObject({ ok: true })
    expect(mock.state().days).toEqual({})
  })

  test("事务开始前交接确认失效时拒绝完成，并保留占用", async () => {
    const mock = createDb({ beforeTransaction: (state) => { state.booking.returnHandoverConfirmedAt = null } })
    const mod = await load(mock.db)
    expect(await mod.main({ id: "booking_1", status: "completed" })).toMatchObject({ ok: false, code: "HANDOVER_NOT_CONFIRMED" })
    expect(mock.state().booking.status).toBe("confirmed")
    expect(Object.keys(mock.state().days)).toHaveLength(2)
  })

  test("候选日已归属其他预约时不会误删", async () => {
    const mock = createDb({ beforeTransaction: (state) => { state.days.day_2.bookingId = "booking_2" } })
    const mod = await load(mock.db)
    expect(await mod.main({ id: "booking_1", status: "cancelled" })).toMatchObject({ ok: true })
    expect(mock.state().days).toEqual({ day_2: { bookingId: "booking_2" } })
  })

  test("查询候选日后重新同步了档期时拒绝结束，刷新重试会释放全部占用", async () => {
    let synchronized = false
    const mock = createDb({ beforeTransaction: (state) => {
      if (synchronized) return
      synchronized = true
      state.days.day_3 = { bookingId: "booking_1" }
      state.booking.calendarSyncVersion = 1
    } })
    const mod = await load(mock.db)
    expect(await mod.main({ id: "booking_1", status: "cancelled" })).toMatchObject({ ok: false, code: "STATUS_CONFLICT" })
    expect(mock.state().booking.status).toBe("confirmed")
    expect(mock.state().block.status).toBe("active")
    expect(Object.keys(mock.state().days)).toHaveLength(3)
    expect(await mod.main({ id: "booking_1", status: "cancelled" })).toMatchObject({ ok: true })
    expect(mock.state().days).toEqual({})
  })
})
