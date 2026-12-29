function setup(initial = {}) {
  const storage = { ...initial }
  const downloads = []
  const saves = []
  const fs = { accessSync: jest.fn(), saveFile: jest.fn((options) => saves.push(options)) }
  global.wx = {
    getStorageSync: jest.fn((key) => storage[key]),
    setStorageSync: jest.fn((key, value) => { storage[key] = value }),
    getFileSystemManager: jest.fn(() => fs),
    removeSavedFile: jest.fn(),
    downloadFile: jest.fn((options) => downloads.push(options)),
    vibrateShort: jest.fn()
  }
  return { storage, downloads, saves, cache: require("../shared/core/imageCache") }
}

async function flush() {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

describe("图片下载与重试并发", () => {
  beforeEach(() => { jest.resetModules(); jest.useFakeTimers() })
  afterEach(async () => {
    await jest.runAllTimersAsync()
    jest.useRealTimers()
    delete global.wx
    delete global.Page
    delete global.Component
  })

  test("批量过期只写一次各索引，保留在用文件并清理跨会话确认状态", () => {
    const urls = Array.from({ length: 120 }, (_, i) => "https://example.com/" + i)
    const now = Date.now()
    const { cache, storage } = setup({
      image_cache_url_map_v1: Object.fromEntries(urls.map((url, i) => [url, "wxfile://" + (i % 60)])),
      image_cache_meta_v1: Object.fromEntries(urls.map((url, i) => [url, { lastAccessedAt: i ? now - 5000 : now }])),
      image_cache_confirmed_v1: [urls[0], urls[1], "wxfile://0", "wxfile://1"]
    })
    cache.clearExpiredCache(1000)
    expect(storage.image_cache_url_map_v1).toEqual({ [urls[0]]: "wxfile://0" })
    expect(storage.image_cache_meta_v1).toEqual({ [urls[0]]: { lastAccessedAt: now } })
    expect(storage.image_cache_confirmed_v1).toEqual([urls[0], "wxfile://0"])
    expect(wx.setStorageSync).toHaveBeenCalledTimes(3)
    expect(wx.removeSavedFile).toHaveBeenCalledTimes(59)
    expect(wx.removeSavedFile).not.toHaveBeenCalledWith(expect.objectContaining({ filePath: "wxfile://0" }))
    expect(cache.isImageLoaded(urls[1])).toBe(false)
  })

  test("清空缓存时合并同步索引写入和重复文件删除", () => {
    const { cache, storage } = setup({
      image_cache_url_map_v1: { a: "wxfile://1", b: "wxfile://1", c: "wxfile://2" },
      image_cache_meta_v1: { a: {}, b: {}, c: {}, orphan: {} },
      image_cache_confirmed_v1: ["a", "b", "c", "orphan"]
    })
    cache.clearAllCache()
    expect(storage.image_cache_url_map_v1).toEqual({})
    expect(storage.image_cache_meta_v1).toEqual({})
    expect(storage.image_cache_confirmed_v1).toEqual([])
    expect(wx.removeSavedFile).toHaveBeenCalledTimes(2)
    expect(wx.setStorageSync).toHaveBeenCalledTimes(3)
  })

  test("原生下载同步抛错后可重新下载，不保留失败Promise", async () => {
    const { cache, downloads, saves } = setup()
    wx.downloadFile.mockImplementationOnce(() => { throw new Error("not ready") })
    await expect(cache.resolveImage("https://example.com/car.jpg")).rejects.toThrow("not ready")
    const retry = cache.resolveImage("https://example.com/car.jpg")
    expect(wx.downloadFile).toHaveBeenCalledTimes(2)
    downloads[0].success({ statusCode: 200, tempFilePath: "wxfile://temp" })
    saves[0].success({ savedFilePath: "wxfile://retry" })
    await expect(retry).resolves.toMatchObject({ localPath: "wxfile://retry" })
  })

  test("超时保存回调不覆盖重试的新缓存，并移除孤立旧文件", async () => {
    const { cache, downloads, saves } = setup()
    const url = "https://example.com/car.jpg"
    const old = cache.resolveImage(url)
    const rejected = expect(old).rejects.toThrow("timeout")
    downloads[0].success({ statusCode: 200, tempFilePath: "wxfile://old-temp" })
    await jest.advanceTimersByTimeAsync(20000)
    await rejected
    const retry = cache.resolveImage(url)
    downloads[1].success({ statusCode: 200, tempFilePath: "wxfile://new-temp" })
    saves[1].success({ savedFilePath: "wxfile://new" })
    await retry
    saves[0].success({ savedFilePath: "wxfile://old" })
    expect(cache.getCachedPath(url)).toBe("wxfile://new")
    expect(wx.removeSavedFile).toHaveBeenCalledWith(expect.objectContaining({ filePath: "wxfile://old" }))
  })

  test("下载并发上限3，同URL合并请求，超时释放排队任务", async () => {
    const { cache } = setup()
    const first = cache.resolveImage("https://example.com/1.jpg")
    expect(cache.resolveImage("https://example.com/1.jpg")).toBe(first)
    const all = Promise.allSettled([first, ...[2, 3, 4].map((i) => cache.resolveImage(`https://example.com/${i}.jpg`))])
    expect(wx.downloadFile).toHaveBeenCalledTimes(3)
    expect(cache.getCacheStats()).toMatchObject({ activeDownloads: 3, queueLength: 1 })
    await jest.advanceTimersByTimeAsync(20000)
    expect(wx.downloadFile).toHaveBeenCalledTimes(4)
    await jest.advanceTimersByTimeAsync(20000)
    expect((await all).every((item) => item.status === "rejected")).toBe(true)
    expect(cache.getCacheStats()).toMatchObject({ activeDownloads: 0, queueLength: 0 })
  })

  test("清空缓存使待保存结果失效，且旧任务结束不会删除新任务去重记录", async () => {
    const { cache, downloads, saves, storage } = setup({ image_cache_confirmed_v1: ["https://example.com/confirmed.jpg"] })
    const url = "https://example.com/car.jpg"
    const old = cache.resolveImage(url)
    const rejected = expect(old).rejects.toThrow("cleared")
    downloads[0].success({ statusCode: 200, tempFilePath: "wxfile://old-temp" })
    cache.clearAllCache()
    const retry = cache.resolveImage(url)
    saves[0].success({ savedFilePath: "wxfile://old" })
    await rejected
    expect(cache.getCachedPath(url)).toBe(url)
    expect(cache.resolveImage(url)).toBe(retry)
    expect(storage.image_cache_confirmed_v1).toEqual([])
    downloads[1].success({ statusCode: 200, tempFilePath: "wxfile://new-temp" })
    saves[1].success({ savedFilePath: "wxfile://new" })
    await retry
  })

  test("图片解码失败清除仍存在的坏文件，重试重新下载", async () => {
    const url = "https://example.com/corrupt.jpg"
    const { cache, downloads, saves } = setup({ image_cache_url_map_v1: { [url]: "wxfile://corrupt" } })
    expect(cache.isImageLoaded(url)).toBe(true)
    cache.unmarkImageLoaded(url)
    expect(cache.isImageLoaded(url)).toBe(false)
    expect(cache.getCachedPath(url)).toBe(url)
    const retry = cache.resolveImage(url)
    downloads[0].success({ statusCode: 200, tempFilePath: "wxfile://temp" })
    saves[0].success({ savedFilePath: "wxfile://fixed" })
    await expect(retry).resolves.toMatchObject({ localPath: "wxfile://fixed" })
  })

  test("卡片从一辆车换到已缓存的另一辆车时使用新车封面", () => {
    setup({ image_cache_url_map_v1: { "https://example.com/new.jpg": "wxfile://new" } })
    let definition
    global.Component = (value) => { definition = value }
    require("../components/car-card/car-card")
    const card = { ...definition.methods, _lastCover: "https://example.com/old.jpg", _imageLoaded: true,
      data: { displayCover: "wxfile://old" }, setData(patch) { Object.assign(this.data, patch) } }
    definition.observers["car.cover"].call(card, "https://example.com/new.jpg")
    expect(card.data.displayCover).toBe("wxfile://new")
    card.cancelPendingCoverResolve()
  })

  test("缩略图与详情图各自去重，详情读取先复用已下载的卡片图，原图保持独立", async () => {
    const { cache, downloads, saves } = setup()
    const src = "https://example.com/car.jpg"
    const card = cache.preloadImages([src], { imageTransform: cache.CARD_IMAGE })
    const same = cache.resolveImage(src, { imageTransform: cache.CARD_IMAGE })
    const detail = cache.resolveImage(src, { imageTransform: cache.DETAIL_IMAGE })
    expect(downloads).toHaveLength(2)
    expect(downloads[0].url).toContain("thumbnail/600x")
    expect(downloads[1].url).toContain("thumbnail/1200x")
    downloads[0].success({ statusCode: 200, tempFilePath: "wxfile://tmp" })
    saves[0].success({ savedFilePath: "wxfile://thumb" })
    await Promise.all([card, same])
    const { formatCarViewModel } = require("../pages/car-detail/detailView")
    const vehicle = { id: "sample", cover: src }
    expect(formatCarViewModel(vehicle).imageItems[0]).toMatchObject({
      previewSrc: "wxfile://thumb", displaySrc: "", loaded: false
    })
    downloads[1].success({ statusCode: 200, tempFilePath: "wxfile://tmp2" })
    saves[1].success({ savedFilePath: "wxfile://hd" })
    await detail
    expect(formatCarViewModel(vehicle).imageItems[0]).toMatchObject({
      previewSrc: "", displaySrc: "wxfile://hd", loaded: true
    })
    expect(cache.getCachedPath(src)).toBe(src)
    expect(cache.imageVariant("cloud://bucket/car", cache.CARD_IMAGE)).toBe("cloud://bucket/car")
    const signed = src + "?sign=temporary"
    expect(cache.imageVariant(signed, cache.CARD_IMAGE)).toBe(signed)
    expect(cache.imageVariant("wxfile://tmp", cache.DETAIL_IMAGE)).toBe("wxfile://tmp")
  })

  test("缩略图解码失败只回退原图，迟到的下载和旧图错误不影响当前车辆", async () => {
    const { downloads, saves } = setup()
    let definition
    global.Component = value => { definition = value }
    require("../components/car-card/car-card")
    const cover = "https://example.com/car.jpg"
    const card = { ...definition.methods, data: { car: { cover } }, setData(patch) { Object.assign(this.data, patch) } }
    definition.observers["car.cover"].call(card, cover)
    const error = { currentTarget: { dataset: { src: card.data.displayCover } } }
    card.handleImageError(error)
    expect(card.data.displayCover).toBe(cover)
    downloads[0].success({ statusCode: 200, tempFilePath: "wxfile://tmp" })
    saves[0].success({ savedFilePath: "wxfile://thumb" })
    await flush()
    card.handleImageError(error)
    expect(card.data).toMatchObject({ displayCover: cover, imageFailed: false })
  })

  test("缓存缩略图失效且高清下载失败时仍尝试原图，不会永久显示空白", async () => {
    const { downloads } = setup()
    const gallery = require("../pages/car-detail/gallery")
    const src = "https://example.com/original.jpg"
    const item = { src, requestSrc: "https://example.com/hd.jpg", previewSrc: "wxfile://old", displaySrc: "" }
    const page = { ...gallery, data: { car: { imageItems: [item] } }, setData: jest.fn() }
    page.scheduleImageResolves([item], 0)
    item.previewSrc = ""
    downloads[0].fail(new Error("offline"))
    await flush()
    expect(page.setData).toHaveBeenCalledWith({
      "car.imageItems[0].displaySrc": src, "car.imageItems[0].requestSrc": src
    })
  })

  test.each(["success", "failure", "unload"])("详情重试%s：路径正确，失败可再试，卸载后不写页面", async (outcome) => {
    const { downloads, saves } = setup()
    let definition
    global.Page = (value) => { definition = value }
    require("../pages/car-detail/car-detail")
    const page = { ...definition, data: { car: { imageItems: [{ src: "https://example.com/hero.jpg", failed: true }] } }, setData: jest.fn() }
    page.handleRetryHeroImage({ currentTarget: { dataset: { index: 0 } } })
    if (outcome === "unload") { page.cancelImageResolves(); page.setData.mockClear() }
    if (outcome === "failure") downloads[0].fail(new Error("network failed"))
    else {
      downloads[0].success({ statusCode: 200, tempFilePath: "wxfile://temp" })
      saves[0].success({ savedFilePath: "wxfile://hero" })
    }
    await flush()
    if (outcome === "unload") expect(page.setData).not.toHaveBeenCalled()
    else if (outcome === "failure") expect(page.setData).toHaveBeenLastCalledWith({ "car.imageItems[0].failed": true })
    else expect(page.setData).toHaveBeenLastCalledWith({ "car.imageItems[0].displaySrc": "wxfile://hero" })
  })
})
