jest.mock("wx-server-sdk")

function setup({ openid = "customer", status = "idle", rules = [], failed = "", receipts = {} } = {}) {
  jest.resetModules()
  const cloud = require("wx-server-sdk")
  cloud.__setMockContext({ OPENID: openid })
  const query = {
    idList: [],
    fields: {},
    queries: {},
    collection: jest.fn(name => {
      let skip = 0
      let limit = 0
      const coll = {
        doc: () => coll,
        where: input => { query.queries[name] = input; return coll },
        field: input => { query.fields[name] = input; return coll },
        skip: n => { skip = n; return coll },
        limit: n => { limit = n; return coll },
        orderBy: () => coll,
        async get() {
          if (name === failed) throw new Error("read failed")
          if (name in receipts) return receipts[name]
          if (name === "vehicle_calendar_days" && failed === "timeout") return new Promise(() => {})
          if (name === "vehicles") return { data: {
            _id: "car_1", priceDay: 500, status, imageList: ["cloud://photo", { private: "PRIVATE" }],
            internalMemo: "PRIVATE", rentalDiscountTiers: [{ minDays: 3, discountRate: 0.95 }]
          } }
          if (name === "vehicle_calendar_days") {
            return { data: [{ _id: query.idList[46], bookingId: "PRIVATE", reason: "PRIVATE" }] }
          }
          if (name === "vehicle_price_rules") return { data: rules.slice(skip, skip + limit) }
          throw new Error("Unexpected collection " + name)
        }
      }
      return coll
    }),
    command: { in: keys => { query.idList = keys; return keys } }
  }
  cloud.__setMockDb(query)
  return { query, detail: require("../cloudfunctions/vehiclePublicDetail").main }
}

describe("vehiclePublicDetail optional calendar", () => {
  const event = { id: "car_1", includeCalendar: true, startDate: "2040-01-01", dailyRate: 1 }
  beforeEach(() => jest.useFakeTimers().setSystemTime(new Date("2026-12-31T16:05:00Z")))
  afterEach(() => jest.useRealTimers())

  test("parallel public reads use the lock IDs, Shanghai date, price priority and a minimal projection", async () => {
    const rules = [
      ...Array.from({ length: 100 }, () => ({ startDate: "2027-01-01", dailyPrice: 900, version: 1 })),
      { startDate: "2027-01-01", endDate: "2027-01-02", version: 2, dailyPrice: 1200, label: "PRIVATE", note: "PRIVATE" },
      { startDate: "2027-01-03", dailyPrice: -3 }
    ]
    const { query, detail } = setup({ rules })
    const pending = detail(event)
    expect(query.collection.mock.calls.flat()).toEqual(["vehicles", "vehicle_calendar_days", "vehicle_price_rules"])
    const result = await pending
    const { dayDocumentId, buildPriceSummary } = require("../cloudfunctions/vehicleAvailabilityCheck")._test
    expect(result.ok).toBe(true)
    expect(JSON.stringify(result)).not.toContain("PRIVATE")
    expect(result.calendar).toHaveLength(47)
    expect(query.idList).toEqual(result.calendar.map(d => dayDocumentId(event.id, d.date)))
    expect(query.fields.vehicle_calendar_days).toEqual({ _id: true })
    expect(query.queries.vehicle_price_rules).toEqual({ vehicleId: event.id, status: "active" })
    expect(query.fields.vehicle_price_rules).toEqual({ startDate: true, endDate: true, dailyPrice: true, version: true })
    expect(result.calendar[0]).toEqual({ date: "2027-01-01", dailyRate: 1200, special: true, occupied: false })
    expect(result.calendar[2].dailyRate).toBe(0)
    expect(result.calendar[46]).toEqual({ date: "2027-02-16", dailyRate: 500, special: false, occupied: true })
    const normalized = rules.map(rule => ({ ...rule, endDate: rule.endDate || rule.startDate }))
    const rates = buildPriceSummary(500, result.calendar.map(day => day.date), normalized, []).daily
    expect(result.calendar.map(day => day.dailyRate)).toEqual(rates.map(day => day.dailyRate))
  })

  test("legacy or unauthenticated calls only read the public archive", async () => {
    const { query, detail } = setup({ openid: "" })
    expect(await detail({ id: event.id })).not.toHaveProperty("calendar")
    expect(await detail({ ...event, OPENID: "fake" })).toMatchObject({ ok: true, calendar: null })
    expect(query.collection.mock.calls.flat()).toEqual(["vehicles", "vehicles"])
  })

  test.each([
    { failed: "vehicle_calendar_days" },
    { failed: "vehicle_price_rules" },
    { receipts: { vehicle_calendar_days: { errCode: -502005, data: [] } } },
    { receipts: { vehicle_calendar_days: { success: false, data: [] } } },
    { receipts: { vehicle_price_rules: { code: "ERROR", data: [] } } },
    { receipts: { vehicle_price_rules: { data: {} } } },
    { status: "maintenance" },
    { rules: [{ startDate: "2027-02-29", dailyPrice: 800 }] },
    { rules: Array.from({ length: 2001 }, () => ({ startDate: "2027-01-01", dailyPrice: 100 })) }
  ])("suppresses incomplete or unavailable data without implying free days (case %#)", async options => {
    const { detail } = setup(options)
    expect(await detail(event)).toMatchObject({ ok: true, car: { id: event.id }, calendar: null })
  })

  test("single-page prices do not require extra reads or expose the revision", async () => {
    const { detail, query } = setup()
    const response = await detail(event)
    expect(response.calendar).toHaveLength(47)
    expect(response.car).not.toHaveProperty("priceRuleVersion")
    expect(query.collection.mock.calls.flat()).toEqual(["vehicles", "vehicle_calendar_days", "vehicle_price_rules"])
  })

  test("a slow day lookup cannot stall the public archive", async () => {
    const { detail } = setup({ failed: "timeout" })
    const response = detail(event)
    await jest.advanceTimersByTimeAsync(3000)
    await expect(response).resolves.toMatchObject({ ok: true, car: { id: event.id }, calendar: null })
    expect(jest.getTimerCount()).toBe(0)
  })

  test("retired vehicles never expose pricing or calendar data", async () => {
    const { detail } = setup({ status: "retired" })
    const response = await detail(event)
    expect(response.code).toBe("NOT_AVAILABLE")
    expect(response).not.toHaveProperty("calendar")
    expect(response).not.toHaveProperty("car")
  })
})
