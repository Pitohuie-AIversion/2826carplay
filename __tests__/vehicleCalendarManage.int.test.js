jest.mock("wx-server-sdk")

function missing() {
  return Promise.reject(new Error("document not found"))
}

function createMockDb() {
  const days = new Map()
  const blocks = new Map()
  const rules = new Map()
  const vehicles = new Map(["vehicle_1", "vehicle_2"].map((id) => [id, { status: "idle", brandModel: "BMW M4", priceDay: 800 }]))
  const bookings = new Map([["booking_1", { vehicleId: "vehicle_1", vehicleName: "BMW M4", startDate: "2026-09-01", endDate: "2026-09-02", status: "confirmed" }]])
  const quotes = new Map()
  const maps = {
    vehicle_calendar_days: days, vehicle_availability_blocks: blocks, vehicle_price_rules: rules,
    vehicles, bookings, booking_quotes: quotes, app_configs: new Map()
  }
  const auditAdd = jest.fn().mockResolvedValue({ _id: "audit_1" })
  const analyticsAdd = jest.fn().mockResolvedValue({ _id: "analytics_1" })
  const operationCounts = []
  function stateDoc(map, id, operation = () => {}) {
    const api = {
      get: async () => { operation(id, false); return map.has(id) ? { data: { _id: id, ...map.get(id) } } : missing() },
      field: () => ({ get: api.get }),
      set: async ({ data }) => { operation(id, true); map.set(id, { ...data }); return { _id: id } },
      update: async ({ data }) => {
        operation(id, true)
        if (!map.has(id)) return missing()
        map.set(id, { ...map.get(id), ...data })
        return { stats: { updated: 1 } }
      },
      remove: async () => { operation(id, true); map.delete(id); return { stats: { removed: 1 } } }
    }
    return api
  }
  const db = {
    command: { in: values => ({ matches: key => values.includes(key) }) },
    serverDate: jest.fn(() => ({ __type: "serverDate" })),
    runTransaction: jest.fn(async (callback) => {
      // Model CloudBase doc-only transactions, a 100-operation limit, atomic writes,
      // and write conflicts. In particular two new price rules must share a guard write.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const originals = Object.fromEntries(Object.entries(maps).map(([name, map]) => [name, new Map(map)]))
        const working = Object.fromEntries(Object.entries(maps).map(([name, map]) => [name, new Map(map)]))
        const writes = new Map()
        let operations = 0
        const result = await callback({ collection: (name) => ({
          doc: (id) => stateDoc(working[name], id, (key, write) => {
            operations += 1
            if (operations > 100) throw new Error("transaction operation limit")
            if (write) writes.set(`${name}/${key}`, { name, id: key })
          })
        }) })
        operationCounts.push(operations)
        if (db.beforeTransactionCommit) await db.beforeTransactionCommit()
        const changed = [...writes.values()].some(({ name, id }) => JSON.stringify(originals[name].get(id)) !== JSON.stringify(maps[name].get(id)))
        if (changed) continue
        for (const { name, id } of writes.values()) {
          if (working[name].has(id)) maps[name].set(id, working[name].get(id))
          else maps[name].delete(id)
        }
        return result
      }
      throw new Error("transaction conflict")
    }),
    collection: jest.fn((name) => {
      if (name === "roles") {
        const chain = { where: () => chain, field: () => chain, limit: () => chain, get: async () => ({ data: [{ role: "admin" }] }) }
        return chain
      }
      if (maps[name]) return {
        doc: (id) => stateDoc(maps[name], id),
        where: (filter) => {
          if (name === "vehicle_calendar_days" && filter._id) {
            return { field: () => ({ limit: size => ({ get: async () => ({
              data: [...days.keys()].filter(key => filter._id.matches(key)).slice(0, size).map(_id => ({ _id }))
            }) }) }) }
          }
          let offset = 0
          let limit = 100
          const chain = {
            count: async () => ({ total: [...maps[name].values()].filter((value) => Object.entries(filter).every(([key, match]) => value[key] === match)).length }),
            field: () => chain, orderBy: () => chain,
            skip: (value) => { offset = value; return chain },
            limit: (value) => { limit = value; return chain },
            get: async () => {
              const data = [...maps[name].entries()].filter(([, value]) => Object.entries(filter).every(([key, match]) => value[key] === match)).sort(([a], [b]) => a.localeCompare(b)).slice(offset, offset + limit).map(([id, value]) => ({ _id: id, ...value }))
              if (name === "vehicle_price_rules" && db.afterRulePage) return db.afterRulePage({ data, offset })
              return { data }
            }
          }
          return chain
        }
      }
      if (name === "audit_logs") return { add: auditAdd }
      if (name === "analytics_events") return { add: analyticsAdd }
      if (name === "error_logs") return { add: jest.fn().mockResolvedValue({ _id: "error_1" }) }
      throw new Error(`Unexpected collection: ${name}`)
    })
  }
  return { db, days, blocks, rules, vehicles, bookings, quotes, auditAdd, analyticsAdd, operationCounts }
}

async function loadModule(db) {
  jest.resetModules()
  const cloud = require("wx-server-sdk")
  cloud.__reset()
  cloud.__setMockContext({ OPENID: "admin_1" })
  cloud.__setMockDb(db)
  let mod
  jest.isolateModules(() => { mod = require("../cloudfunctions/vehicleCalendarManage/index") })
  return mod
}

function seedOldPrices(mocks, count) {
  for (let i = 0; i < count; i++) {
    const day = new Date(Date.UTC(2010, 0, 1 + i)).toISOString().slice(0, 10)
    mocks.rules.set("a" + String(i).padStart(4, "0"), {
      vehicleId: "vehicle_1", status: "active", startDate: day, endDate: day,
      label: "历史价", dailyPrice: 999, version: 1, reason: "原价"
    })
  }
}

