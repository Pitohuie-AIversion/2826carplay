// Only public, bounded snapshots may reach Storage. All other keys (including
// permissions, bookings and handover URLs) stay in process memory.
const GARAGE_KEY = "vehicle:garage:latest"
const CONFIG_KEY = "config:operation"
const storageKeys = new Map([
  [GARAGE_KEY, "garage_last_snapshot"],
  [CONFIG_KEY, "public_operation_config_v2"]
])
const MAX_ENTRIES = 80
const memoryCache = new Map()
const failedRemovals = new Set()

function remember(key, entry) {
  memoryCache.delete(key)
  memoryCache.set(key, entry)
  if (memoryCache.size > MAX_ENTRIES) memoryCache.delete(memoryCache.keys().next().value)
}

const pendingPromises = new Map()
const revisions = new Map()
const invalidationObservers = new Set()
let epoch = 0
let sequence = 0

// Callback-based services can own reads outside pendingPromises. Notify those
// consumers even if the key has not received its first successful value yet.
function onCacheInvalidation(key, listener) {
  const observer = { key, listener }
  invalidationObservers.add(observer)
  return () => invalidationObservers.delete(observer)
}

function notifyInvalidation(matches, context) {
  for (const observer of Array.from(invalidationObservers)) {
    if (invalidationObservers.has(observer) && matches(observer.key)) {
      try { observer.listener(context) } catch (error) { /* Do not strand other readers. */ }
    }
  }
}

function getCacheRevision(prefix) {
  return revisions.get(prefix) || epoch
}

function removeStored(key) {
  const name = storageKeys.get(key)
  if (!name || typeof wx === "undefined") return
  failedRemovals.add(key)
  try {
    if (typeof wx.removeStorageSync === "function") wx.removeStorageSync(name)
    else if (typeof wx.setStorageSync === "function") wx.setStorageSync(name, null)
    else return
    failedRemovals.delete(key)
  } catch (error) { /* Storage is optional. */ }
}

function restore(key) {
  const name = storageKeys.get(key)
  if (!name || failedRemovals.has(key) || typeof wx === "undefined" || !wx.getStorageSync) return
  try {
    const entry = wx.getStorageSync(name)
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return
    if (key === GARAGE_KEY) {
      if (!Array.isArray(entry.cars) || !entry.filters || !Number.isFinite(entry.savedAt)) return
      return { data: entry, timestamp: entry.savedAt }
    }
    if (Number.isFinite(entry.timestamp) && entry.data && typeof entry.data === "object" && !Array.isArray(entry.data)) {
      return { ...entry, restored: true }
    }
  } catch (error) { /* Fall back to a live read. */ }
}

function getCached(key, ttlMs) {
  const entry = memoryCache.get(key) || restore(key)
  if (!entry) return undefined
  const age = Date.now() - entry.timestamp
  if (age < 0 || (ttlMs > 0 && age >= ttlMs)) {
    memoryCache.delete(key)
    removeStored(key)
    return undefined
  }
  remember(key, entry)
  return entry.data
}

function setCache(key, data, revision) {
  pendingPromises.delete(key)
  const entry = { data, timestamp: key === GARAGE_KEY ? data.savedAt : Date.now() }
  if (Number.isSafeInteger(revision)) entry.revision = revision
  remember(key, entry)
  const name = storageKeys.get(key)
  if (!name || typeof wx === "undefined" || !wx.setStorageSync) return
  try {
    wx.setStorageSync(name, key === GARAGE_KEY ? data : entry)
    failedRemovals.delete(key)
  } catch (error) {
    // Never restore an older successful write after a quota error.
    removeStored(key)
  }
}

function getCacheMetadata(key) {
  const entry = memoryCache.get(key)
  return { restored: !!(entry && entry.restored), revision: entry && entry.revision }
}

function evict(key) {
  memoryCache.delete(key)
  pendingPromises.delete(key)
  removeStored(key)
}

function invalidateCachePrefix(prefix, context) {
  if (typeof prefix !== "string" || !prefix) return
  const keys = new Set([...memoryCache.keys(), ...pendingPromises.keys(), ...storageKeys.keys()])
  for (const key of keys) {
    if (typeof key === "string" && key.startsWith(prefix)) evict(key)
  }
  const domain = prefix.split(":")[0] + ":"
  revisions.set(domain, ++sequence)
  notifyInvalidation(key => key.startsWith(prefix), context)
}

function invalidateCache(key, context) {
  if (typeof key === "string") {
    evict(key)
    revisions.set(key.split(":")[0] + ":", ++sequence)
    notifyInvalidation(candidate => candidate === key, context)
    return
  }
  memoryCache.clear()
  pendingPromises.clear()
  storageKeys.forEach((_, name) => removeStored(name))
  epoch = ++sequence
  revisions.clear()
  notifyInvalidation(() => true)
}

function invalidateBookingData() {
  for (const prefix of ["booking:", "calendar:", "vehicle:"]) invalidateCachePrefix(prefix)
}

function fetchWithCache(key, fetcher, ttlMs = 5 * 60 * 1000) {
  const cached = getCached(key, ttlMs)
  if (cached !== undefined) {
    return Promise.resolve(cached)
  }

  if (pendingPromises.has(key)) {
    return pendingPromises.get(key)
  }

  const promise = Promise.resolve()
    .then(() => fetcher())
    .then((data) => {
      if (pendingPromises.get(key) === promise) {
        setCache(key, data)
      }
      return data
    })
    .finally(() => {
      if (pendingPromises.get(key) === promise) {
        pendingPromises.delete(key)
      }
    })

  pendingPromises.set(key, promise)
  return promise
}

module.exports = {
  fetchWithCache,
  getCacheMetadata,
  getCached,
  setCache,
  invalidateCache, invalidateCachePrefix, onCacheInvalidation, getCacheRevision, invalidateBookingData,
  GARAGE_KEY, CONFIG_KEY
}
