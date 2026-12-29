const { evaluate, main, CASES } = require("../scripts/checkPhaseReadiness")
const template = require("../docs/phase-readiness.template.json")

// Synthetic fixtures stay in memory. UTC+8 has just crossed into 1 March.
const now = Date.parse("2027-02-28T16:01:00Z")
function fixture() {
  const checks = Object.fromEntries(Object.keys(CASES).map(key => [
    key, { day: "2027-02-20", passed: true, adminRef: "admin-" + key, userRef: "user-" + key }
  ]))
  return {
    schemaVersion: 1,
    device: {
      checks, buildRef: "build-a", adminAlias: "role-a", userAlias: "role-b",
      realDevices: true, distinctAccounts: true, liveCloud: true
    },
    operations: Array.from({ length: 28 }, (_, i) => ({
      day: "2027-02-" + String(i + 1).padStart(2, "0"), stable: true, production: true, evidenceRef: "daily-" + i
    })),
    orders: Array.from({ length: 30 }, (_, i) => ({
      orderAlias: "order-" + i, production: true, isTest: false, status: "completed",
      confirmedOn: "2027-01-12", pickedUpOn: "2027-01-17", returnedOn: "2027-01-18",
      completedOn: "2027-01-18", evidenceRef: "proof-" + i
    }))
  }
}

test("empty template cannot certify a release and contains every required case", () => {
  expect(Object.keys(template.device.checks)).toEqual(Object.keys(CASES))
  expect(evaluate(template, now)).toMatchObject({
    passed: false, devices: { passed: false }, operations: { missingDays: 28 }, orders: { missingOrders: 30 }
  })
  expect(evaluate({ schemaVersion: 1 }, now).passed).toBe(false)
  const log = jest.spyOn(console, "log").mockImplementation(() => {})
  const error = jest.spyOn(console, "error").mockImplementation(() => {})
  try {
    expect(main()).toBe(1)
    expect(main("missing-private-input")).toBe(2)
    expect(error.mock.calls.flat().join("")).not.toContain("missing-private-input")
  } finally {
    log.mockRestore()
    error.mockRestore()
  }
})

test("four complete weeks and 30 fulfilled bookings qualify independently of the booking month", () => {
  const report = evaluate(fixture(), now)
  expect(report).toMatchObject({
    passed: true, devices: { passed: true }, operations: { end: "2027-02-28", consecutiveDays: 28 }, orders: { fulfilled: 30 }
  })
  expect(JSON.stringify(report)).not.toMatch(/order-1|admin-archive|role-a/)
})

test.each([
  device => { device.userAlias = device.adminAlias },
  device => { device.distinctAccounts = false },
  device => { device.realDevices = false },
  device => { device.liveCloud = false },
  device => { device.checks.retry.passed = false },
  device => { device.checks.resume.userRef = "" },
  device => { device.checks.contention.adminRef = "" },
  device => { device.checks.boundary.day = "2027-02-29" },
  device => { device.checks.sharing.day = "2027-03-02" },
  device => { delete device.checks.analytics }
])("a missing device or role check blocks the evidence review (case %#)", change => {
  const input = fixture()
  change(input.device)
  expect(evaluate(input, now)).toMatchObject({ passed: false, devices: { passed: false } })
})

test("a missing, unstable, duplicate conflicting or test day interrupts the latest run", () => {
  for (const replacement of [null, { stable: false }, { production: false }, { evidenceRef: "" }]) {
    const input = fixture()
    if (replacement) input.operations.push({ ...input.operations[10], ...replacement })
    else input.operations.splice(10, 1)
    input.operations.push(...input.operations.slice(0, 5), { ...input.operations[0], day: "2027-03-01" })
    expect(evaluate(input, now)).toMatchObject({ passed: false, operations: { consecutiveDays: 17, missingDays: 11 } })
  }
})

test.each([
  { production: false }, { isTest: true }, { isTest: undefined }, { status: "cancelled" },
  { status: "confirmed" }, { confirmedOn: "" }, { returnedOn: "2027-01-16" },
  { completedOn: "2027-03-02" }, { evidenceRef: "" }
])("incomplete or contradictory rows cannot count as fulfillment (case %#)", change => {
  const input = fixture()
  input.orders.push({ ...input.orders[0], ...change }, ...input.orders)
  expect(evaluate(input, now)).toMatchObject({ passed: false, orders: { fulfilled: 29, missingOrders: 1 } })
})

test("replaying all 29 bookings cannot reach 30", () => {
  const input = fixture()
  input.orders.pop()
  input.orders.push(...input.orders)
  expect(evaluate(input, now).orders).toMatchObject({ fulfilled: 29, excludedOrDuplicate: 29, passed: false })
})
