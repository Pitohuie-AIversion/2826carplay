const STORAGE_KEY_MAP = "image_cache_url_map_v1"
const STORAGE_KEY_META = "image_cache_meta_v1"
const STORAGE_KEY_CONFIRMED = "image_cache_confirmed_v1"
const MAX_MEMORY_CACHE = 80
const MAX_LOCAL_CACHE = 120
const MAX_CONFIRMED_URLS = 120
const MAX_CONCURRENT_DOWNLOADS = 3
const DOWNLOAD_TIMEOUT_MS = 20 * 1000

function createLRU(max) {
  const map = new Map()
  return {
    get(key) {
      if (!map.has(key)) return undefined
      const value = map.get(key)
      map.delete(key)
      map.set(key, value)
      return value
    },
    set(key, value) {
      if (map.has(key)) map.delete(key)
      map.set(key, value)
      while (map.size > max) {
        const firstKey = map.keys().next().value
        map.delete(firstKey)
      }
    },
    has(key) {
      return map.has(key)
    },
    delete(key) {
      return map.delete(key)
    },
    keys() {
      return Array.from(map.keys())
    },
    size() {
      return map.size
    },
    oldestKey() {
      return map.keys().next().value
    }
  }
}

const memoryCache = createLRU(MAX_MEMORY_CACHE)

let urlMap = null
let cacheMeta = null
let confirmedUrls = null
let pendingDownloads = new Map()
let downloadQueue = []
let activeDownloads = 0
let cacheGeneration = 0

function loadUrlMap() {
  if (urlMap !== null) return urlMap
  try {
    const raw = wx.getStorageSync(STORAGE_KEY_MAP)
    urlMap = raw && typeof raw === "object" ? raw : {}
  } catch (e) {
    urlMap = {}
  }
  return urlMap
}

function saveUrlMap() {
  try {
    wx.setStorageSync(STORAGE_KEY_MAP, urlMap || {})
  } catch (e) {}
}

function loadCacheMeta() {
  if (cacheMeta !== null) return cacheMeta
  try {
    const raw = wx.getStorageSync(STORAGE_KEY_META)
    cacheMeta = raw && typeof raw === "object" ? raw : {}
  } catch (e) {
    cacheMeta = {}
  }
  return cacheMeta
}

function saveCacheMeta() {
  try {
    wx.setStorageSync(STORAGE_KEY_META, cacheMeta || {})
  } catch (e) {}
}

function loadConfirmedUrls() {
  if (confirmedUrls !== null) return confirmedUrls
  try {
    const raw = wx.getStorageSync(STORAGE_KEY_CONFIRMED)
    confirmedUrls = Array.isArray(raw) ? new Set(raw.slice(-MAX_CONFIRMED_URLS)) : new Set()
  } catch (e) {
    confirmedUrls = new Set()
  }
  return confirmedUrls
}

function saveConfirmedUrls() {
  if (!confirmedUrls) return
  while (confirmedUrls.size > MAX_CONFIRMED_URLS) {
    confirmedUrls.delete(confirmedUrls.values().next().value)
  }
  try {
    const list = Array.from(confirmedUrls)
    const trimmed = list.length > MAX_CONFIRMED_URLS ? list.slice(list.length - MAX_CONFIRMED_URLS) : list
    wx.setStorageSync(STORAGE_KEY_CONFIRMED, trimmed)
  } catch (e) {}
}

function touchMeta(url) {
  loadCacheMeta()
  const entry = cacheMeta[url] || { createdAt: Date.now(), hits: 0 }
  entry.lastAccessedAt = Date.now()
  entry.hits = Number(entry.hits || 0) + 1
  cacheMeta[url] = entry
  saveCacheMeta()
}

function removeCacheEntries(urls) {
  if (!urls.length) return
  loadUrlMap()
  loadCacheMeta()
  const confirmed = loadConfirmedUrls()
  const paths = new Set()
  urls.forEach((url) => {
    if (urlMap[url]) paths.add(urlMap[url])
    delete urlMap[url]
    delete cacheMeta[url]
    memoryCache.delete(url)
    confirmed.delete(url)
  })
  // Multiple URLs can share a saved file. Only unlink its last reference.
  Object.values(urlMap).forEach((path) => paths.delete(path))
  paths.forEach((path) => confirmed.delete(path))
  saveUrlMap()
  saveCacheMeta()
  saveConfirmedUrls()
  paths.forEach(removeLocalFile)
}

