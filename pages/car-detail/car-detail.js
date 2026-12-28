const { themedPage } = require("../../shared/core/appearance")
const { trackEvent } = require("../../shared/services/analytics")
const { normalizeRentalTerms, buildPricingOverview, formatCarViewModel, parseCalendar } = require("./detailView")
const { tripView, tripMethods } = require("./trip")
const poster = require("./poster")
const { sanitizeAttribution, buildQuery, hasAttribution, isShareLanding } = require("../../shared/domains/contentAttribution")
const { formatToastTitle } = require("../../shared/core/uiFeedback")
const detailService = require("./detailService")
const { createPageController } = require("../../shared/pageController")
const { getCacheRevision, getCached, setCache, invalidateCache } = require("../../shared/services/cloudDataCache")
const { getChinaToday } = require("../../shared/core/dateUtils")
const { resolveServiceHub, hasHubCoordinates } = require("../../shared/domains/locations")
const { triggerHapticFeedback } = require("../../shared/core/hapticFeedback")
const {
  beginPageNativeAction,
  cancelPageNativeActions,
  isPageNativeActionActive,
  isPageCurrent
} = require("../../shared/core/pageNativeAction")
const gallery = require("./gallery")
const { normalizeClientVehicleStatus } = require("../../shared/domains/vehicleLabels")
const DETAIL_TTL = 5 * 60000

function detailRevision() {
  return [getCacheRevision("vehicle:"), getCacheRevision("calendar:"), getChinaToday()].join("/")
}

// Old builds stored per-car previews without an expiry. Consume each at most once.
// A previously saved status never enables booking until the server confirms it.
function takeLegacyPreview(carId) {
  if (typeof wx === "undefined") return
  const key = "car_detail_" + carId
  try {
    const stored = wx.getStorageSync && wx.getStorageSync(key)
    if (wx.removeStorageSync) wx.removeStorageSync(key)
    if (stored && stored.id === carId && !getCacheRevision("vehicle:")) return stored
  } catch (error) { /* Storage may be unavailable. */ }
}