const today = "2027-01-01"
const special = { vehicleId: "vehicle_1", startDate: today, endDate: today, label: "今日价", dailyPrice: 1234, reason: "检验" }

describe("管理、公开档期与预约估价的价格规则一致性", () => {
  beforeEach(() => jest.useFakeTimers().setSystemTime(new Date("2026-12-31T16:05:00Z")))
  afterEach(() => jest.useRealTimers())

  test("三个可独立部署的函数采用相同的分页与回执检查", () => {
    const read = name => require("node:fs").readFileSync(require.resolve("../cloudfunctions/" + name + "/priceRuleScan"), "utf8")
    expect(read("vehiclePublicDetail")).toBe(read("vehicleCalendarManage"))
    expect(read("vehicleAvailabilityCheck")).toBe(read("vehicleCalendarManage"))
  })

  test.each(["vehiclePublicDetail", "vehicleAvailabilityCheck", "vehicleCalendarManage"])("第一页读完后释放历史价，不漏掉原第 101 条今日价 (%s)", async name => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    seedOldPrices(mocks, 100)
    mocks.rules.set("z-special", { ...special, status: "active", version: 1 })
    let released
    mocks.db.afterRulePage = async ({ data }) => {
      mocks.db.afterRulePage = null
      released = await mod.main({ action: "releasePriceRule", id: "a0000", expectedVersion: 1, reason: "已过期" })
      return { data }
    }
    let reader
    jest.isolateModules(() => { reader = require("../cloudfunctions/" + name) })
    const result = await reader.main({ ...special, action: "createPriceRule", id: special.vehicleId, includeCalendar: true })
    expect(released).toMatchObject({ ok: true })
    if (name === "vehiclePublicDetail") expect(result.calendar[0]).toMatchObject({ date: today, dailyRate: 1234, special: true })
    else if (name === "vehicleAvailabilityCheck") expect(result.priceSummary.estimatedTotal).toBe(1234)
    else expect(result).toMatchObject({ ok: false, code: "PRICE_RULE_CONFLICT" })
  })

  test.each(["vehiclePublicDetail", "vehicleAvailabilityCheck"])("连续变更时有界停止且不报基础低价 (%s)", async name => {
    const mocks = createMockDb()
    await loadModule(mocks.db)
    seedOldPrices(mocks, 101)
    let pageCount = 0
    mocks.db.afterRulePage = ({ data, offset }) => {
      if (++pageCount > 5) throw new Error("Too many pages")
      if (offset) {
        const vehicle = mocks.vehicles.get("vehicle_1")
        vehicle.priceRuleVersion = (vehicle.priceRuleVersion || 0) + 1
      }
      return { data }
    }
    let reader
    jest.isolateModules(() => { reader = require("../cloudfunctions/" + name) })
    const result = await reader.main({ ...special, id: special.vehicleId, includeCalendar: true })
    expect(pageCount).toBeLessThanOrEqual(5)
    if (name === "vehiclePublicDetail") expect(result).toMatchObject({ ok: true, calendar: null })
    else {
      expect(result).toMatchObject({ ok: false, code: "PRICE_RULES_INCOMPLETE" })
      expect(result).not.toHaveProperty("priceSummary")
    }
  })

  test.each([{ success: false, data: [] }, { data: null }, { data: [{ _id: "bad", startDate: "2025-02-29" }] }])("规则候选读取异常不能覆盖已有价格 (case %#)", async receipt => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    mocks.rules.set("existing", { ...special, status: "active" })
    mocks.db.afterRulePage = () => receipt
    expect(await mod.main({ ...special, action: "createPriceRule" })).toMatchObject({ ok: false })
    expect(mocks.rules.size).toBe(1)
    expect(mocks.auditAdd).not.toHaveBeenCalled()
  })

  test("第 2000 条可保存和重放，可原车编辑，但拒绝新增和从其他车迁入", async () => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    seedOldPrices(mocks, 1999)
    const create = { ...special, action: "createPriceRule", requestId: "rule_limit_replay" }
    const created = await mod.main(create)
    expect(created.ok).toBe(true)
    expect(await mod.main(create)).toMatchObject({ ok: true, duplicate: true })
    const edit = { ...special, action: "updatePriceRule", id: created.ruleId, expectedVersion: 1, dailyPrice: 1567 }
    expect(await mod.main(edit)).toMatchObject({ ok: true })
    const next = { ...special, startDate: "2099-03-01", endDate: "2099-03-01" }
    expect(await mod.main({ ...next, action: "createPriceRule" })).toMatchObject({ code: "PRICE_RULE_LIMIT" })
    mocks.rules.set("other", { ...next, vehicleId: "vehicle_2", version: 1, status: "active" })
    expect(await mod.main({ ...next, action: "updatePriceRule", id: "other", expectedVersion: 1 })).toMatchObject({ code: "PRICE_RULE_LIMIT" })
    expect(mocks.rules.get("other").vehicleId).toBe("vehicle_2")
    expect(mocks.vehicles.get("vehicle_1").priceRuleVersion).toBe(2)
    expect(mocks.auditAdd).toHaveBeenCalledTimes(2)
  })
})

function mockCalendarDayReads(db, readDay) {
  const runTransaction = db.runTransaction.getMockImplementation()
  db.runTransaction.mockImplementation((callback) => runTransaction((transaction) => callback({
    collection: (name) => {
      const collection = transaction.collection(name)
      if (name !== "vehicle_calendar_days") return collection
      return { doc: (id) => {
        const doc = { ...collection.doc(id), get: async () => readDay(id) }
        doc.field = () => doc
        return doc
      } }
    }
  })))
}

