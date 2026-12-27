const fs = require("node:fs")
const path = require("node:path")

function component(path) {
  let definition
  global.Component = value => { definition = value }
  jest.isolateModules(() => { require(path) })
  delete global.Component
  return definition
}

test.each([
  "../components/loading-skeleton/loading-skeleton",
  "../components/date-calendar/date-calendar",
  "../pages/car-detail/trust-profile/trust-profile"
])("%s inherits page theme variables without publishing component styles", path => {
  expect(component(path).options.styleIsolation).toBe("apply-shared")
})

test("private calendar sends the selected day, public dates and blank cells are read-only", () => {
  const { methods } = component("../components/date-calendar/date-calendar")
  const context = { data: { priceMode: false }, triggerEvent: jest.fn() }
  const tap = date => methods.selectDate.call(context, { currentTarget: { dataset: { date } } })
  tap("")
  tap("2027-01-02")
  context.data.priceMode = true
  tap("2027-01-03")
  expect(context.triggerEvent).toHaveBeenCalledTimes(1)
  expect(context.triggerEvent).toHaveBeenCalledWith("select", { date: "2027-01-02" })
})

test("trust profile year unit uses a component-safe class selector", () => {
  const file = path.join(__dirname, "../pages/car-detail/trust-profile/trust-profile")
  const template = fs.readFileSync(file + ".wxml", "utf8")
  const styles = fs.readFileSync(file + ".wxss", "utf8")
  expect(template).toContain('<text class="trust-profile-year-unit">年</text>')
  expect(styles).toMatch(/\.trust-profile-year-unit\s*\{/)
  expect(styles).not.toMatch(/\.trust-profile-year\s+text\b/)
})

test("trust disclosure and contact actions bubble to the guarded parent handlers", () => {
  const { methods } = component("../pages/car-detail/trust-profile/trust-profile")
  const triggerEvent = jest.fn()
  methods.toggle.call({ triggerEvent })
  methods.call.call({ triggerEvent })
  expect(triggerEvent.mock.calls).toEqual([["toggle"], ["call"]])
})
