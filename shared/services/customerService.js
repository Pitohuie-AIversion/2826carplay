const { trackEvent } = require("./analytics")
const { requestOperationConfig } = require("./operationConfigRequest")
const { beginPageNativeAction, isPageNativeActionActive } = require("../core/pageNativeAction")
const { isCustomerServiceCorpId, isCustomerServiceUrl } = require("../domains/serviceConfig")

const CUSTOMER_SERVICE_CHAT_TIMEOUT_MS = 10 * 1000

function hasWxKfConfig(config) {
  const cfg = config && typeof config === "object" ? config : {}
  return isCustomerServiceCorpId(cfg.wxKfCorpId) && isCustomerServiceUrl(cfg.wxKfExtInfo)
}

function openWxKfChat(config, context) {
  return Boolean(startWxKfChat(config, context, false))
}

// Only the managed flow owns a timeout and a way to cancel it on page unload.
function startWxKfChat(config, context, watchTimeout) {
  if (typeof wx !== "undefined" && typeof wx.openCustomerServiceChat === "function") {
    if (!hasWxKfConfig(config)) {
      return false
    }
    const corpId = String(config.wxKfCorpId || "").trim()
    const extInfo = String(config.wxKfExtInfo || "").trim()
    const ctx = context && typeof context === "object" ? context : {}
    const page = ctx.page || null
    const action = page ? beginPageNativeAction(page, { requireCurrent: true }) : null
    let settled = false
    let timer = null
    const finish = () => {
      if (settled) return false
      settled = true
      if (timer !== null) clearTimeout(timer)
      timer = null
      return true
    }
    const openArgs = {
      corpId,
      extInfo: { url: extInfo },
      success: finish,
      fail: (error) => {
        if (!finish()) return
        const message = error && (error.errMsg || error.message)
        if (message && /cancel/i.test(String(message))) return
        if (action && page && !isPageNativeActionActive(page, action)) return
        if (typeof ctx.onFailure === "function") {
          ctx.onFailure(error)
          return
        }
        if (typeof wx.showToast === "function") {
          wx.showToast({ title: "暂时无法打开客服会话", icon: "none" })
        }
      }
    }
    if (watchTimeout) {
      timer = setTimeout(() => openArgs.fail({ code: "TIMEOUT" }), CUSTOMER_SERVICE_CHAT_TIMEOUT_MS)
    }
    try {
      wx.openCustomerServiceChat(openArgs)
    } catch (error) {
      openArgs.fail(error)
    }
    return finish
  }
  return false
}

function openCustomerService(context) {
  const ctx = context && typeof context === "object" ? context : {}
  const page = ctx.page || null
  const vehicleId = ctx.vehicleId || ""
  const bookingId = ctx.bookingId || ""
  const source = ctx.source || ""
  const force = ctx.force === true
  const onLegacyFallback = typeof ctx.onLegacyFallback === "function" ? ctx.onLegacyFallback : null
  const action = page ? beginPageNativeAction(page, { requireCurrent: true, exclusiveKey: "customerService" }) : null
  let cancelled = false
  let cancelConfig = null
  let cancelChat = null
  let cancelFallbackConfig = null
  const isActive = () => !cancelled && (!page || isPageNativeActionActive(page, action))
  cancelCustomerServiceRequest(page)
  const cancel = () => {
    cancelled = true
    if (cancelConfig) cancelConfig()
    if (cancelChat) cancelChat()
    if (cancelFallbackConfig) cancelFallbackConfig()
  }
  if (page) page._cancelCustomerServiceRequest = cancel
  const fallback = (config) => {
    if (isActive() && onLegacyFallback) onLegacyFallback(config)
  }
  const refreshFallback = () => {
    if (!isActive()) return
    // Native chat can fail after a newer configuration has cleared the phone.
    // Read the current snapshot instead of restoring the one used to open chat.
    cancelFallbackConfig = requestOperationConfig({
      force,
      onSuccess: fallback,
      onFailure: () => fallback(null),
      onInvalidated: () => fallback(null)
    })
    if (cancelled) cancelFallbackConfig()
  }

  trackEvent("kf_chat", vehicleId, { channel: "miniprogram", scene: source || "page", contentId: bookingId || vehicleId || "" })

  cancelConfig = requestOperationConfig({
    force,
    onSuccess: (config) => {
      if (!isActive()) return
      if (typeof ctx.onConfig === "function") ctx.onConfig(config)
      if (!isActive()) return
      cancelChat = startWxKfChat(config, {
        page, onFailure: onLegacyFallback ? refreshFallback : undefined
      }, Boolean(onLegacyFallback))
      if (!cancelChat) fallback(config)
      else if (cancelled) cancelChat()
    },
    onFailure: () => fallback(null),
    onInvalidated: () => fallback(null)
  })
  if (cancelled) cancelConfig()
  return cancel
}

function cancelCustomerServiceRequest(page) {
  if (page && typeof page._cancelCustomerServiceRequest === "function") {
    page._cancelCustomerServiceRequest()
    page._cancelCustomerServiceRequest = null
  }
}

function resolveCustomerServiceAvailability(config, callback) {
  const done = (result) => {
    if (typeof callback === "function") callback(result)
  }
  if (config && typeof config === "object") {
    done({
      hasWxKf: hasWxKfConfig(config),
      config
    })
    return
  }
  requestOperationConfig({
    onSuccess: (latest) => {
      done({
        hasWxKf: hasWxKfConfig(latest),
        config: latest
      })
    },
    onFailure: () => {
      done({ hasWxKf: false, config: null })
    }
  })
}

module.exports = {
  CUSTOMER_SERVICE_CHAT_TIMEOUT_MS,
  hasWxKfConfig,
  cancelCustomerServiceRequest,
  openCustomerService,
  openWxKfChat,
  resolveCustomerServiceAvailability
}
