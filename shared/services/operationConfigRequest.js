const { requestCloudRead } = require("./cloudReadRequest")
const { getCached, getCacheMetadata, setCache, invalidateCache, onCacheInvalidation, CONFIG_KEY: OPERATION_CONFIG_CACHE_KEY } = require("./cloudDataCache")

const OPERATION_CONFIG_TIMEOUT_MS = 10 * 1000
const OPERATION_CONFIG_CACHE_TTL_MS = 10 * 60 * 1000 // 10 minutes

let lastWxEnv = typeof wx !== "undefined" ? wx : null
let cacheRevision = 0
let latestRequestId = 0
let latestCompletedRequestId = 0
let cachedStoredRevision = null
const invalidationListeners = new Set()

// Old cloud deployments and cached snapshots can still contain the former brand.
// Normalize display copy only; identifiers, contact details and addresses stay intact.
function normalizeConfigBranding(config) {
  const result = { ...config }
  const normalizeText = (text) => text.replace(/极境车库/g, "爱迦租车").replace(/极境/g, "爱迦")
  const displayFields = [
    "brandName", "mineUserDesc", "garagePageTitle", "garagePageSubtitle",
    "announcementText", "faqContent", "rulesContent", "bookingPrivacyTip"
  ]
  displayFields.forEach((key) => {
    if (typeof result[key] === "string") result[key] = normalizeText(result[key])
  })
  if (config.rentalTerms && typeof config.rentalTerms === "object" && !Array.isArray(config.rentalTerms)) {
    result.rentalTerms = { ...config.rentalTerms }
    const rentalFields = [
      "includedText", "protectionText", "serviceFeeText", "deliveryFeeText", "depositText",
      "cancellationText", "overtimeText", "energyText", "estimateDisclaimer"
    ]
    rentalFields.forEach((key) => {
      if (typeof result.rentalTerms[key] === "string") result.rentalTerms[key] = normalizeText(result.rentalTerms[key])
    })
  }
  return result
}

function clearOperationConfigCache() {
  invalidateCache(OPERATION_CONFIG_CACHE_KEY)
}

// Kept for the lifetime of this service, not tied to any page instance.
onCacheInvalidation(OPERATION_CONFIG_CACHE_KEY, context => {
  const upToRequestId = context && context.upToRequestId
  if (upToRequestId === undefined) {
    cacheRevision += 1
    latestCompletedRequestId = 0
  }
  cachedStoredRevision = null
  for (const listener of Array.from(invalidationListeners)) {
    try { listener(upToRequestId) } catch (error) {
      // A consumer callback cannot prevent cancellation of the other reads.
    }
  }
})

function checkWxEnvReset() {
  const currentWx = typeof wx !== "undefined" ? wx : null
  if (currentWx !== lastWxEnv) {
    lastWxEnv = currentWx
    clearOperationConfigCache()
  }
}