function controlCalendarMutationFailure(db, { method, firstId, failureId, delayedId }) {
  const runTransaction = db.runTransaction.getMockImplementation()
  const deferred = () => {
    let resolve
    const promise = new Promise((done) => { resolve = done })
    return { promise, resolve }
  }
  const firstCompleted = deferred()
  const failureStarted = deferred()
  const fail = deferred()
  const delayed = deferred()
  const pending = []
  const completed = []
  const ended = []
  db.runTransaction.mockImplementation((callback) => {
    const active = new Set()
    let closed = false
    return runTransaction((transaction) => callback({ collection: (name) => {
      const collection = transaction.collection(name)
      if (name !== "vehicle_calendar_days") return collection
      return { doc: (id) => {
        const doc = collection.doc(id)
        const observe = (operation, invoke) => {
          const request = { id, operation }
          const promise = (async () => {
            active.add(request)
            try {
              if (operation === method && id === failureId) {
                failureStarted.resolve()
                await fail.promise
                throw new Error("injected calendar mutation failure")
              }
              if (operation === method && id === delayedId) await delayed.promise
              const result = await invoke()
              completed.push({ ...request, afterTransactionEnd: closed })
              if (operation === method && id === firstId) firstCompleted.resolve()
              return result
            } finally {
              active.delete(request)
            }
          })()
          pending.push(promise)
          return promise
        }
        return {
          ...doc,
          set: (input) => observe("set", () => doc.set(input)),
          remove: () => observe("remove", () => doc.remove())
        }
      } }
    } })).finally(() => {
      closed = true
      ended.push({ pending: [...active] })
    })
  })
  return {
    completed,
    ended,
    ready: Promise.all([firstCompleted.promise, failureStarted.promise]),
    fail: fail.resolve,
    drain: async () => {
      delayed.resolve()
      await Promise.allSettled(pending)
      db.runTransaction.mockImplementation(runTransaction)
    }
  }
}

