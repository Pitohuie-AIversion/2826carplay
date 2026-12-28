const { initAppearance, refreshSystemTheme, setSystemTheme } = require("./shared/core/appearance")
const GARAGE_PREVIEW_TTL_MS = 60000

App({
  onThemeChange({ theme }) {
    setSystemTheme(theme, this.globalData.nativeActionAppVisible)
  },

  onShow() {
    this.globalData.nativeActionAppVisible = true
    refreshSystemTheme()
  },

  onHide() {
    this.globalData.nativeActionAppVisible = false
  },

  onError(err) {
    try {
      console.error("[App Error]", err)
    } catch (e) {}
  },

  onUnhandledRejection(res) {
    try {
      console.warn("[App UnhandledRejection]", res)
    } catch (e) {}
  },

  onLaunch() {
    initAppearance()
    // Remove old private snapshots without touching contact preferences or upload drafts.
    if (wx.getStorageInfoSync && wx.removeStorageSync) {
      try {
        for (const key of wx.getStorageInfoSync().keys) {
          if (key === "bookings_last_snapshot" || /^booking_detail_[\w-]+$/.test(key)) wx.removeStorageSync(key)
        }
      } catch (error) { /* An unavailable storage API must not block launch. */ }
    }
    const { setupUpdateManager, runVersionMigration } = require("./shared/core/versionMigration")
    this._versionMigrationResult = runVersionMigration()
    this._updateManager = setupUpdateManager()

    if (!wx.cloud || typeof wx.cloud.init !== "function") {
      return
    }

    // First-page reads may start before the first render tick.
    try {
      wx.cloud.init({ env: this.globalData.cloudEnvId, traceUser: true })
    } catch (error) { /* Pages can still render a public snapshot. */ }

    // 预拉取只用作车库首屏预览，网络请求负责给出当前状态。
    const receiveGaragePreview = res => {
      if (!res || !res.fetchedData || (res.fetchType && res.fetchType !== "pre")) return
      const now = Date.now()
      const fetchedAt = res.timeStamp == null ? now : Number(res.timeStamp)
      if (!Number.isFinite(fetchedAt) || fetchedAt > now || now - fetchedAt >= GARAGE_PREVIEW_TTL_MS) return
      // The initial read may finish after a newer background-fetch event.
      const lastFetch = this.globalData._prefetchedGarageAt
      if (lastFetch <= now && lastFetch > fetchedAt) return
      try {
        const data = typeof res.fetchedData === "string" ? JSON.parse(res.fetchedData) : res.fetchedData
        if (!data || (!Array.isArray(data.list) && !Array.isArray(data))) return
        this.globalData._prefetchedGarageAt = fetchedAt
        this.globalData._prefetchedGarageList = data
        if (typeof this.onPrefetchGarageReady === "function") this.onPrefetchGarageReady(data)
      } catch (error) { /* Ignore a malformed optional preview. */ }
    }
    try {
      if (typeof wx.onBackgroundFetchData === "function") wx.onBackgroundFetchData(receiveGaragePreview)
      if (typeof wx.getBackgroundFetchData === "function") {
        wx.getBackgroundFetchData({ fetchType: "pre", success: receiveGaragePreview, fail: () => {} })
      }
    } catch (error) { /* Background fetch may be unavailable. */ }
  },

  globalData: {
    cloudEnvId: "cloud1-d8gtmns36320e045e",
    nativeActionAppVisible: true,
    _prefetchedGarageAt: null,
    _prefetchedGarageList: null
  }
})