function requestOperationConfig(input) {
  checkWxEnvReset()
  const options = input && typeof input === "object" ? input : {}
  const force = Boolean(options.force)
  const revision = cacheRevision

  // 1. 优先读取有效缓存
  const cached = getCached(OPERATION_CONFIG_CACHE_KEY, OPERATION_CONFIG_CACHE_TTL_MS)
  const metadata = getCacheMetadata(OPERATION_CONFIG_CACHE_KEY)
  if (cached && Number.isSafeInteger(metadata.revision)) cachedStoredRevision = metadata.revision
  // After a cold start, only preview public copy. Always verify actionable
  // details (e.g. service phone and chat link) before delivering onSuccess.
  if (cached && !force && metadata.restored && typeof options.onPreview === "function") {
    options.onPreview(normalizeConfigBranding(cached))
  }
  if (cached && !force && !metadata.restored) {
    let cancelled = false
    let deliveryTimer = null
    let cancelRefresh = null
    const cancel = () => {
      cancelled = true
      if (deliveryTimer !== null) clearTimeout(deliveryTimer)
      if (cancelRefresh) cancelRefresh()
      invalidationListeners.delete(invalidate)
    }
    const invalidate = () => {
      if (cancelled) return
      cancel()
      if (typeof options.onInvalidated === "function") options.onInvalidated()
    }
    invalidationListeners.add(invalidate)
    const deliver = () => {
      invalidationListeners.delete(invalidate)
      if (cancelled || revision !== cacheRevision) return
      // Recheck at delivery: a refresh may have replaced the snapshot, or its
      // TTL may have expired while the page was waiting for the next tick.
      const current = getCached(OPERATION_CONFIG_CACHE_KEY, OPERATION_CONFIG_CACHE_TTL_MS)
      if (!current) cancelRefresh = requestOperationConfig(options)
      else if (typeof options.onSuccess === "function") options.onSuccess(normalizeConfigBranding(current))
    }
    if (typeof wx !== "undefined" && typeof wx.nextTick === "function") {
      wx.nextTick(deliver)
    } else {
      deliveryTimer = setTimeout(deliver, 0)
    }
    return cancel
  }

  let settled = false
  let cancelled = false
  let cancelRead = null
  const requestId = ++latestRequestId

  const finish = (callback) => {
    if (settled) {
      return false
    }
    settled = true
    invalidationListeners.delete(invalidate)
    if (cancelRead) cancelRead()
    if (typeof callback === "function") {
      callback()
    }
    return true
  }
  const fail = (reason) => {
    if (settled) return
    if (revision !== cacheRevision) {
      finish()
      return
    }
    const current = getCached(OPERATION_CONFIG_CACHE_KEY, OPERATION_CONFIG_CACHE_TTL_MS)
    if (requestId < latestCompletedRequestId && current) {
      finish(() => {
        if (typeof options.onSuccess === "function") options.onSuccess(normalizeConfigBranding(current))
      })
      return
    }
    finish(() => {
      // A failed explicit refresh must not make old contact details or terms
      // appear valid again on the next page visit.
      if (force && requestId >= latestCompletedRequestId) invalidateCache(OPERATION_CONFIG_CACHE_KEY, { upToRequestId: requestId })
      if (!cancelled && typeof options.onFailure === "function") {
        options.onFailure(reason)
      }
    })
  }
  const cancel = () => {
    cancelled = true
    finish()
  }
  const invalidate = (upToRequestId) => {
    if (upToRequestId === undefined || requestId <= upToRequestId) finish(options.onInvalidated)
  }
  invalidationListeners.add(invalidate)

  cancelRead = requestCloudRead({
    timeoutMs: OPERATION_CONFIG_TIMEOUT_MS,
    name: "operationConfigGet",
    data: { requireStoredConfig: true },
    onSuccess: (result) => {
      if (settled) return
      if (revision !== cacheRevision) {
        cancel()
        return
      }
      if (!result || !result.ok || !result.config || typeof result.config !== "object" || Array.isArray(result.config)) {
        fail({
          code: (result && result.code) || "INVALID_RESULT",
          message: result && result.message
        })
        return
      }
      finish(() => {
        const current = getCached(OPERATION_CONFIG_CACHE_KEY, OPERATION_CONFIG_CACHE_TTL_MS)
        const storedRevision = Number.isSafeInteger(result.revision) && result.revision >= 0 ? result.revision : null
        const olderVersion = storedRevision !== null && cachedStoredRevision !== null && storedRevision < cachedStoredRevision
        const newerVersion = storedRevision !== null && cachedStoredRevision !== null && storedRevision > cachedStoredRevision
        const useCurrent = current && (olderVersion || (!newerVersion && requestId < latestCompletedRequestId))
        const config = normalizeConfigBranding(useCurrent ? current : result.config)
        if (!useCurrent) {
          latestCompletedRequestId = Math.max(latestCompletedRequestId, requestId)
          cachedStoredRevision = storedRevision
          setCache(OPERATION_CONFIG_CACHE_KEY, config, storedRevision)
        }
        if (typeof options.onSuccess === "function") {
          options.onSuccess(config)
        }
      })
    },
    onFailure: fail
  })

  return cancel
}

module.exports = {
  OPERATION_CONFIG_TIMEOUT_MS,
  OPERATION_CONFIG_CACHE_TTL_MS,
  requestOperationConfig,
  clearOperationConfigCache
}