describe("cloudfunctions/vehicleCalendarManage integration", () => {
  test.each(["updateBlock", "releaseBlock"])("%s 部分日期写入失败完整回滚，事务结束后无遗留请求且重试成功", async (action) => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    jest.spyOn(console, "error").mockImplementation(() => {})
    const base = { vehicleId: "vehicle_1", kind: "hold", startDate: "2099-08-01", endDate: "2099-08-03", reason: "原档期" }
    const created = await mod.main({ action: "createBlock", ...base })
    expect(created.ok).toBe(true)
    const originalBlock = { ...mocks.blocks.get(created.blockId) }
    const originalDays = [...mocks.days.entries()]
    mocks.auditAdd.mockClear()
    const isUpdate = action === "updateBlock"
    const dates = isUpdate ? ["2099-08-04", "2099-08-05", "2099-08-06"] : ["2099-08-01", "2099-08-02", "2099-08-03"]
    const ids = dates.map((date) => mod._test.dayDocumentId(base.vehicleId, date))
    const control = controlCalendarMutationFailure(mocks.db, {
      method: isUpdate ? "set" : "remove", firstId: ids[0], failureId: ids[1], delayedId: ids[2]
    })
    const input = {
      ...base, action, id: created.blockId, expectedVersion: 1,
      startDate: dates[0], endDate: dates[2], reason: "调整档期"
    }
    const request = mod.main(input)
    await control.ready
    if (isUpdate) {
      // The update has already staged deletion of every old day and one new day.
      expect(control.completed.filter((entry) => entry.operation === "remove")).toHaveLength(3)
    }
    control.fail()
    const failed = await request
    await control.drain()

    expect(failed).toMatchObject({ ok: false, code: "INTERNAL_ERROR" })
    expect(mocks.blocks.get(created.blockId)).toEqual(originalBlock)
    expect([...mocks.days.entries()]).toEqual(originalDays)
    expect(mocks.auditAdd).not.toHaveBeenCalled()
    expect(control.ended).toEqual([{ pending: [] }])
    expect(control.completed.some((entry) => entry.afterTransactionEnd)).toBe(false)

    expect(await mod.main(input)).toMatchObject({ ok: true, blockId: created.blockId })
    expect(mocks.blocks.get(created.blockId)).toMatchObject({ version: 2, status: isUpdate ? "active" : "released" })
    expect([...mocks.days.keys()].sort()).toEqual(isUpdate ? ids.slice().sort() : [])
    expect(mocks.auditAdd).toHaveBeenCalledTimes(1)
  })

  test.each([
    { code: "DATABASE_COLLECTION_NOT_EXIST", message: "collection not exist" },
    { errCode: -502005, errMsg: "database collection not exists | Db or Table not exist" },
    { message: "document.get:fail collection not found" }
  ])("日历集合读取失败 %p 时不能创建或假报释放成功", async (error) => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    const input = { vehicleId: "vehicle_1", kind: "hold", startDate: "2099-08-01", endDate: "2099-08-02", reason: "核对" }
    const created = await mod.main({ action: "createBlock", ...input })
    expect(created.ok).toBe(true)
    const savedBlock = { ...mocks.blocks.get(created.blockId) }
    const savedDays = [...mocks.days.entries()]
    mocks.auditAdd.mockClear()
    mockCalendarDayReads(mocks.db, () => { throw error })
    expect(await mod.main({ action: "createBlock", ...input, vehicleId: "vehicle_2" })).toMatchObject({ ok: false, code: "INTERNAL_ERROR" })
    expect(await mod.main({ action: "releaseBlock", id: created.blockId, expectedVersion: 1, reason: "取消" })).toMatchObject({ ok: false, code: "INTERNAL_ERROR" })
    expect(mocks.blocks.size).toBe(1)
    expect(mocks.blocks.get(created.blockId)).toEqual(savedBlock)
    expect([...mocks.days.entries()]).toEqual(savedDays)
    expect(mocks.auditAdd).not.toHaveBeenCalled()
  })

  test.each([{ code: "DOCUMENT_NOT_FOUND" }, { errCode: "DATABASE_DOCUMENT_NOT_EXIST" }])("明确缺文档 %p 仍允许创建新的日历占用", async (error) => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    mockCalendarDayReads(mocks.db, () => { throw error })
    expect(await mod.main({ action: "createBlock", vehicleId: "vehicle_1", kind: "hold", startDate: "2099-08-01", endDate: "2099-08-02", reason: "核对" })).toMatchObject({ ok: true })
    expect(mocks.blocks.size).toBe(1)
    expect(mocks.days.size).toBe(2)
  })

  test.each([true, false, [1200], [0], [], {}])("价格非法类型 %p 在新建和更新事务前均拒绝", async (dailyPrice) => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    const input = { vehicleId: "vehicle_1", label: "特殊价", startDate: "2099-08-01", endDate: "2099-08-02", dailyPrice: 800, reason: "核对" }
    mocks.rules.set("existing", { ...input, status: "active", version: 1 })
    const saved = { ...mocks.rules.get("existing") }
    for (const action of ["createPriceRule", "updatePriceRule"]) {
      expect(await mod.main({ ...input, action, vehicleId: action === "createPriceRule" ? "vehicle_2" : "vehicle_1", id: "existing", expectedVersion: 1, dailyPrice })).toMatchObject({ ok: false, code: "VALIDATION_ERROR" })
    }
    expect(mocks.db.runTransaction).not.toHaveBeenCalled()
    expect(mocks.rules.size).toBe(1)
    expect(mocks.rules.get("existing")).toEqual(saved)
    expect(mocks.vehicles.get("vehicle_1")).not.toHaveProperty("priceRuleVersion")
    expect(mocks.auditAdd).not.toHaveBeenCalled()
    let availability
    jest.isolateModules(() => { availability = require("../cloudfunctions/vehicleAvailabilityCheck/index") })
    expect(await availability.main({ vehicleId: "vehicle_1", startDate: "2099-08-01", endDate: "2099-08-02" })).toMatchObject({
      ok: true, available: true, priceSummary: { estimatedTotal: 1600, estimatedTotalText: "￥1600" }
    })
  })

  test.each([-1, 100000, 1.5, "1.5", "invalid", NaN, Infinity])("价格非法数值 %p 继续在事务前拒绝", async (dailyPrice) => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    expect(await mod.main({ action: "createPriceRule", vehicleId: "vehicle_1", label: "特殊价", startDate: "2099-08-01", endDate: "2099-08-02", dailyPrice, reason: "核对" })).toMatchObject({ ok: false, code: "VALIDATION_ERROR" })
    expect(mocks.db.runTransaction).not.toHaveBeenCalled()
    expect(mocks.rules.size).toBe(0)
  })

  test.each([0, " 0 ", 99999, "99999", " 1200 "])("合法价格 %p 保存后客户估价保持真实数值", async (dailyPrice) => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    const created = await mod.main({ action: "createPriceRule", vehicleId: "vehicle_1", label: "特殊价", startDate: "2099-08-01", endDate: "2099-08-02", dailyPrice, reason: "核对" })
    const numericPrice = Number(dailyPrice)
    expect(created).toMatchObject({ ok: true, dailyPrice: numericPrice })
    expect(mocks.rules.get(created.ruleId).dailyPrice).toBe(numericPrice)
    let availability
    jest.isolateModules(() => { availability = require("../cloudfunctions/vehicleAvailabilityCheck/index") })
    const result = await availability.main({ vehicleId: "vehicle_1", startDate: "2099-08-01", endDate: "2099-08-02" })
    expect(result).toMatchObject({ ok: true, available: true, priceSummary: {
      estimatedTotal: numericPrice * 2,
      estimatedTotalText: numericPrice > 0 ? `￥${numericPrice * 2}` : "待顾问报价",
      specialDayCount: 2
    } })
    expect(result.priceSummary.daily.map((item) => item.dailyRate)).toEqual([numericPrice, numericPrice])
  })

  test.each(["Block", "PriceRule"])("新建%s已落库但响应丢失，重试返回原记录且释放后不重建", async (type) => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    const input = { action: `create${type}`, requestId: "calendar_retry_123456", vehicleId: "vehicle_1", kind: "hold", label: "国庆价", dailyPrice: 1000, startDate: "2026-10-01", endDate: "2026-10-02", reason: "已核对" }
    const first = await mod.main(input)
    const idKey = type === "Block" ? "blockId" : "ruleId"
    const records = type === "Block" ? mocks.blocks : mocks.rules
    const saved = JSON.parse(JSON.stringify(records.get(first[idKey])))
    expect(await mod.main({ ...input, reason: " 已核对 " })).toMatchObject({ ok: true, duplicate: true, [idKey]: first[idKey] })
    expect(records.size).toBe(1)
    expect(records.get(first[idKey])).toEqual(saved)
    expect(mocks.auditAdd).toHaveBeenCalledTimes(1)
    expect(await mod.main({ ...input, reason: "另一份内容" })).toMatchObject({ ok: false, code: "IDEMPOTENCY_CONFLICT" })
    expect(await mod.main({ action: `release${type}`, id: first[idKey], expectedVersion: 1, reason: "释放原记录" })).toMatchObject({ ok: true })
    const replacement = await mod.main({ ...input, requestId: "calendar_replacement_123" })
    expect(replacement.ok).toBe(true)
    expect(replacement[idKey]).not.toBe(first[idKey])
    const auditCount = mocks.auditAdd.mock.calls.length
    mocks.vehicles.delete("vehicle_1")
    expect(await mod.main(input)).toMatchObject({ ok: true, duplicate: true, [idKey]: first[idKey], status: "released" })
    expect(records.size).toBe(2)
    expect(records.get(first[idKey]).status).toBe("released")
    expect(records.get(replacement[idKey]).status).toBe("active")
    expect(mocks.auditAdd).toHaveBeenCalledTimes(auditCount)
  })

  test.each(["Block", "PriceRule"])("同一新建%s请求并发只落一条，事务重试识别已提交请求", async (type) => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    const input = { action: `create${type}`, requestId: "calendar_parallel_123", vehicleId: "vehicle_1", kind: "hold", label: "假期价", dailyPrice: 1000, startDate: "2026-10-01", endDate: "2026-10-02", reason: "核对" }
    const results = await Promise.all([mod.main(input), mod.main(input)])
    expect(results.every((result) => result.ok)).toBe(true)
    expect(results.filter((result) => result.duplicate)).toHaveLength(1)
    const idKey = type === "Block" ? "blockId" : "ruleId"
    expect(results[0][idKey]).toBe(results[1][idKey])
    expect(type === "Block" ? mocks.blocks.size : mocks.rules.size).toBe(1)
    expect(mocks.auditAdd).toHaveBeenCalledTimes(1)
  })

  test.each(["Block", "PriceRule"])("%s 编辑基线阻止旧修改和旧释放，同内容超时重试不重复写入", async (type) => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    const base = { vehicleId: "vehicle_1", kind: "hold", label: "原价格", dailyPrice: 800, startDate: "2026-10-01", endDate: "2026-10-02", reason: "初始维护" }
    const created = await mod.main({ action: `create${type}`, ...base })
    const id = type === "Block" ? created.blockId : created.ruleId
    const records = type === "Block" ? mocks.blocks : mocks.rules
    const updated = { action: `update${type}`, ...base, id, expectedVersion: 1, endDate: "2026-10-03", dailyPrice: 900, reason: "最新调整" }
    expect(await mod.main(updated)).toMatchObject({ ok: true })
    const saved = JSON.parse(JSON.stringify(records.get(id)))
    expect(saved.version).toBe(2)
    expect(await mod.main(updated)).toMatchObject({ ok: true, duplicate: true, version: 2 })
    expect(records.get(id)).toEqual(saved)
    expect(await mod.main({ ...updated, endDate: "2026-10-04", reason: "过期草稿" })).toMatchObject({ ok: false, code: "CALENDAR_VERSION_CONFLICT" })
    expect(await mod.main({ action: `release${type}`, id, expectedVersion: 1, reason: "旧页面释放" })).toMatchObject({ ok: false, code: "CALENDAR_VERSION_CONFLICT" })
    expect(records.get(id)).toEqual(saved)
    expect(await mod.main({ action: `release${type}`, id, expectedVersion: 2, reason: "已核对释放" })).toMatchObject({ ok: true })
    expect(await mod.main({ action: `release${type}`, id, expectedVersion: 2, reason: "已核对释放" })).toMatchObject({ ok: true, duplicate: true })
    expect(records.get(id).version).toBe(3)
  })

  test("历史无版本记录按版本1读取，缺基线不能覆盖修改", async () => {
    const mocks = createMockDb()
    mocks.rules.set("legacy", { vehicleId: "vehicle_1", status: "active", label: "原价", startDate: "2026-10-01", endDate: "2026-10-02", dailyPrice: 800, reason: "原说明" })
    const mod = await loadModule(mocks.db)
    const input = { action: "updatePriceRule", id: "legacy", vehicleId: "vehicle_1", label: "新价", startDate: "2026-10-01", endDate: "2026-10-02", dailyPrice: 900, reason: "新说明" }
    expect(await mod.main(input)).toMatchObject({ ok: false, code: "CALENDAR_VERSION_CONFLICT" })
    expect(await mod.main({ ...input, expectedVersion: 1 })).toMatchObject({ ok: true })
    expect(mocks.rules.get("legacy").version).toBe(2)
  })

  test("人工区间按日加锁，同车重叠操作在事务内被拒绝", async () => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    const first = await mod.main({
      action: "createBlock",
      vehicleId: "vehicle_1",
      kind: "maintenance",
      startDate: "2026-08-10",
      endDate: "2026-08-12",
      reason: "定期保养"
    })
    const conflict = await mod.main({
      action: "createBlock",
      vehicleId: "vehicle_1",
      kind: "hold",
      startDate: "2026-08-12",
      endDate: "2026-08-13",
      reason: "线下保留"
    })
    expect(first).toMatchObject({ ok: true, action: "createBlock" })
    expect(mocks.days.size).toBe(3)
    expect(conflict).toMatchObject({ ok: false, code: "AVAILABILITY_CONFLICT" })
    expect(mocks.auditAdd).toHaveBeenCalledTimes(1)
  })

  test("特殊日期价格必须带原因并保留版本", async () => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    const invalid = await mod.main({ action: "createPriceRule", vehicleId: "vehicle_1", label: "国庆", startDate: "2026-10-01", endDate: "2026-10-03", dailyPrice: 1200 })
    const created = await mod.main({ action: "createPriceRule", vehicleId: "vehicle_1", label: "国庆", startDate: "2026-10-01", endDate: "2026-10-03", dailyPrice: 1200, reason: "节假日明确价" })
    expect(invalid.code).toBe("VALIDATION_ERROR")
    expect(created).toMatchObject({ ok: true, dailyPrice: 1200 })
    expect([...mocks.rules.values()][0]).toMatchObject({ label: "国庆", dailyPrice: 1200, status: "active", version: 1 })
  })

  test("历史已确认预约可通过管理入口事务同步按日占用", async () => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    const res = await mod.main({ action: "syncBookingOccupancy", id: "booking_1" })
    expect(res).toMatchObject({ ok: true, syncedBookingId: "booking_1", kind: "booking" })
    expect(mocks.days.size).toBe(2)
    expect([...mocks.days.values()].every((item) => item.bookingId === "booking_1")).toBe(true)
  })

  test("调整和释放按区间读取日文档，不删除其他档期占用", async () => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    const payload = { vehicleId: "vehicle_1", kind: "hold", startDate: "2026-08-10", endDate: "2026-08-12", reason: "人工保留" }
    const created = await mod.main({ action: "createBlock", ...payload, requestId: "calendar_create_boundary_123" })
    const moved = await mod.main({ action: "updateBlock", ...payload, id: created.blockId, expectedVersion: 1, startDate: "2026-08-11", endDate: "2026-08-13" })
    expect(moved.ok).toBe(true)
    expect([...mocks.days.values()].map((day) => day.date).sort()).toEqual(["2026-08-11", "2026-08-12", "2026-08-13"])
    const foreignId = mod._test.dayDocumentId("vehicle_1", "2026-08-12")
    mocks.days.set(foreignId, { ...mocks.days.get(foreignId), blockId: "another_block" })
    expect(await mod.main({ action: "releaseBlock", id: created.blockId, expectedVersion: 2, reason: "取消保留" })).toMatchObject({ ok: true })
    expect(mocks.days.size).toBe(1)
    expect(mocks.days.get(foreignId).blockId).toBe("another_block")
    expect(mocks.blocks.get(created.blockId).status).toBe("released")
  })

  test("预约占用不可从人工区间入口修改或释放", async () => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    const synced = await mod.main({ action: "syncBookingOccupancy", id: "booking_1" })
    const released = await mod.main({ action: "releaseBlock", id: synced.blockId, reason: "人工释放" })
    const updated = await mod.main({ action: "updateBlock", id: synced.blockId, vehicleId: "vehicle_1", kind: "hold", startDate: "2026-09-02", endDate: "2026-09-03", reason: "人工调整" })
    expect(released.code).toBe("BOOKING_BLOCK_PROTECTED")
    expect(updated.code).toBe("BOOKING_BLOCK_PROTECTED")
    expect(mocks.days.size).toBe(2)
    expect([...mocks.days.values()].every((day) => day.bookingId === "booking_1")).toBe(true)
  })

  test("47天占用可以创建并调整一天，48天拒绝且旧长区间不会部分释放", async () => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    const payload = { vehicleId: "vehicle_1", kind: "hold", startDate: "2026-01-01", endDate: "2026-02-16", reason: "保留" }
    const created = await mod.main({ action: "createBlock", ...payload, requestId: "calendar_full_range_123" })
    expect(created.ok).toBe(true)
    expect(mocks.days.size).toBe(47)
    expect(mocks.operationCounts[0]).toBe(97)
    expect(await mod.main({ action: "updateBlock", ...payload, id: created.blockId, expectedVersion: 1, startDate: "2026-01-02", endDate: "2026-02-17" })).toMatchObject({ ok: true })
    expect(await mod.main({ action: "createBlock", ...payload, vehicleId: "vehicle_2", endDate: "2026-02-17" })).toMatchObject({ ok: false, code: "VALIDATION_ERROR" })
    expect(await mod.main({ action: "updateBlock", ...payload, id: created.blockId, expectedVersion: 2, startDate: "2026-04-01", endDate: "2026-05-17" })).toMatchObject({ ok: false, code: "OCCUPANCY_RANGE_TOO_LARGE" })
    mocks.blocks.set("legacy", { ...payload, startDate: "2026-04-01", endDate: "2026-05-20", status: "active" })
    const legacyDay = mod._test.dayDocumentId("vehicle_1", "2026-04-01")
    mocks.days.set(legacyDay, { blockId: "legacy" })
    expect(await mod.main({ action: "releaseBlock", id: "legacy", expectedVersion: 1, reason: "取消" })).toMatchObject({ ok: false, code: "OCCUPANCY_RANGE_TOO_LARGE" })
    expect(mocks.blocks.get("legacy").status).toBe("active")
    expect(mocks.days.has(legacyDay)).toBe(true)
    expect(Math.max(...mocks.operationCounts)).toBeLessThanOrEqual(100)
  })

  test("预约占用同步同样遵循47天边界", async () => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    mocks.bookings.set("booking_1", { ...mocks.bookings.get("booking_1"), startDate: "2026-01-01", endDate: "2026-02-17" })
    expect(await mod.main({ action: "syncBookingOccupancy", id: "booking_1" })).toMatchObject({ ok: false, code: "BOOKING_DATES_INVALID" })
    expect(mocks.days.size).toBe(0)
    mocks.bookings.get("booking_1").endDate = "2026-02-16"
    expect(await mod.main({ action: "syncBookingOccupancy", id: "booking_1" })).toMatchObject({ ok: true })
    expect(mocks.days.size).toBe(47)
    expect(Math.max(...mocks.operationCounts)).toBeLessThanOrEqual(100)
  })

  test("取消与首次同步占用竞争时，旧confirmed快照不能在取消后补建占用", async () => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    mocks.db.beforeTransactionCommit = async () => {
      mocks.db.beforeTransactionCommit = null
      mocks.bookings.set("booking_1", { ...mocks.bookings.get("booking_1"), status: "cancelled" })
    }
    expect(await mod.main({ action: "syncBookingOccupancy", id: "booking_1" })).toMatchObject({ ok: false, code: "STATUS_NOT_ALLOWED" })
    expect(mocks.days.size).toBe(0)
    expect(mocks.blocks.size).toBe(0)
    expect(mocks.bookings.get("booking_1").status).toBe("cancelled")
  })

  test("并发新建重叠价格只有一个成功，车辆版本使后到请求重新检查", async () => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    const payload = { action: "createPriceRule", vehicleId: "vehicle_1", label: "假日", startDate: "2026-10-01", endDate: "2026-10-03", dailyPrice: 1000, reason: "假日价" }
    const results = await Promise.all([mod.main(payload), mod.main({ ...payload, dailyPrice: 2000 })])
    expect(results.filter((result) => result.ok)).toHaveLength(1)
    expect(results.filter((result) => result.code === "PRICE_RULE_CONFLICT")).toHaveLength(1)
    expect(mocks.rules.size).toBe(1)
    expect(mocks.vehicles.get("vehicle_1").priceRuleVersion).toBe(1)
  })

  test("调换车辆和停用价格规则也推进共享版本，停用后可创建新规则", async () => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    const payload = { vehicleId: "vehicle_1", label: "假日", startDate: "2026-10-01", endDate: "2026-10-03", dailyPrice: 1000, reason: "假日价" }
    const created = await mod.main({ action: "createPriceRule", ...payload })
    expect(await mod.main({ action: "updatePriceRule", ...payload, id: created.ruleId, expectedVersion: 1, vehicleId: "vehicle_2" })).toMatchObject({ ok: true })
    expect(mocks.vehicles.get("vehicle_1").priceRuleVersion).toBe(2)
    expect(mocks.vehicles.get("vehicle_2").priceRuleVersion).toBe(1)
    expect(await mod.main({ action: "releasePriceRule", id: created.ruleId, expectedVersion: 2, reason: "停用" })).toMatchObject({ ok: true })
    expect(mocks.vehicles.get("vehicle_2").priceRuleVersion).toBe(2)
    expect(await mod.main({ action: "createPriceRule", ...payload, vehicleId: "vehicle_2" })).toMatchObject({ ok: true })
  })

  test("超过200条价格规则仍检查全部候选且90天价格区间可保存", async () => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    for (let i = 0; i < 205; i += 1) mocks.rules.set(`old_${i}`, { vehicleId: "vehicle_1", status: "active", startDate: "2025-01-01", endDate: "2025-01-01" })
    mocks.rules.set("z_conflict", { vehicleId: "vehicle_1", status: "active", startDate: "2026-01-10", endDate: "2026-01-10" })
    const payload = { action: "createPriceRule", vehicleId: "vehicle_1", label: "长租价", startDate: "2026-01-01", endDate: "2026-03-31", dailyPrice: 0, reason: "活动价" }
    expect(await mod.main(payload)).toMatchObject({ ok: false, code: "PRICE_RULE_CONFLICT" })
    expect(await mod.main({ ...payload, vehicleId: "vehicle_2" })).toMatchObject({ ok: true, dailyPrice: 0 })
  })

  test.each(["", " ", null, undefined])("空每日价格 %p 不会保存成免费", async (dailyPrice) => {
    const mocks = createMockDb()
    const mod = await loadModule(mocks.db)
    expect(await mod.main({ action: "createPriceRule", vehicleId: "vehicle_1", label: "假日", startDate: "2026-10-01", endDate: "2026-10-03", dailyPrice, reason: "调整" })).toMatchObject({ ok: false, code: "VALIDATION_ERROR" })
    expect(mocks.rules.size).toBe(0)
  })
})

