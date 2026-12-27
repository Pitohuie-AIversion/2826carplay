describe("booking-detail page lifecycle error paths", () => {
  let page
  let fileSystem

  beforeEach(() => {
    jest.resetModules()
    jest.useFakeTimers()
    fileSystem = {
      writeFile: jest.fn(),
      unlink: jest.fn(({ success }) => { if (success) success() })
    }
    global.wx = {
      env: { USER_DATA_PATH: "wxfile://usr" },
      showToast: jest.fn(),
      getFileSystemManager: jest.fn(() => fileSystem),
      removeStorageSync: jest.fn(),
      cloud: { callFunction: jest.fn() },
      shareFileMessage: jest.fn()
    }
    global.Page = (definition) => {
      page = { ...definition, data: JSON.parse(JSON.stringify(definition.data)) }
      page.setData = jest.fn((patch) => Object.assign(page.data, patch))
    }
    require("../pages/booking-detail/booking-detail.js")
    global.getCurrentPages = () => [page]
  })

  afterEach(() => {
    try {
      if (!page._bookingDetailUnloaded) page.onUnload()
      expect(jest.getTimerCount()).toBe(0)
    } finally {
      jest.useRealTimers()
      delete global.wx
      delete global.Page
      delete global.getCurrentPages
    }
  })

  function exportHandover() {
    page.data.booking = { id: "booking_1", vehicleName: "BMW M4" }
    page.data.handovers = { pickup: { id: "handover_1", stage: "pickup", version: 1 } }
    page.handleExportHandoverReport({ currentTarget: { dataset: { stage: "pickup", id: "handover_1" } } })
  }

  test("onUnload disposes helpers and cancels pending work even when dispose throws", () => {
    page._handoverExportTimer = setTimeout(() => {}, 1000)
    page._perf = { dispose: jest.fn(() => { throw new Error("dispose failed") }) }
    expect(() => page.onUnload()).not.toThrow()
    expect(page._perf.dispose).toHaveBeenCalledTimes(1)
    expect(page._bookingDetailUnloaded).toBe(true)
    expect(jest.getTimerCount()).toBe(0)
  })

  test("finishDetailLoadEffects calls a throwing completion once and clears its timer", () => {
    const done = jest.fn(() => { throw new Error("done failed") })
    page._detailLoadDone = done
    require("../shared/pageController").getPageController(page).read("detail", { name: "bookingMyDetail" })
    expect(() => page.finishDetailLoadEffects()).not.toThrow()
    expect(done).toHaveBeenCalledTimes(1)
    expect(page._detailLoadDone).toBeNull()
    expect(jest.getTimerCount()).toBe(0)
    page.finishDetailLoadEffects()
    expect(done).toHaveBeenCalledTimes(1)
  })

  test("loadDetail invokes a throwing done callback without starting a request while editing", () => {
    page.data.editing = true
    const done = jest.fn(() => { throw new Error("done failed") })
    expect(() => page.loadDetail({ done })).not.toThrow()
    expect(done).toHaveBeenCalledTimes(1)
    expect(wx.cloud.callFunction).not.toHaveBeenCalled()
    expect(page.data.editing).toBe(true)
  })

  test("a missing booking clears loading and evicts its private memory snapshot", () => {
    page.data.id = "booking_1"
    wx.removeStorageSync.mockImplementation(() => { throw new Error("storage failed") })
    require("../shared/services/cloudDataCache").setCache("booking:detail:booking_1", { booking: { id: "booking_1" } })
    page.loadDetail()
    const request = wx.cloud.callFunction.mock.calls[0][0]
    expect(() => request.success({ result: { ok: false, code: "NOT_FOUND" } })).not.toThrow()
    expect(require("../shared/services/cloudDataCache").getCached("booking:detail:booking_1")).toBeUndefined()
    expect(page.data).toMatchObject({ initialLoading: false, loading: false, loadFailed: false })
    expect(wx.showToast).toHaveBeenCalledWith({ title: "预约不存在", icon: "none" })
    expect(jest.getTimerCount()).toBe(0)
  })

  function openCachedBooking() {
    const cache = require("../shared/services/cloudDataCache")
    const booking = { id: "booking_1", status: "quoted", phone: "test-contact", userName: "test-name" }
    const latestQuote = { id: "quote_1", status: "sent", version: 1, totalCents: 2500 }
    const handovers = { pickup: { id: "handover_1", stage: "pickup", photos: [{ url: "test-photo" }] } }
    cache.setCache("booking:myList", [booking])
    cache.setCache("booking:detail:booking_1", { booking, latestQuote, handovers })
    const channel = { on: jest.fn(), off: jest.fn() }
    page.getOpenerEventChannel = () => channel
    page.loadNotificationConfig = jest.fn()
    page.onLoad({ id: booking.id })
    expect(page.data.booking.phone).toBe(booking.phone)
    return { cache, channel, preview: channel.on.mock.calls[0][1], booking }
  }

  test.each(["NOT_FOUND", "FORBIDDEN", "UNAUTHORIZED"])("%s clears a displayed private preview and prevents late restoration", code => {
    const { cache, channel, preview, booking } = openCachedBooking()
    page.handleAdjustmentInput({ detail: { value: "test-adjustment" } })
    page.setData({ showVoucherModal: true, csvPreview: { rows: [["test-name"]] }, exportedHandoverPath: "wxfile://usr/old.csv" })
    page.handleExportHandoverReport({ currentTarget: { dataset: { stage: "pickup" } } })
    const write = fileSystem.writeFile.mock.calls[0][0]
    page.onShow()
    const request = wx.cloud.callFunction.mock.calls[0][0]
    request.success({ result: { ok: false, code } })
    expect(channel.off).toHaveBeenCalledWith("acceptBookingDetail", preview)
    preview({ booking })
    page.handleAdjustmentInput({ detail: { value: "test-adjustment" } })
    page.handleSatisfactionNoteInput({ detail: { value: "test-note" } })
    page.handleViewVoucherCard()
    write.success()
    wx.previewImage = jest.fn()
    page.handlePreviewHandoverPhoto({ currentTarget: { dataset: { stage: "pickup" } }, detail: { url: "test-photo" } })
    expect(wx.previewImage).not.toHaveBeenCalled()
    expect(fileSystem.unlink).toHaveBeenCalledWith(expect.objectContaining({ filePath: "wxfile://usr/old.csv" }))
    expect(fileSystem.unlink).toHaveBeenCalledWith(expect.objectContaining({ filePath: write.filePath }))
    expect(page.data.booking).toEqual({})
    expect(page.data.latestQuote).toEqual({})
    expect(page.data.handovers).toEqual({ pickup: {}, return: {} })
    expect(page.data).toMatchObject({
      id: booking.id, loading: false, loadFailed: code !== "NOT_FOUND", canCancel: false, canEdit: false,
      showVoucherModal: false, csvPreview: null, exportedHandoverPath: "", exportingHandover: false,
      editForm: { phone: "", userName: "" }, adjustmentNote: "", handoverList: []
    })
    expect(JSON.stringify(page.data)).not.toMatch(/test-(contact|name|photo|adjustment|note)/)
    expect(cache.getCached("booking:myList")).toBeUndefined()
    expect(cache.getCached("booking:detail:booking_1")).toBeUndefined()
    page.handleRetryLoad()
    wx.cloud.callFunction.mock.calls[1][0].success({ result: { ok: true, detail: { ...booking, phone: "fresh" } } })
    expect(page.data.booking.phone).toBe("fresh")
  })

  test("another page losing access clears hidden detail, cancels old responses and unsubscribes on unload", () => {
    const { cache, booking } = openCachedBooking()
    page.onShow()
    const request = wx.cloud.callFunction.mock.calls[0][0]
    global.getCurrentPages = () => [page, {}]
    cache.invalidateCachePrefix("booking:", { accessLost: true })
    request.success({ result: { ok: true, detail: booking } })
    expect(page.data.booking).toEqual({})
    expect(cache.getCached("booking:detail:booking_1")).toBeUndefined()
    expect(wx.showToast).not.toHaveBeenCalled()
    page.onUnload()
    page.setData.mockClear()
    cache.invalidateCachePrefix("booking:", { accessLost: true })
    expect(page.setData).not.toHaveBeenCalled()
  })

  test("a lost network response keeps an adjustment draft, a denied quote write clears it", () => {
    const { cache } = openCachedBooking()
    page.handleAdjustmentInput({ detail: { value: "test-adjustment" } })
    page.onShow()
    wx.cloud.callFunction.mock.calls[0][0].fail({ errMsg: "offline" })
    expect(page.data.adjustmentNote).toBe("test-adjustment")
    expect(page.data.latestQuote.id).toBe("quote_1")
    page.handleRequestQuoteAdjustment()
    wx.cloud.callFunction.mock.calls[1][0].success({ result: { ok: false, code: "FORBIDDEN" } })
    expect(page.data.booking).toEqual({})
    expect(page.data.adjustmentNote).toBe("")
    expect(cache.getCached("booking:detail:booking_1")).toBeUndefined()
  })

  test("a missing quote triggers a fresh booking read without declaring the booking deleted", () => {
    const { booking } = openCachedBooking()
    page.respondToQuote("confirm")
    wx.cloud.callFunction.mock.calls[0][0].success({ result: { ok: false, code: "NOT_FOUND" } })
    const reload = wx.cloud.callFunction.mock.calls[1][0]
    expect(reload.name).toBe("bookingMyDetail")
    reload.success({ result: { ok: true, detail: { ...booking, status: "cancelled" } } })
    expect(page.data.booking.status).toBe("cancelled")
    expect(page.data.latestQuote.id).toBe("")
  })

  test("a synchronous share error shows feedback through the real page action guard", () => {
    page.data.exportedHandoverPath = "wxfile://usr/test.csv"
    wx.shareFileMessage.mockImplementation(() => { throw new Error("share failed") })
    expect(() => page.handleShareExportedHandover()).not.toThrow()
    expect(wx.shareFileMessage).toHaveBeenCalledWith(expect.objectContaining({ filePath: "wxfile://usr/test.csv" }))
    expect(wx.showToast).toHaveBeenCalledWith({ title: "分享文件失败", icon: "none" })
    wx.showToast.mockClear()
    page.onUnload()
    page.handleShareExportedHandover()
    expect(wx.shareFileMessage).toHaveBeenCalledTimes(1)
    expect(wx.showToast).not.toHaveBeenCalled()
  })

  test("a synchronous file write error unlocks export and clears its timeout", () => {
    fileSystem.writeFile.mockImplementation(() => { throw new Error("write failed") })
    expect(exportHandover).not.toThrow()
    expect(fileSystem.writeFile).toHaveBeenCalledTimes(1)
    expect(page.data.exportingHandover).toBe(false)
    expect(page.data.exportedHandoverPath).toBe("")
    expect(wx.showToast).toHaveBeenCalledWith({ title: "留证单导出失败", icon: "none" })
    expect(jest.getTimerCount()).toBe(0)
  })

  test("an unavailable file system unlocks export without attempting a write", () => {
    wx.getFileSystemManager.mockImplementation(() => { throw new Error("file system failed") })
    expect(exportHandover).not.toThrow()
    expect(wx.getFileSystemManager).toHaveBeenCalledTimes(1)
    expect(fileSystem.writeFile).not.toHaveBeenCalled()
    expect(page.data.exportingHandover).toBe(false)
    expect(wx.showToast).toHaveBeenCalledWith({ title: "系统暂不支持文件导出", icon: "none" })
  })

  test("failure to unlink the old export preserves the newly exported file", () => {
    const oldPath = "wxfile://usr/old.csv"
    page.data.exportedHandoverPath = oldPath
    fileSystem.unlink.mockImplementation(() => { throw new Error("unlink failed") })
    exportHandover()
    const write = fileSystem.writeFile.mock.calls[0][0]
    expect(() => write.success()).not.toThrow()
    expect(fileSystem.unlink).toHaveBeenCalledWith(expect.objectContaining({ filePath: oldPath }))
    expect(page.data.exportedHandoverPath).toBe(write.filePath)
    expect(page.data.exportedHandoverPath).not.toBe(oldPath)
    expect(page.data.exportingHandover).toBe(false)
    expect(wx.showToast).toHaveBeenCalledWith({ title: "留证单已导出", icon: "success" })
    expect(jest.getTimerCount()).toBe(0)
  })

  test("onLoad ignores wx.cloud.init errors", () => {
    wx.cloud.init = jest.fn(() => { throw new Error("cloud init failed") })
    expect(() => page.onLoad({})).not.toThrow()
    expect(wx.cloud.init).toHaveBeenCalledTimes(1)
  })

  test("onLoad ignores obsolete raw booking snapshots", () => {
    wx.getStorageSync = jest.fn(() => { throw new Error("storage sync failed") })
    expect(() => page.onLoad({ id: "booking_1" })).not.toThrow()
    expect(wx.getStorageSync).not.toHaveBeenCalledWith("booking_detail_booking_1")
  })
})
