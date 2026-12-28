describe("permission cache request lifecycle", () => {
  let auth, requests, pages
  const allowed = { ok: true, canManageVehicles: true }
  const denied = { ok: true, canManageVehicles: false }

  function createPage() {
    const page = { data: {}, setData: jest.fn(function (patch) { Object.assign(this.data, patch) }) }
    pages.push(page)
    return page
  }
  function check(page, options = {}) {
    auth.requirePagePermission(page, { required: "canManageVehicles", ...options })
  }
  beforeEach(() => {
    jest.resetModules()
    jest.useFakeTimers()
    requests = []
    pages = []
    global.wx = {
      cloud: { callFunction: jest.fn((request) => requests.push(request)) },
      showToast: jest.fn(), redirectTo: jest.fn(), reLaunch: jest.fn()
    }
    auth = require("../shared/services/pageAuth")
  })
  afterEach(() => {
    pages.forEach(auth.cancelPagePermissionCheck)
    jest.clearAllTimers()
    jest.useRealTimers()
    delete global.wx
    delete global.getCurrentPages
  })

  test.each(["cancel", "timeout"])("a %s response cannot populate the next page's cache", (kind) => {
    const first = createPage()
    check(first)
    if (kind === "cancel") auth.cancelPagePermissionCheck(first)
    else jest.advanceTimersByTime(12000)
    requests[0].success({ result: allowed })
    const next = createPage()
    check(next)
    expect(requests).toHaveLength(2)
    expect(first.data.pageAuthorized).toBe(false)
    expect(next.data.pageAuthorized).toBe(false)
  })

  test("clearing roles while a check is pending requires a fresh server result", () => {
    const page = createPage()
    const onAuthorized = jest.fn()
    check(page, { onAuthorized })
    auth.clearPagePermissionCache()
    requests[0].success({ result: allowed })
    expect(requests).toHaveLength(2)
    expect(page.data.pageAuthorized).toBe(false)
    expect(onAuthorized).not.toHaveBeenCalled()
    requests[1].success({ result: denied })
    const next = createPage()
    check(next)
    expect(requests).toHaveLength(2)
    expect(next.data.pageAuthorized).toBe(false)
  })

  test("an older parallel result cannot overwrite a newer denial", () => {
    const older = createPage()
    const newer = createPage()
    check(older, { force: true })
    check(newer, { force: true })
    requests[1].success({ result: denied })
    requests[0].success({ result: allowed })
    expect(older.data.pageAuthorized).toBe(false)
    const next = createPage()
    check(next)
    expect(requests).toHaveLength(2)
    expect(next.data.pageAuthorized).toBe(false)
  })

  test("a successful active check is cached until explicitly invalidated", () => {
    const first = createPage()
    check(first)
    requests[0].success({ result: allowed })
    const next = createPage()
    check(next)
    expect(requests).toHaveLength(1)
    expect(next.data.pageAuthorized).toBe(true)
    auth.clearPagePermissionCache()
    check(next)
    expect(next.data.pageAuthorized).toBe(false)
    expect(requests).toHaveLength(2)
  })

  test("a delayed permission redirect cannot close a different foreground page", () => {
    const page = createPage()
    global.getCurrentPages = () => [page]
    check(page)
    requests[0].success({ result: denied })
    global.getCurrentPages = () => [page, { route: "pages/garage/garage" }]
    jest.advanceTimersByTime(700)
    expect(global.wx.redirectTo).not.toHaveBeenCalled()
    expect(global.wx.reLaunch).not.toHaveBeenCalled()
  })

  test.each(["network", "timeout", "business"])("a failed forced %s check cannot reuse old permission grants", (reason) => {
    const page = createPage()
    check(page)
    requests[0].success({ result: allowed })
    check(page, { force: true })
    if (reason === "network") requests[1].fail({ errMsg: "network error" })
    else if (reason === "timeout") jest.advanceTimersByTime(12000)
    else requests[1].success({ result: { ok: false, code: "AUTH_REQUIRED" } })
    const next = createPage()
    check(next)
    expect(next.data.pageAuthorized).toBe(false)
    expect(requests).toHaveLength(3)
    requests[2].success({ result: denied })
    expect(next.data.pageAuthorized).toBe(false)
  })

  test("an older in-flight grant cannot restore cache after a newer forced failure", () => {
    const seed = createPage()
    check(seed)
    requests[0].success({ result: allowed })
    const older = createPage()
    const newer = createPage()
    check(older, { force: true })
    check(newer, { force: true })
    requests[2].fail({ errMsg: "network error" })
    requests[1].success({ result: allowed })
    expect(older.data.pageAuthorized).toBe(false)
    expect(requests).toHaveLength(4)
    requests[3].success({ result: denied })
    const next = createPage()
    check(next)
    expect(next.data.pageAuthorized).toBe(false)
    expect(requests).toHaveLength(4)
  })

  test("an older failure keeps the newer successful permission snapshot", () => {
    const older = createPage()
    const newer = createPage()
    check(older, { force: true })
    check(newer, { force: true })
    requests[1].success({ result: allowed })
    requests[0].fail({ errMsg: "network error" })
    expect(older.data.pageAuthorized).toBe(true)
    const next = createPage()
    check(next)
    expect(next.data.pageAuthorized).toBe(true)
    expect(requests).toHaveLength(2)
  })

  test.each(["denied", "network", "timeout"])("a background %s result cannot show a toast on the new page", (reason) => {
    const page = createPage()
    global.getCurrentPages = () => [page]
    check(page)
    global.getCurrentPages = () => [page, {}]
    if (reason === "denied") requests[0].success({ result: denied })
    else if (reason === "network") requests[0].fail({ errMsg: "network error" })
    else jest.advanceTimersByTime(12000)
    jest.runOnlyPendingTimers()
    expect(wx.showToast).not.toHaveBeenCalled()
    expect(wx.redirectTo).not.toHaveBeenCalled()
    expect(page.data.pageAuthorized).toBe(false)
  })
})
