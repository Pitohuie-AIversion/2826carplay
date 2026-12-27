jest.mock("../shared/services/analytics", () => ({ trackEvent: jest.fn() }))

describe("saved customer service configuration", () => {
  afterEach(() => {
    jest.useRealTimers()
    delete global.wx
    delete global.getCurrentPages
  })

  function setup() {
    jest.resetModules()
    return require("../shared/services/customerService")
  }

  test("passes the saved URL as extInfo.url without rewriting it as attribution", () => {
    jest.useFakeTimers()
    const { openWxKfChat, hasWxKfConfig } = setup()
    const config = { wxKfCorpId: "ww123456", wxKfExtInfo: "https://work.weixin.qq.com/kfid/sample?enc_scene=a%2Bb" }
    global.wx = { openCustomerServiceChat: jest.fn(), showToast: jest.fn() }
    expect(openWxKfChat(config, { vehicleId: "vehicle", source: "car_detail" })).toBe(true)
    expect(wx.openCustomerServiceChat).toHaveBeenCalledWith(expect.objectContaining({
      corpId: config.wxKfCorpId, extInfo: { url: config.wxKfExtInfo }
    }))
    expect(hasWxKfConfig({ ...config, wxKfExtInfo: "" })).toBe(false)
    expect(hasWxKfConfig({ ...config, wxKfExtInfo: "base64-placeholder" })).toBe(false)
    expect(hasWxKfConfig({ ...config, wxKfCorpId: "bad" })).toBe(false)
    expect(openWxKfChat({})).toBe(false)
    expect(jest.getTimerCount()).toBe(0)
  })

  function chatSession() {
    jest.useFakeTimers()
    const service = setup()
    const page = {}
    const config = { wxKfCorpId: "ww123456", wxKfExtInfo: "https://work.weixin.qq.com/kfid/sample", servicePhone: "18800001111" }
    const requests = []
    const native = []
    global.getCurrentPages = () => [page]
    global.wx = {
      nextTick: callback => callback(),
      cloud: { callFunction: options => requests.push(options) },
      openCustomerServiceChat: jest.fn(options => native.push(options)),
      showToast: jest.fn()
    }
    const deliver = (index, value = config) => requests[index].success({ result: { ok: true, revision: index, config: value } })
    const context = { page, force: true, onConfig: jest.fn(), onLegacyFallback: jest.fn() }
    return { ...service, context, requests, config, native, deliver }
  }

  test("a forced click checks for revocation even with a warm chat configuration", () => {
    const { openCustomerService, context, requests, native, deliver } = chatSession()
    const { requestOperationConfig } = require("../shared/services/operationConfigRequest")
    requestOperationConfig({})
    deliver(0)
    openCustomerService(context)
    expect(requests).toHaveLength(2)
    expect(context.onConfig).not.toHaveBeenCalled()
    const cleared = { servicePhone: "", wxKfCorpId: "", wxKfExtInfo: "" }
    deliver(1, cleared)
    expect(native).toHaveLength(0)
    expect(context.onConfig).toHaveBeenCalledTimes(1)
    expect(context.onConfig).toHaveBeenCalledWith(cleared)
    expect(context.onLegacyFallback).toHaveBeenCalledWith(cleared)
    expect(jest.getTimerCount()).toBe(0)
  })

  test.each(["failure", "timeout"])("forced chat %s verifies the fallback phone once and ignores late callbacks", (reason) => {
    const { openCustomerService, CUSTOMER_SERVICE_CHAT_TIMEOUT_MS, context, requests, native, config, deliver } = chatSession()
    openCustomerService(context)
    deliver(0)
    expect(context.onConfig).toHaveBeenCalledWith(config)
    expect(context.onConfig.mock.invocationCallOrder[0]).toBeLessThan(wx.openCustomerServiceChat.mock.invocationCallOrder[0])
    expect(jest.getTimerCount()).toBe(1)
    if (reason === "failure") native[0].fail({ errMsg: "connection failed" })
    else jest.advanceTimersByTime(CUSTOMER_SERVICE_CHAT_TIMEOUT_MS)
    native[0].success()
    native[0].fail({ errMsg: "duplicate" })
    expect(requests).toHaveLength(2)
    expect(context.onLegacyFallback).not.toHaveBeenCalled()
    expect(jest.getTimerCount()).toBe(1)
    const latest = { ...config, servicePhone: "" }
    deliver(1, latest)
    expect(context.onConfig).toHaveBeenCalledTimes(1)
    expect(context.onLegacyFallback).toHaveBeenCalledTimes(1)
    expect(context.onLegacyFallback).toHaveBeenCalledWith(latest)
    expect(native).toHaveLength(1)
    expect(jest.getTimerCount()).toBe(0)
  })

  test.each(["success", "cancel", "unload", "replace", "background"])("a native request ending in %s cannot fall back later", (reason) => {
    const { openCustomerService, cancelCustomerServiceRequest, context, requests, native, deliver } = chatSession()
    openCustomerService(context)
    deliver(0)
    if (reason === "success") native[0].success()
    if (reason === "cancel") native[0].fail({ errMsg: "openCustomerServiceChat:fail cancel" })
    if (reason === "unload") cancelCustomerServiceRequest(context.page)
    if (reason === "replace") {
      const cancel = openCustomerService(context)
      expect(jest.getTimerCount()).toBe(1)
      cancel()
    }
    if (reason === "background") {
      global.getCurrentPages = () => [{}]
      jest.runOnlyPendingTimers()
      global.getCurrentPages = () => [context.page]
    }
    expect(jest.getTimerCount()).toBe(0)
    native[0].fail({ errMsg: "late" })
    expect(requests).toHaveLength(reason === "replace" ? 2 : 1)
    expect(context.onLegacyFallback).not.toHaveBeenCalled()
    expect(wx.showToast).not.toHaveBeenCalled()
  })

  test("cancelling during onConfig prevents native chat and fallback", () => {
    const { openCustomerService, cancelCustomerServiceRequest, context, native, deliver } = chatSession()
    context.onConfig.mockImplementation(() => cancelCustomerServiceRequest(context.page))
    openCustomerService(context)
    deliver(0)
    expect(native).toHaveLength(0)
    expect(context.onLegacyFallback).not.toHaveBeenCalled()
    expect(jest.getTimerCount()).toBe(0)
  })

  test("the default path still uses a warm configuration and has no timer without a fallback", () => {
    const { openCustomerService, context, requests, native, deliver } = chatSession()
    const { requestOperationConfig } = require("../shared/services/operationConfigRequest")
    requestOperationConfig({})
    deliver(0)
    openCustomerService({ page: context.page })
    expect(requests).toHaveLength(1)
    expect(native).toHaveLength(1)
    expect(jest.getTimerCount()).toBe(0)
  })

  test.each(["callback", "throw"])("native chat %s failure falls back once using the saved phone", (failure) => {
    const { openCustomerService } = setup()
    const config = { wxKfCorpId: "ww123456", wxKfExtInfo: "https://work.weixin.qq.com/kfid/sample", servicePhone: "18800000000" }
    let nativeRequest
    global.wx = {
      nextTick: (callback) => callback(),
      cloud: { callFunction: ({ success }) => success({ result: { ok: true, config } }) },
      openCustomerServiceChat: jest.fn((options) => { nativeRequest = options; if (failure === "throw") throw new Error("unsupported") }),
      showToast: jest.fn()
    }
    const fallback = jest.fn()
    openCustomerService({ page: {}, onLegacyFallback: fallback })
    if (failure === "callback") nativeRequest.fail({ errMsg: "openCustomerServiceChat:fail invalid corpId" })
    nativeRequest.fail({ errMsg: "duplicate callback" })
    expect(fallback).toHaveBeenCalledTimes(1)
    expect(fallback).toHaveBeenCalledWith(config)
    expect(wx.showToast).not.toHaveBeenCalled()
  })

  test.each(["", "18800002222"])("native failure uses the refreshed phone %s without reopening chat", (phone) => {
    const { openCustomerService, cancelCustomerServiceRequest } = setup()
    const { requestOperationConfig } = require("../shared/services/operationConfigRequest")
    const requests = []
    let nativeRequest
    global.wx = {
      nextTick: (callback) => callback(),
      cloud: { callFunction: (options) => requests.push(options) },
      openCustomerServiceChat: jest.fn((options) => { nativeRequest = options })
    }
    const page = {}
    const fallback = jest.fn()
    openCustomerService({ page, onLegacyFallback: fallback })
    requests[0].success({ result: { ok: true, revision: 1, config: {
      wxKfCorpId: "ww123456", wxKfExtInfo: "https://work.weixin.qq.com/kfid/sample", servicePhone: "18800001111"
    } } })
    const latest = { servicePhone: phone, wxKfCorpId: "", wxKfExtInfo: "" }
    requestOperationConfig({ force: true })
    requests[1].success({ result: { ok: true, revision: 2, config: latest } })
    nativeRequest.fail({ errMsg: "openCustomerServiceChat:fail" })
    expect(fallback).toHaveBeenCalledTimes(1)
    expect(fallback).toHaveBeenCalledWith(latest)
    expect(wx.openCustomerServiceChat).toHaveBeenCalledTimes(1)
    cancelCustomerServiceRequest(page)
  })

  test.each(["network", "timeout", "invalidated"])("fallback config %s failure does not restore the original phone", (reason) => {
    jest.useFakeTimers()
    const { openCustomerService, cancelCustomerServiceRequest } = setup()
    const { clearOperationConfigCache, OPERATION_CONFIG_TIMEOUT_MS } = require("../shared/services/operationConfigRequest")
    const requests = []
    let nativeRequest
    global.wx = {
      cloud: { callFunction: (options) => requests.push(options) },
      openCustomerServiceChat: jest.fn((options) => { nativeRequest = options })
    }
    const page = {}
    const fallback = jest.fn()
    openCustomerService({ page, onLegacyFallback: fallback })
    requests[0].success({ result: { ok: true, config: {
      wxKfCorpId: "ww123456", wxKfExtInfo: "https://work.weixin.qq.com/kfid/sample", servicePhone: "18800001111"
    } } })
    clearOperationConfigCache()
    nativeRequest.fail({ errMsg: "openCustomerServiceChat:fail" })
    expect(requests).toHaveLength(2)
    expect(fallback).not.toHaveBeenCalled()
    if (reason === "network") requests[1].fail({ errMsg: "offline" })
    if (reason === "timeout") jest.advanceTimersByTime(OPERATION_CONFIG_TIMEOUT_MS)
    if (reason === "invalidated") clearOperationConfigCache()
    expect(fallback).toHaveBeenCalledTimes(1)
    expect(fallback).toHaveBeenCalledWith(null)
    requests[1].success({ result: { ok: true, config: { servicePhone: "18800001111" } } })
    expect(fallback).toHaveBeenCalledTimes(1)
    expect(wx.openCustomerServiceChat).toHaveBeenCalledTimes(1)
    expect(jest.getTimerCount()).toBe(0)
    cancelCustomerServiceRequest(page)
  })

  test.each(["page_changed", "request_cancelled", "unload", "superseded"])("fallback reread after %s cannot update the page", (reason) => {
    jest.useFakeTimers()
    const { openCustomerService, cancelCustomerServiceRequest } = setup()
    const { clearOperationConfigCache } = require("../shared/services/operationConfigRequest")
    const requests = []
    let nativeRequest
    global.wx = {
      cloud: { callFunction: (options) => requests.push(options) },
      openCustomerServiceChat: (options) => { nativeRequest = options }
    }
    const page = {}
    global.getCurrentPages = () => [page]
    const fallback = jest.fn()
    const cancel = openCustomerService({ page, onLegacyFallback: fallback })
    requests[0].success({ result: { ok: true, config: {
      wxKfCorpId: "ww123456", wxKfExtInfo: "https://work.weixin.qq.com/kfid/sample", servicePhone: "18800001111"
    } } })
    clearOperationConfigCache()
    nativeRequest.fail({ errMsg: "openCustomerServiceChat:fail" })
    expect(jest.getTimerCount()).toBe(1)
    if (reason === "page_changed") global.getCurrentPages = () => [{}]
    if (reason === "request_cancelled") cancel()
    if (reason === "unload") cancelCustomerServiceRequest(page)
    if (reason === "superseded") openCustomerService({ page, onLegacyFallback: fallback })
    if (["request_cancelled", "unload"].includes(reason)) expect(jest.getTimerCount()).toBe(0)
    requests[1].success({ result: { ok: true, config: { servicePhone: "18800001111" } } })
    expect(fallback).not.toHaveBeenCalled()
    if (reason === "superseded") {
      requests[2].success({ result: { ok: true, config: { servicePhone: "" } } })
      expect(fallback).toHaveBeenCalledTimes(1)
      expect(fallback).toHaveBeenCalledWith({ servicePhone: "" })
    }
    cancelCustomerServiceRequest(page)
    expect(jest.getTimerCount()).toBe(0)
  })

  test("unload cancels the deferred cached fallback reread", () => {
    jest.useFakeTimers()
    const { openCustomerService, cancelCustomerServiceRequest } = setup()
    let nativeRequest
    global.wx = {
      cloud: { callFunction: ({ success }) => success({ result: { ok: true, config: {
        wxKfCorpId: "ww123456", wxKfExtInfo: "https://work.weixin.qq.com/kfid/sample", servicePhone: "18800001111"
      } } }) },
      openCustomerServiceChat: (options) => { nativeRequest = options }
    }
    const page = {}
    const fallback = jest.fn()
    openCustomerService({ page, onLegacyFallback: fallback })
    nativeRequest.fail({ errMsg: "openCustomerServiceChat:fail" })
    expect(jest.getTimerCount()).toBe(1)
    cancelCustomerServiceRequest(page)
    expect(jest.getTimerCount()).toBe(0)
    jest.runOnlyPendingTimers()
    expect(fallback).not.toHaveBeenCalled()
  })

  test.each(["cancel", "page_changed", "request_cancelled", "superseded"])("native failure after %s does not trigger fallback", (reason) => {
    const { openCustomerService, cancelCustomerServiceRequest } = setup()
    const config = { wxKfCorpId: "ww123456", wxKfExtInfo: "https://work.weixin.qq.com/kfid/sample" }
    const nativeRequests = []
    global.wx = { nextTick: (callback) => callback(),
      cloud: { callFunction: ({ success }) => success({ result: { ok: true, config } }) },
      openCustomerServiceChat: (options) => nativeRequests.push(options), showToast: jest.fn() }
    const page = {}
    global.getCurrentPages = () => [page]
    const fallback = jest.fn()
    const cancel = openCustomerService({ page, onLegacyFallback: fallback })
    if (reason === "page_changed") global.getCurrentPages = () => [{}]
    if (reason === "request_cancelled") cancel()
    if (reason === "superseded") openCustomerService({ page, onLegacyFallback: fallback })
    nativeRequests[0].fail({ errMsg: reason === "cancel" ? "openCustomerServiceChat:fail cancel" : "openCustomerServiceChat:fail" })
    expect(fallback).not.toHaveBeenCalled()
    expect(wx.showToast).not.toHaveBeenCalled()
    cancelCustomerServiceRequest(page)
  })

  test("late config cannot open chat or fallback on another page", () => {
    const { openCustomerService } = setup()
    let request
    global.wx = { cloud: { callFunction: (options) => { request = options } }, openCustomerServiceChat: jest.fn() }
    const page = {}
    global.getCurrentPages = () => [page]
    const fallback = jest.fn()
    openCustomerService({ page, onLegacyFallback: fallback })
    global.getCurrentPages = () => [{}]
    request.success({ result: { ok: true, config: { wxKfCorpId: "ww123456", wxKfExtInfo: "https://work.weixin.qq.com/kfid/sample" } } })
    expect(wx.openCustomerServiceChat).not.toHaveBeenCalled()
    expect(fallback).not.toHaveBeenCalled()
  })

  test("unload cleanup cancels configuration request timers and callbacks", () => {
    jest.useFakeTimers()
    const { openCustomerService, cancelCustomerServiceRequest } = setup()
    let request
    global.wx = { cloud: { callFunction: (options) => { request = options } } }
    const page = {}
    const fallback = jest.fn()
    openCustomerService({ page, onLegacyFallback: fallback })
    cancelCustomerServiceRequest(page)
    expect(jest.getTimerCount()).toBe(0)
    request.fail(new Error("late"))
    expect(fallback).not.toHaveBeenCalled()
  })
})