const FAVORITE_STATUS_TIMEOUT_MS = 10 * 1000
const FAVORITE_UPDATE_TIMEOUT_MS = 12 * 1000
Page(themedPage({
  ...poster,
  ...gallery,
  ...tripMethods,
  ...detailService,
  handleDialogTap() {},
  data: {
    brandName: "爱迦租车",
    servicePhone: "",
    serviceHoursText: "",
    serviceHubs: [],
    serviceHub: null,
    canNavigate: false,
    wxKfReady: false,
    serviceConfigState: "idle",
    rentalTerms: normalizeRentalTerms(),
    pricingOverview: buildPricingOverview(null),
    trip: null,
    trialOptions: [1, 3, 7, 30],
    trialDays: 1,
    trialPricing: null,
    pricingExpanded: false,
    rulesExpanded: false,
    trustExpanded: false,
    specTab: "perf",
    carId: "",
    car: null,
    calendarCells: [],
    calendarRange: "",
    calendarExpanded: false,
    detailVerified: false,
    relatedGuides: [],
    attribution: { channel: "", scene: "", contentId: "", vehicleId: "" },
    currentImageIndex: 0,
    favoriteLoading: false,
    favorited: false,
    loading: true,
    loadError: false,
    loadErrorText: "车辆详情加载失败，请返回车库后重试",
    notFoundText: "未找到该车辆，请返回车库重新选择",
    statusUnconfirmed: false,
    posterModalVisible: false,
    posterGenerating: false,
    posterImagePath: "",
    privilegeModalVisible: false,
    termsPendingText: "交付与保障以顾问确认为准"
  },

  getController() {
    if (!this.controller) {
      this.controller = createPageController(this, {
        onNetworkReconnect() {
          if (this.data.serviceConfigState === "failed" && isPageCurrent(this)) this.loadOperationConfig()
          if (this.data.carId && (this.data.loadError || this._calendarUnavailable)) {
            this.loadCarDetail(this.data.carId)
            if (!this.data.favoriteLoading) this.loadFavoriteStatus(this.data.carId)
          }
        }
      })
    }
    return this.controller
  },

  onLoad(options) {
    this.getController()
    this._operationConfigHasShown = false
    const app = getApp()
    const env =
      app &&
      app.globalData &&
      app.globalData.cloudEnvId
        ? app.globalData.cloudEnvId
        : undefined

    if (wx.cloud && typeof wx.cloud.init === "function") {
      try {
        wx.cloud.init({
          env,
          traceUser: true
        })
      } catch (error) {}
    }

    const attribution = sanitizeAttribution(options)
    const carId = attribution.vehicleId || String((options && options.carId) || "").trim()
    this.setData({
      carId,
      ...tripView(options && {
        startDate: options.startDate, endDate: options.endDate, explicit: Boolean(options.startDate || options.endDate)
      }, null, null, false),
      attribution: sanitizeAttribution({ ...attribution, vehicleId: carId })
    })

    try {
      const previewCar = app && app.globalData ? app.globalData._tempCarDetailPreview : null
      if (previewCar && String(previewCar.id || "") === String(carId)) {
        app.globalData._tempCarDetailPreview = null
        this.applyCar(previewCar)
      }
    } catch (e) {}

    this.loadOperationConfig()
    this.loadCarDetail(carId)
    this.loadFavoriteStatus(carId)
    trackEvent("vehicle_detail", carId)
    if (hasAttribution(attribution) && attribution.channel && attribution.channel !== "direct" && isShareLanding()) {
      trackEvent("share_open", carId, this.data.attribution)
    }
  },

  onReady() {
    if (this.data.carId) {
      this.loadRelatedGuides(this.data.carId)
    }
  },

  onPullDownRefresh() {
    if (this.data.loading || this.data.favoriteLoading || this.data.posterGenerating) {
      if (typeof wx.stopPullDownRefresh === "function") {
        wx.stopPullDownRefresh()
      }
      return
    }
    this.loadOperationConfig()
    if (this.data.carId) {
      this.loadFavoriteStatus(this.data.carId)
      this.loadRelatedGuides(this.data.carId)
    }
    this.loadCarDetail(this.data.carId, {
      done: () => {
        if (typeof wx.stopPullDownRefresh === "function") {
          wx.stopPullDownRefresh()
        }
      }
    })
  },

  loadRelatedGuides(vehicleId) {
    this.getController().cancelRead("guides")
    if (!vehicleId) { this.setData({ relatedGuides: [] }); return }
    this.getController().read("guides", {
      name: "contentGuideList",
      data: { vehicleId, limit: 4 },
      onSuccess: (result) => {
        this.setData({ relatedGuides: Array.isArray(result.list) ? result.list : [] })
      },
      onFailure: () => {
        this.setData({ relatedGuides: [] })
      }
    })
  },

  handleRelatedGuideTap(event) {
    const contentId = String(event.currentTarget.dataset.id || "").trim()
    const scene = String(event.currentTarget.dataset.scene || "").trim()
    if (!contentId) return
    const attribution = sanitizeAttribution({ ...this.data.attribution, channel: this.data.attribution.channel || "direct", contentId, scene, vehicleId: this.data.carId })
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.navigateTo({
      url: `/pages/content-page/content-page?${buildQuery(attribution)}`,
      fail: () => {
        if (isPageNativeActionActive(this, action)) wx.showToast({ title: "场景指南打开失败", icon: "none" })
      }
    })
  },

  updateServiceHub() {
    const car = this.data.car || {}
    // The saved location may be a city or a legacy store reference. Route and
    // preview city hints must not override it or disambiguate different stores.
    const serviceHub = resolveServiceHub(car.location, "", this.data.serviceHubs)
    this.setData({ serviceHub, canNavigate: hasHubCoordinates(serviceHub) })
  },

  loadFavoriteStatus(carId) {
    const controller = this.getController()
    controller.cancelRead("favorite")
    if (!carId || this.data.favoriteLoading) return
    controller.read("favorite", {
      name: "favoriteStatus",
      data: { vehicleId: carId },
      timeoutMs: FAVORITE_STATUS_TIMEOUT_MS,
      onSuccess: result => {
        if (!this.data.carId || this.data.carId === carId) this.setData({ favorited: Boolean(result.favorited) })
      }
    })
  },

  finishCarDetailLoadEffects() {
    if (this.controller) this.controller.cancelRead("detail")
    if (typeof this._carDetailLoadDone === "function") {
      const done = this._carDetailLoadDone
      this._carDetailLoadDone = null
      try {
        done()
      } catch (error) {}
    }
  },

  loadCarDetail(carId, options) {
    carId = String(carId || "").trim()
    const controller = this.getController()
    this.finishCarDetailLoadEffects()
    this._carDetailLoadDone = options && typeof options.done === "function" ? options.done : null
    const changingCar = this.data.carId !== carId || (this.data.car && String(this.data.car.id) !== carId)
    if (changingCar) {
      this._favoriteUpdateSerial = Number(this._favoriteUpdateSerial || 0) + 1
      controller.cancelRead("favorite")
      controller.cancelRead("guides")
      this.clearFavoriteUpdateTimer()
      this.applyCar(null)
      this.setData({ carId, favoriteLoading: false, favorited: false, relatedGuides: [] })
    }
    this._calendar = null
    this._calendarUnavailable = false
    this.setData({ detailVerified: false, ...tripView(this.data.trip, null, null, false) })
    if (!carId) {
      this.applyCar(null)
      this.finishCarDetailLoadEffects()
      return
    }

    const cacheKey = "vehicle:detail:" + carId
    const revision = detailRevision()
    this._detailRevision = revision
    this._detailUpdatedAt = null
    const cachedCar = getCached(cacheKey, DETAIL_TTL) || takeLegacyPreview(carId)
    if (cachedCar && !this.data.car) this.applyCar(cachedCar)
    this.setData({ loading: !this.data.car, loadError: false })
    const finish = () => {
      this.finishCarDetailLoadEffects()
      if (this.data.carId !== carId) return false
      if (revision === detailRevision()) return true
      if (isPageCurrent(this)) this.loadCarDetail(carId)
      return false
    }
    controller.read("detail", {
      name: "vehiclePublicDetail",
      data: { id: carId, includeCalendar: true },
      onSuccess: result => {
        if (!finish()) return
        const car = result.car
        if (!car || String(car.id || "") !== carId) {
          this.setLoadError()
          return
        }
        setCache(cacheKey, car)
        this._detailUpdatedAt = Date.now()
        this._calendar = parseCalendar(result.calendar)
        this._calendarUnavailable = !this._calendar && car.status !== "maintenance"
        this.applyCar(car, { verified: true, calendar: this._calendar })
      },
      onFailure: error => {
        if (!finish()) return
        const code = error && error.code
        if (code === "NOT_FOUND" || code === "NOT_AVAILABLE") {
          invalidateCache(cacheKey)
          this._detailRevision = detailRevision()
          this.applyCar(null, { statusUnconfirmed: error.details && error.details.reason === "UNKNOWN_STATUS" })
          return
        }
        if (code === "TIMEOUT") this.setLoadError("车辆详情加载超时，请检查网络后重试")
        else if (code === "CLOUD_UNAVAILABLE") this.setLoadError("云能力未初始化，请稍后重试")
        else this.setLoadError(error && (error.errMsg || error.message))
      }
    })
  },

  refreshTripIfNeeded() {
    const crossedMidnight = this.data.trip && this.data.trip.today !== getChinaToday()
    const invalidated = this._detailRevision && this._detailRevision !== detailRevision()
    if (!this.data.carId || (!crossedMidnight && !invalidated)) return false
    this.loadCarDetail(this.data.carId)
    return true
  },

  onShow() {
    this.watchServiceConfig()
    if (this._operationConfigHasShown) {
      this.loadOperationConfig()
      const expired = this._detailUpdatedAt !== null && Date.now() - this._detailUpdatedAt > 60000
      if (this.data.carId && this._detailRevision && (expired || this._detailRevision !== detailRevision())) {
        this.loadCarDetail(this.data.carId)
      }
    }
    this._operationConfigHasShown = true
    if (this.data.posterModalVisible && this.data.posterGenerating) this.handleClosePosterModal()
    if (isPageCurrent(this) && typeof wx.setNavigationBarTitle === "function") {
      wx.setNavigationBarTitle({ title: this.data.car && this.data.car.name || "车辆详情" })
    }
  },

  onHide() {
    this.disposeDetailService()
    this.cancelPosterGeneration()
  },

  onUnload() {
    this.cancelPosterGeneration()
    this.disposeDetailService()
    if (this.controller) this.controller.dispose()
    else cancelPageNativeActions(this)
    this._favoriteUpdateSerial = Number(this._favoriteUpdateSerial || 0) + 1
    this.cancelImageResolves()
    this.finishCarDetailLoadEffects()
    this.clearFavoriteUpdateTimer()
  },

  setLoadError(message) {
    this.cancelImageResolves()
    this.cancelPosterGeneration()
    this.setData({
      car: null,
      statusUnconfirmed: false,
      detailVerified: false,
      serviceHub: null,
      canNavigate: false,
      currentImageIndex: 0,
      trustExpanded: false,
      loading: false,
      loadError: true,
      posterModalVisible: false,
      posterGenerating: false,
      posterImagePath: "",
      loadErrorText: String(message || "车辆详情加载失败，请返回车库后重试")
    })

    if (isPageCurrent(this) && typeof wx !== "undefined" && typeof wx.setNavigationBarTitle === "function") {
      wx.setNavigationBarTitle({
        title: "车辆详情"
      })
    }
  },

  applyCar(targetCar, options) {
    this.cancelImageResolves()
    this.cancelPosterGeneration()
    if (this.data.posterModalVisible) this.setData({ posterModalVisible: false, posterGenerating: false, posterImagePath: "" })
    if (!targetCar) {
      this.setData({
        car: null,
        statusUnconfirmed: Boolean(options && options.statusUnconfirmed),
        detailVerified: false,
        serviceHub: null,
        canNavigate: false,
        currentImageIndex: 0,
        loading: false,
        loadError: false
      })
      if (isPageCurrent(this) && typeof wx !== "undefined" && typeof wx.setNavigationBarTitle === "function") {
        wx.setNavigationBarTitle({
          title: "车辆详情"
        })
      }
      return
    }

    const viewModel = formatCarViewModel(targetCar)
    const isSameCar = Boolean(this.data.car && targetCar && String(this.data.car.id || "") === String(targetCar.id || ""))
    const nextImageIndex = isSameCar
      ? Math.min(Math.max(Number(this.data.currentImageIndex) || 0, 0), Math.max((viewModel.imageItems.length || 1) - 1, 0))
      : 0
    const verified = Boolean(options && options.verified)
    const selection = tripView(this.data.trip, viewModel, options && options.calendar, verified)
    this.setData({
      car: viewModel,
      statusUnconfirmed: normalizeClientVehicleStatus(viewModel.status) === "unknown",
      detailVerified: verified,
      pricingOverview: buildPricingOverview(targetCar, this.data.rentalTerms),
      ...selection,
      currentImageIndex: nextImageIndex,
      trustExpanded: false,
      loading: false,
      loadError: false
    })
    this._trustProfileViewTracked = false
    this.updateServiceHub()
    this.scheduleImageResolves(viewModel.imageItems, 0)

    if (isPageCurrent(this) && typeof wx !== "undefined" && typeof wx.setNavigationBarTitle === "function") {
      wx.setNavigationBarTitle({
        title: targetCar.name || "车辆详情"
      })
    }
  },

  handleFavoriteTap() {
    if (!this.data.carId || this.data.favoriteLoading) {
      return
    }
    if (!wx.cloud || typeof wx.cloud.callFunction !== "function") {
      wx.showToast({
        title: "云能力未初始化",
        icon: "none"
      })
      return
    }

    triggerHapticFeedback("light")
    const prevFavorited = this.data.favorited
    const nextFavorited = !this.data.favorited
    const vehicleId = String(this.data.carId || "").trim()
    const updateSerial = Number(this._favoriteUpdateSerial || 0) + 1
    this._favoriteUpdateSerial = updateSerial
    if (this.controller) this.controller.cancelRead("favorite")
    this.clearFavoriteUpdateTimer()
    this.setData({
      favoriteLoading: true,
      favorited: nextFavorited
    })

    let settled = false
    const finishRequest = () => {
      if (settled || updateSerial !== this._favoriteUpdateSerial || this.data.carId !== vehicleId) {
        return false
      }
      settled = true
      this.clearFavoriteUpdateTimer()
      return true
    }
    const handleFailure = (message) => {
      if (!finishRequest()) {
        return
      }
      this.setData({
        favoriteLoading: false,
        favorited: prevFavorited
      })
      if (isPageCurrent(this)) wx.showToast({
        title: formatToastTitle(message, "收藏操作失败"),
        icon: "none"
      })
    }

    this._favoriteUpdateTimer = setTimeout(() => {
      handleFailure("收藏请求超时，请重试")
    }, FAVORITE_UPDATE_TIMEOUT_MS)

    const requestOptions = {
      name: "favoriteSet",
      data: {
        vehicleId,
        favorited: nextFavorited
      },
      success: (res) => {
        if (!finishRequest()) {
          return
        }
        const result = res && res.result ? res.result : null
        if (!result || !result.ok) {
          this.setData({
            favoriteLoading: false,
            favorited: prevFavorited
          })
          if (isPageCurrent(this)) wx.showToast({
            title: formatToastTitle(result && result.message, "收藏操作失败"),
            icon: "none"
          })
          return
        }
        this.setData({
          favorited: Boolean(result.favorited),
          favoriteLoading: false
        })
        if (result.favorited) {
          trackEvent("favorite_add", vehicleId)
        }
        if (isPageCurrent(this)) wx.showToast({
          title: result.favorited ? "已加入收藏" : "已取消收藏",
          icon: "success"
        })
      },
      fail: (error) => {
        handleFailure(error && (error.errMsg || error.message))
      }
    }

    try {
      wx.cloud.callFunction(requestOptions)
    } catch (error) {
      handleFailure(error && (error.errMsg || error.message))
    }
  },

  clearFavoriteUpdateTimer() {
    if (!this._favoriteUpdateTimer) {
      return
    }
    clearTimeout(this._favoriteUpdateTimer)
    this._favoriteUpdateTimer = null
  },

  handleBookingTap() {
    if (this._nativeActionsUnloaded || !isPageCurrent(this) || this.data.statusUnconfirmed || !this.data.carId || !this.data.detailVerified || !this.data.car || String(this.data.car.id || "") !== this.data.carId) {
      return
    }
    if (this.refreshTripIfNeeded()) {
      wx.showToast({ title: "请重新核对档期", icon: "none" })
      return
    }

    const action = beginPageNativeAction(this, { requireCurrent: true })
    const attribution = sanitizeAttribution({ ...this.data.attribution, vehicleId: this.data.carId })
    this.updateServiceHub()
    const city = (this.data.serviceHub && this.data.serviceHub.city) || this.data.car.location || ""
    const query = buildQuery(attribution)
    const params = []
    if (query) params.push(query)
    if (city) params.push(`city=${encodeURIComponent(city)}`)
    const trip = this.data.trip
    if (trip && trip.explicit) params.push(`startDate=${trip.startDate}&endDate=${trip.endDate}`)
    if (this.data.trialDays && this.data.trialDays > 1) params.push(`days=${this.data.trialDays}`)
    const fullQuery = params.join("&")
    wx.navigateTo({
      url: `/pages/booking/booking?${fullQuery}`,
      fail: () => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        wx.showToast({
          title: "预约页面打开失败",
          icon: "none"
        })
      }
    })
  },

  handleTogglePricing() {
    const pricingExpanded = !this.data.pricingExpanded
    this.setData({ pricingExpanded })
    if (pricingExpanded && !this._pricingViewTracked) {
      this._pricingViewTracked = true
      trackEvent("pricing_view", this.data.carId)
    }
  },

  handleToggleRentalRules() {
    const rulesExpanded = !this.data.rulesExpanded
    this.setData({ rulesExpanded })
    if (rulesExpanded && !this._rentalRulesViewTracked) {
      this._rentalRulesViewTracked = true
      trackEvent("rental_rules_view", this.data.carId)
    }
  },

  handleToggleTrustArchive() {
    const trustExpanded = !this.data.trustExpanded
    this.setData({ trustExpanded })
    if (trustExpanded && !this._trustProfileViewTracked) {
      this._trustProfileViewTracked = true
      trackEvent("trusted_profile_view", this.data.carId)
    }
  },

  handleSpecTabChange(event) {
    const tab = String((event && event.currentTarget && event.currentTarget.dataset && event.currentTarget.dataset.tab) || "perf")
    if (this.data.specTab === tab) return
    triggerHapticFeedback("selection")
    this.setData({ specTab: tab })
  },

  handlePhoneCall() {
    const phone = String(this.data.servicePhone || "").trim()
    if (!phone) {
      wx.showToast({
        title: "客服电话暂不可用",
        icon: "none"
      })
      return
    }

    trackEvent("phone_call", this.data.carId)

    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.makePhoneCall({
      phoneNumber: phone,
      fail: (error) => {
        if (!isPageNativeActionActive(this, action) || String(this.data.servicePhone || "").trim() !== phone) {
          return
        }
        const message = error && (error.errMsg || error.message)
        if (message && String(message).includes("cancel")) {
          return
        }
        wx.showModal({
          title: "拨号失败",
          content: `请联系客服：${phone}`,
          confirmText: "知道了",
          confirmColor: "#528fff",
          showCancel: false
        })
      }
    })
  },

  handleBackGarage() {
    const action = beginPageNativeAction(this, { requireCurrent: true })
    const pages = getCurrentPages()

    if (pages.length > 1) {
      wx.navigateBack({
        delta: 1,
        fail: () => {
          if (!isPageNativeActionActive(this, action)) {
            return
          }
          wx.redirectTo({
            url: "/pages/garage/garage",
            fail: () => {
              if (!isPageNativeActionActive(this, action)) {
                return
              }
              wx.reLaunch({
                url: "/pages/garage/garage",
                fail: () => {
                  if (!isPageNativeActionActive(this, action)) {
                    return
                  }
                  wx.showToast({
                    title: "返回车库失败",
                    icon: "none"
                  })
                }
              })
            }
          })
        }
      })
      return
    }

    wx.redirectTo({
      url: "/pages/garage/garage",
      fail: () => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        wx.reLaunch({
          url: "/pages/garage/garage",
          fail: () => {
            if (!isPageNativeActionActive(this, action)) {
              return
            }
            wx.showToast({
              title: "返回车库失败",
              icon: "none"
            })
          }
        })
      }
    })
  },

  handleRetryLoad() {
    if (this.data.loading || this.data.favoriteLoading) {
      return
    }
    this.loadCarDetail(this.data.carId)
  },

  onShareAppMessage() {
    const car = this.data.car
    trackEvent("share", car && car.id)

    if (!car) {
      return {
        title: "爱迦租车 · 尊享豪华座驾",
        path: "/pages/garage/garage"
      }
    }

    const titleParts = [car.brand, car.name].filter(Boolean)
    const title = titleParts.length ? titleParts.join(" ") : "爱迦尊享座驾"
    const priceText = car.priceText || (car.priceDay ? `￥${car.priceDay}/天` : "")
    const shareTitle = priceText ? `${title} | ${priceText}` : title
    const imageUrl = car.cover || (car.images && car.images[0]) || ""

    return {
      title: shareTitle,
      path: `/pages/car-detail/car-detail?${buildQuery({ ...this.data.attribution, channel: "wechat_share", vehicleId: car.id })}`,
      imageUrl: imageUrl || undefined
    }
  },

  onShareTimeline() {
    const car = this.data.car
    trackEvent("share", car && car.id)
    if (!car) {
      return {
        title: "爱迦租车 · 尊享豪华座驾",
        query: ""
      }
    }
    const title = [car.brand, car.name].filter(Boolean).join(" ") || "爱迦尊享座驾"
    const priceText = car.priceText || (car.priceDay ? `￥${car.priceDay}/天` : "")
    return {
      title: priceText ? `${title} | ${priceText} - 爱迦租车` : `${title} - 爱迦租车`,
      query: buildQuery({ ...this.data.attribution, channel: "moments", vehicleId: car.id }),
      imageUrl: car.cover || (car.images && car.images[0]) || ""
    }
  },

  handleOpenLocation() {
    this.updateServiceHub()
    const hub = this.data.serviceHub
    if (!hasHubCoordinates(hub)) {
      wx.showToast({ title: "导航位置暂未提供", icon: "none" })
      return
    }
    const action = beginPageNativeAction(this, { requireCurrent: true })

    if (typeof wx.openLocation === "function") {
      wx.openLocation({
        latitude: Number(hub.latitude),
        longitude: Number(hub.longitude),
        name: hub.name,
        address: hub.address,
        scale: 15,
        fail: () => {
          if (!isPageNativeActionActive(this, action)) return
          wx.showToast({ title: "定位打开失败", icon: "none" })
        }
      })
    } else {
      wx.showToast({ title: "系统暂不支持", icon: "none" })
    }
  },

  handleCopyCarId() {
    const carId = this.data.car && this.data.car.id ? String(this.data.car.id) : ""
    if (!carId) {
      wx.showToast({ title: "暂无车辆编号", icon: "none" })
      return
    }
    const action = beginPageNativeAction(this, { requireCurrent: true })
    if (typeof wx.setClipboardData === "function") {
      wx.setClipboardData({
        data: carId,
        success: () => {
          triggerHapticFeedback("light")
          if (isPageNativeActionActive(this, action)) {
            wx.showToast({
              title: "车辆编号已复制",
              icon: "success"
            })
          }
        },
        fail: () => {
          if (isPageNativeActionActive(this, action)) {
            wx.showToast({
              title: "复制失败",
              icon: "none"
            })
          }
        }
      })
    }
  }
}))