// Each handler captures its own mocked runtime identity. All handlers share the
// same transactional documents, so this exercises the actual day-key protocol.
function handlerFor(db, openid, load) {
  jest.resetModules()
  const cloud = require("wx-server-sdk")
  cloud.__reset()
  cloud.__setMockContext({ OPENID: openid })
  cloud.__setMockDb(db)
  return load().main
}

describe("跨云函数 47 天档期、公开日历与确认归因", () => {
  const range = { vehicleId: "vehicle_1", startDate: "2099-08-01", endDate: "2099-09-16" }
  beforeEach(() => jest.spyOn(Date, "now").mockReturnValue(Date.parse("2099-08-01T03:00:00Z")))
  afterEach(() => jest.restoreAllMocks())

  test.each(["owner", "advisor"])("%s 先提交时另一方回滚，释放后公开日历恢复", async first => {
    const { db, days, bookings, quotes, blocks, analyticsAdd, operationCounts } = createMockDb()
    bookings.set("booking_1", {
      ...range, status: "quoted", latestQuoteId: "quote_1", openid: "owner",
      attribution: { contentId: "guide_1", scene: "weekend_trip", channel: "wechat_share" }
    })
    quotes.set("quote_1", { bookingId: "booking_1", status: "sent", version: 2, validUntil: "2099-08-03" })
    const manage = handlerFor(db, "advisor", () => require("../cloudfunctions/vehicleCalendarManage"))
    const respond = handlerFor(db, "owner", () => require("../cloudfunctions/bookingQuoteRespond"))
    const detail = handlerFor(db, "owner", () => require("../cloudfunctions/vehiclePublicDetail"))
    const finish = handlerFor(db, "advisor", () => require("../cloudfunctions/bookingUpdateStatus"))
    const cancel = handlerFor(db, "owner", () => require("../cloudfunctions/bookingCancel"))
    const confirm = () => respond({ action: "confirm", bookingId: "booking_1", quoteId: "quote_1" })
    const reserve = () => manage({
      ...range, action: "createBlock", kind: "hold", reason: "人工保留", requestId: "race_hold_vehicle_1"
    })
    const checkPublicCalendar = async occupied => {
      const result = await detail({ id: range.vehicleId, includeCalendar: true })
      expect(result.calendar).toHaveLength(47)
      expect(result.calendar[0].date).toBe(range.startDate)
      expect(result.calendar[46].date).toBe(range.endDate)
      for (const day of result.calendar) {
        expect(day).toEqual({ date: expect.any(String), occupied, dailyRate: 800, special: false })
      }
    }

    await checkPublicCalendar(false)
    // Interleave two transactions after the outer one has staged all 47 writes.
    // Its commit must conflict and the retry must see the inner transaction.
    let committed
    db.beforeTransactionCommit = async () => {
      db.beforeTransactionCommit = null
      committed = await (first === "owner" ? confirm() : reserve())
    }
    const rejected = await (first === "owner" ? reserve() : confirm())
    expect(committed.ok).toBe(true)
    expect(rejected).toMatchObject({ ok: false, code: "AVAILABILITY_CONFLICT" })
    expect(operationCounts.slice(0, 2)).toEqual(first === "owner" ? [97, 100] : [100, 97])
    expect(days.size).toBe(47)
    expect(blocks.size).toBe(1)
    const [blockId] = blocks.keys()
    const bookingId = first === "owner" ? "booking_1" : ""
    for (const day of days.values()) expect(day).toMatchObject({ blockId, bookingId })
    await checkPublicCalendar(true)
    if (first === "advisor") {
      expect(bookings.get("booking_1").status).toBe("quoted")
      expect(quotes.get("quote_1").status).toBe("sent")
      expect(analyticsAdd).not.toHaveBeenCalled()
      expect(await manage({ action: "releaseBlock", id: blockId, expectedVersion: 1, reason: "释放" }))
        .toMatchObject({ ok: true })
      expect(days.size).toBe(0)
      await checkPublicCalendar(false)
      expect(await confirm()).toMatchObject({ ok: true, updated: true })
    }
    expect(bookings.get("booking_1").status).toBe("confirmed")
    expect(quotes.get("quote_1").status).toBe("confirmed")
    expect(await confirm()).toMatchObject({ ok: true, updated: false })
    expect(analyticsAdd).toHaveBeenCalledTimes(1)
    expect(analyticsAdd.mock.calls[0][0].data).toEqual({
      eventType: "content_booking_confirmed", contentId: "guide_1", vehicleId: range.vehicleId,
      scene: "weekend_trip", channel: "wechat_share", createdAt: expect.anything()
    })
    if (first === "owner") {
      expect(await cancel({ id: "booking_1" })).toMatchObject({ ok: true, status: "cancelled" })
    } else {
      const complete = () => finish({ id: "booking_1", status: "completed" })
      expect(await complete()).toMatchObject({ ok: false, code: "HANDOVER_NOT_CONFIRMED" })
      expect(days.size).toBe(47)
      bookings.set("booking_1", {
        ...bookings.get("booking_1"), latestPickupHandoverId: "pickup", latestReturnHandoverId: "return",
        pickupHandoverConfirmedAt: "2099-08-01", returnHandoverConfirmedAt: "2099-09-16"
      })
      expect(await complete()).toMatchObject({ ok: true, status: "completed" })
    }
    expect(days.size).toBe(0)
    expect([...blocks.values()].some(block => block.status === "active")).toBe(false)
    expect(Math.max(...operationCounts)).toBe(100)
    await checkPublicCalendar(false)
  })

  test.each([
    ["集合缺失", () => { throw Object.assign(new Error("collection not found"), { errCode: -502005 }) }],
    ["无回执", () => undefined],
    ["无 data", () => ({})],
    ["失败回执", () => ({ data: null, errCode: -502005 })],
    ["文档类型异常", () => ({ data: [] })],
    ["文档不匹配", () => ({ data: { _id: "unexpected_day" } })]
  ])("%s 时顾问保留和客户确认均不得写入日锁或改变报价", async (_, readDay) => {
    jest.spyOn(console, "error").mockImplementation(() => {})
    const { db, days, bookings, quotes, blocks, analyticsAdd, auditAdd } = createMockDb()
    bookings.set("booking_1", { ...range, status: "quoted", latestQuoteId: "quote_1", openid: "owner" })
    quotes.set("quote_1", { bookingId: "booking_1", status: "sent", version: 2, validUntil: "2099-08-03" })
    mockCalendarDayReads(db, readDay)
    const manage = handlerFor(db, "advisor", () => require("../cloudfunctions/vehicleCalendarManage"))
    const respond = handlerFor(db, "owner", () => require("../cloudfunctions/bookingQuoteRespond"))
    expect(await manage({ ...range, action: "createBlock", kind: "hold", reason: "人工保留" }))
      .toMatchObject({ ok: false, code: "INTERNAL_ERROR" })
    expect(await respond({ action: "confirm", bookingId: "booking_1", quoteId: "quote_1" }))
      .toMatchObject({ ok: false, code: "INTERNAL_ERROR" })
    expect(days.size).toBe(0)
    expect(blocks.size).toBe(0)
    expect(bookings.get("booking_1").status).toBe("quoted")
    expect(quotes.get("quote_1").status).toBe("sent")
    expect(analyticsAdd).not.toHaveBeenCalled()
    expect(auditAdd).not.toHaveBeenCalled()
  })

  test("日锁归属字段缺失时禁止用新的人工锁覆盖原记录", async () => {
    const { db, days, blocks } = createMockDb()
    const mod = await loadModule(db)
    const key = mod._test.dayDocumentId(range.vehicleId, range.endDate)
    const unknown = { date: range.endDate, bookingId: "legacy" }
    days.set(key, unknown)
    const result = await mod.main({ ...range, action: "createBlock", kind: "hold", reason: "人工保留" })
    expect(result).toMatchObject({ ok: false, code: "AVAILABILITY_CONFLICT" })
    expect(days).toEqual(new Map([[key, unknown]]))
    expect(blocks.size).toBe(0)
  })
})