function removeLocalFile(localPath) {
  if (localPath) {
    try {
      if (typeof wx !== "undefined") {
        if (typeof wx.removeSavedFile === "function") {
          wx.removeSavedFile({
            filePath: localPath,
            fail: () => {}
          })
        } else if (typeof wx.getFileSystemManager === "function") {
          const fs = wx.getFileSystemManager()
          if (fs && typeof fs.unlink === "function") {
            fs.unlink({
              filePath: localPath,
              fail: () => {}
            })
          }
        }
      }
    } catch (e) {}
  }
}

function evictIfNeeded() {
  loadUrlMap()
  loadCacheMeta()
  const urls = Object.keys(urlMap || {})
  if (urls.length <= MAX_LOCAL_CACHE) return
  const sorted = urls
    .map((url) => ({
      url,
      lastAccessedAt: Number((cacheMeta[url] && cacheMeta[url].lastAccessedAt) || 0)
    }))
    .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt)
  removeCacheEntries(sorted.slice(0, urls.length - MAX_LOCAL_CACHE).map((item) => item.url))
}

function isCloudUrl(url) {
  return typeof url === "string" && url.indexOf("cloud://") === 0
}

function isRemoteUrl(url) {
  return typeof url === "string" && (url.indexOf("http://") === 0 || url.indexOf("https://") === 0)
}

/**
 * 为支持腾讯云数据万象 (CI) 的图片 URL 注入动态裁剪与 WebP 参数
 * @param {string} url 原始图片地址
 * @param {object} [options] 处理参数
 * @param {number} [options.width] 目标宽度 (px)
 * @param {number} [options.height] 目标高度 (px)
 * @param {number} [options.quality=82] 压缩质量 (1-100)
 * @param {string} [options.format='webp'] 目标格式 ('webp', 'jpg' 等)
 * @param {string} [options.mode='thumbnail'] 缩放模式 ('thumbnail' | 'cut')
 * @returns {string} 优化后的图片地址
 */
function formatOptimizedImageUrl(url, options = {}) {
  if (!url || typeof url !== "string") return ""
  if (
    url.startsWith("wxfile://") ||
    url.startsWith("http://usr/") ||
    url.startsWith("http://tmp/") ||
    url.startsWith("/") ||
    url.startsWith("data:")
  ) {
    return url
  }
  if (url.includes("imageMogr2")) return url

  const { width, height, quality = 82, format = "webp", mode = "thumbnail" } = options
  const params = []

  if (width && height) {
    if (mode === "cut") {
      params.push(`cut/${width}x${height}`)
    } else {
      params.push(`thumbnail/${width}x${height}`)
    }
  } else if (width) {
    params.push(`thumbnail/${width}x`)
  } else if (height) {
    params.push(`thumbnail/x${height}`)
  }

  if (format) {
    params.push(`format/${format}`)
  }
  if (quality) {
    params.push(`quality/${quality}`)
  }

  if (params.length === 0) return url

  const mogr = `imageMogr2/${params.join("/")}`
  const separator = url.includes("?") ? "&" : "?"
  return `${url}${separator}${mogr}`
}

function shouldCache(url) {
  return isCloudUrl(url) || isRemoteUrl(url)
}

function isLocalPath(path) {
  if (typeof path !== "string" || !path) return false
  return (
    path.startsWith("wxfile://") ||
    path.startsWith("http://usr/") ||
    path.startsWith("http://tmp/") ||
    path.startsWith("/")
  )
}

function isLocalFileAccessible(path) {
  if (!isLocalPath(path)) return true
  if (typeof path === "string" && (path.startsWith("/assets/") || path.startsWith("/images/") || path.startsWith("/static/"))) {
    return true
  }
  if (typeof wx === "undefined" || typeof wx.getFileSystemManager !== "function") return true
  try {
    const fs = wx.getFileSystemManager()
    if (fs && typeof fs.accessSync === "function") {
      fs.accessSync(path)
      return true
    }
    return true
  } catch (e) {
    return false
  }
}

function processDownloadQueue() {
  if (activeDownloads >= MAX_CONCURRENT_DOWNLOADS || downloadQueue.length === 0) {
    return
  }
  const next = downloadQueue.shift()
  if (!next) return
  activeDownloads++
  executeDownload(next.url, next.options)
    .then((result) => {
      activeDownloads--
      next.resolve(result)
      processDownloadQueue()
    })
    .catch((err) => {
      activeDownloads--
      next.reject(err)
      processDownloadQueue()
    })
}

function enqueueDownload(url, options) {
  const priority = Number(options && options.priority) || 0
  return new Promise((resolve, reject) => {
    downloadQueue.push({ url, options: { ...options, generation: cacheGeneration }, resolve, reject, priority })
    downloadQueue.sort((a, b) => b.priority - a.priority)
    processDownloadQueue()
  })
}

function executeDownload(url, options) {
  return new Promise((resolve, reject) => {
    let settled = false
    let timer = null

    const finish = (ok, value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (ok) resolve(value)
      else reject(value)
    }

    timer = setTimeout(() => {
      finish(false, new Error("image download timeout"))
    }, DOWNLOAD_TIMEOUT_MS)

    const handleSuccess = (tempFilePath) => {
      if (settled) return
      if (options.generation !== cacheGeneration) {
        finish(false, new Error("image cache cleared"))
        return
      }
      try {
        const fs = wx.getFileSystemManager()
        fs.saveFile({
          tempFilePath,
          success: (saveRes) => {
            const savedPath = saveRes.savedFilePath
            if (settled || options.generation !== cacheGeneration) {
              if (!Object.values(loadUrlMap()).includes(savedPath)) removeLocalFile(savedPath)
              finish(false, new Error("image cache cleared"))
              return
            }
            if (!savedPath) {
              finish(true, { localPath: tempFilePath, cached: false, temp: true })
              return
            }
            loadUrlMap()
            loadCacheMeta()
            urlMap[url] = savedPath
            cacheMeta[url] = {
              createdAt: Date.now(),
              lastAccessedAt: Date.now(),
              hits: 1
            }
            saveUrlMap()
            saveCacheMeta()
            memoryCache.set(url, savedPath)
            evictIfNeeded()
            finish(true, { localPath: savedPath, cached: false })
          },
          fail: (err) => {
            if (options.generation !== cacheGeneration) finish(false, new Error("image cache cleared"))
            else finish(true, { localPath: tempFilePath, cached: false, temp: true })
          }
        })
      } catch (e) {
        finish(true, { localPath: tempFilePath, cached: false, temp: true })
      }
    }

    if (isCloudUrl(url) && wx.cloud && typeof wx.cloud.downloadFile === "function") {
      try {
        wx.cloud.downloadFile({
          fileID: url,
          success: (res) => {
            if (res && res.tempFilePath) {
              handleSuccess(res.tempFilePath)
            } else {
              finish(false, new Error("cloud download missing tempFilePath"))
            }
          },
          fail: (err) => finish(false, err || new Error("cloud download failed"))
        })
      } catch (e) {
        finish(false, e)
      }
      return
    }

    if (isRemoteUrl(url)) {
      try {
        const downloadUrl =
          options && options.imageTransform ? formatOptimizedImageUrl(url, options.imageTransform) : url
        wx.downloadFile({
          url: downloadUrl,
          success: (res) => {
            if (res && res.statusCode === 200 && res.tempFilePath) {
              handleSuccess(res.tempFilePath)
            } else {
              finish(false, new Error("download failed: " + (res && res.statusCode)))
            }
          },
          fail: (err) => finish(false, err || new Error("download failed"))
        })
      } catch (e) {
        finish(false, e)
      }
      return
    }

    finish(false, new Error("unsupported url type"))
  })
}

function resolveImage(url, options) {
  if (!shouldCache(url)) {
    return Promise.resolve({ localPath: url, cached: false, local: true })
  }

  if (memoryCache.has(url)) {
    const localPath = memoryCache.get(url)
    if (isLocalFileAccessible(localPath)) {
      touchMeta(url)
      return Promise.resolve({ localPath, cached: true, local: true })
    }
    memoryCache.delete(url)
  }

  loadUrlMap()
  const savedPath = urlMap[url]
  if (savedPath) {
    if (isLocalFileAccessible(savedPath)) {
      memoryCache.set(url, savedPath)
      touchMeta(url)
      return Promise.resolve({ localPath: savedPath, cached: true, local: true })
    }
    removeCacheEntries([url])
  }

  if (pendingDownloads.has(url)) {
    return pendingDownloads.get(url)
  }

  const priority = Number(options && options.priority) || 0
  const promise = enqueueDownload(url, { priority })
  pendingDownloads.set(url, promise)
  const releasePending = () => {
    if (pendingDownloads.get(url) === promise) pendingDownloads.delete(url)
  }
  promise.then(releasePending, releasePending)
  return promise
}

function preloadImages(urls, options) {
  const priority = Number(options && options.priority) || 0
  const list = Array.isArray(urls) ? urls : []
  const promises = list
    .filter((url) => shouldCache(url))
    .map((url) => {
      if (memoryCache.has(url)) {
        const localPath = memoryCache.get(url)
        if (isLocalFileAccessible(localPath)) {
          touchMeta(url)
          return Promise.resolve({ localPath, cached: true })
        }
        memoryCache.delete(url)
      }
      loadUrlMap()
      if (urlMap[url]) {
        const saved = urlMap[url]
        if (isLocalFileAccessible(saved)) {
          memoryCache.set(url, saved)
          touchMeta(url)
          return Promise.resolve({ localPath: saved, cached: true })
        }
        removeCacheEntries([url])
      }
      return resolveImage(url, { priority }).catch(() => null)
    })
  return Promise.all(promises)
}

function getCachedPath(url) {
  if (!url) return url
  if (memoryCache.has(url)) {
    const localPath = memoryCache.get(url)
    if (isLocalFileAccessible(localPath)) {
      return localPath
    }
    memoryCache.delete(url)
  }
  loadUrlMap()
  const saved = urlMap[url]
  if (saved) {
    if (isLocalFileAccessible(saved)) {
      memoryCache.set(url, saved)
      touchMeta(url)
      return saved
    }
    removeCacheEntries([url])
  }
  return url
}

function clearExpiredCache(maxAgeMs) {
  loadCacheMeta()
  loadUrlMap()
  const now = Date.now()
  const maxAge = Number(maxAgeMs) || 7 * 24 * 60 * 60 * 1000
  const urls = Object.keys(urlMap || {})
  removeCacheEntries(urls.filter((url) => {
    const meta = cacheMeta[url] || {}
    const last = Number(meta.lastAccessedAt || meta.createdAt || 0)
    return last && now - last > maxAge
  }))
}

function clearAllCache() {
  cacheGeneration++
  const queued = downloadQueue
  downloadQueue = []
  queued.forEach((item) => item.reject(new Error("image cache cleared")))
  pendingDownloads.clear()
  const paths = new Set(Object.values(loadUrlMap()))
  urlMap = {}
  cacheMeta = {}
  memoryCache.keys().forEach((key) => memoryCache.delete(key))
  loadConfirmedUrls().clear()
  saveUrlMap()
  saveCacheMeta()
  saveConfirmedUrls()
  paths.forEach(removeLocalFile)
}

function getCacheStats() {
  loadUrlMap()
  loadCacheMeta()
  return {
    memoryCount: memoryCache.size(),
    localCount: Object.keys(urlMap || {}).length,
    queueLength: downloadQueue.length,
    activeDownloads
  }
}

function isImageLocallyCached(url) {
  if (!url || typeof url !== "string") return false
  const cached = getCachedPath(url)
  return Boolean(cached && cached !== url)
}

function isImageLoaded(url) {
  if (!url || typeof url !== "string") return false
  if (isImageLocallyCached(url)) return true
  const set = loadConfirmedUrls()
  if (set.has(url)) return true
  const cached = getCachedPath(url)
  if (cached && set.has(cached)) return true
  return false
}

function markImageLoaded(url) {
  if (!url || typeof url !== "string") return
  const set = loadConfirmedUrls()
  set.delete(url)
  set.add(url)
  const cached = getCachedPath(url)
  if (cached && cached !== url) {
    set.delete(cached)
    set.add(cached)
  }
  saveConfirmedUrls()
}

function unmarkImageLoaded(url) {
  if (!url || typeof url !== "string") return
  const set = loadConfirmedUrls()
  set.delete(url)
  const cached = getCachedPath(url)
  if (cached && cached !== url) {
    set.delete(cached)
  }
  // An existing file can still fail image decoding; a retry must download it again.
  loadUrlMap()
  const keys = Object.keys(urlMap).filter((key) => key === url || urlMap[key] === url)
  if (keys.length) removeCacheEntries(keys)
  else saveConfirmedUrls()
}

module.exports = {
  formatOptimizedImageUrl,
  resolveImage,
  preloadImages,
  getCachedPath,
  isImageLoaded,
  isImageLocallyCached,
  markImageLoaded,
  unmarkImageLoaded,
  clearExpiredCache,
  clearAllCache,
  getCacheStats
}
