const { themedPage } = require("../../shared/core/appearance")
const { tripState, tripMethods, cityPicker } = require("./garageTrip")
const { isPageCurrent } = require("../../shared/core/pageNativeAction")
const { getChinaToday } = require("../../shared/core/dateUtils")
const { trackEvent } = require("../../shared/services/analytics")
const { sanitizeAttribution, hasAttribution, isShareLanding, LIST_SHARE_IMAGE } = require("../../shared/domains/contentAttribution")
const { requestOperationConfig } = require("../../shared/services/operationConfigRequest")
const { createPageController } = require("../../shared/index")
const { getCached, setCache, getCacheRevision, GARAGE_KEY } = require("../../shared/services/cloudDataCache")
const { preloadImages, clearExpiredCache, CARD_IMAGE, DETAIL_IMAGE } = require("../../shared/core/imageCache")
const { onNetworkStatusChange, getNetworkState } = require("../../shared/core/networkStatus")
const { triggerHapticFeedback } = require("../../shared/core/hapticFeedback")
const { getFilters, garageQueryKey, prepareCars, projectList, paginationFor,
  buildCategoriesWithCount, canLoadGarageRemotely } = require("./garageList")

const DEFAULT_GARAGE_SUBTITLE = "甄选座驾，为每一次出发预留专属席位"
const SNAPSHOT_MAX_AGE_MS = 60000
const DEFAULT_FILTERS = { category: "all", city: "", keyword: "", availableOnly: false, sortBy: "default" }

Page(themedPage({
  data: {
    pageTitle: "爱迦租车",
    pageSubtitle: DEFAULT_GARAGE_SUBTITLE,
    announcementText: "",
    announcementDismissed: false,
    emptyText: "当前分类暂无车辆，更多车型即将入库",
    loadError: false,
    loadErrorText: "车辆列表加载失败，请稍后重试",
    categorySummary: {
      name: "",
      total: 0,
      available: 0
    },
    servicePhone: "",
    currentCategory: "all",
    availableOnly: false,
    sortBy: "default",
    cityOptions: [],
    selectedCity: "",
    ...cityPicker([], ""),
    trip: tripState(),
    showHotSearch: false,
    searchKeyword: "",
    searchResultCount: 0,
    searchDebouncing: false,
    isOffline: false,
    showingSnapshot: false,
    hotSearchKeywords: ["保时捷", "宝马", "奥迪", "敞篷", "城市SUV"],
    categories: [],
    cars: [],
    filteredCars: [],
    initialLoading: true,
    loadingCars: false,
    page: 0,
    pageSize: 20,
    total: 0,
    truncated: false,
    hasMore: false
  },

  ...tripMethods,
  applyState(patch) { this.setData(patch) },

  getController() {
    if (!this.controller) {
      this.controller = createPageController(this, {
        onNetworkReconnect() {
          if (this.data.loadError || this.data.showingSnapshot) this.loadCars({ force: true })
        }
      })
      this._debouncedFilterSearch = this.controller.debounce(keyword => this._runFilteredCarsSearch(keyword), 250)
    }
    return this.controller
  },

  onLoad(options) {
    this.getController()
    this.refreshTrip()
    trackEvent("garage_view")
    const attribution = sanitizeAttribution(options)
    if (hasAttribution(attribution) && attribution.channel && attribution.channel !== "direct" && isShareLanding()) {
      trackEvent("share_open", attribution.vehicleId, attribution)
    }
    const initCategory = String((options && options.category) || "").trim()
    const initCity = String((options && options.city) || "").trim()
    const initSortBy = String((options && options.sortBy) || "").trim()
    if (initCategory || initCity || initSortBy) {
      this.setData({
        currentCategory: initCategory || this.data.currentCategory,
        selectedCity: initCity || this.data.selectedCity,
        sortBy: initSortBy || this.data.sortBy
      })
    }
    const app = typeof getApp === "function" ? getApp() : null
    this.applyState({ isOffline: !getNetworkState().isConnected })
    this._unsubscribeNetworkStatus = onNetworkStatusChange(res => this.applyState({ isOffline: !res.isConnected }))

    const filters = getFilters(this.data)
    const snapshot = getCached(GARAGE_KEY, SNAPSHOT_MAX_AGE_MS)
    if (snapshot && garageQueryKey(snapshot.filters) === garageQueryKey(filters)) {
      this.applyCars(snapshot.cars, snapshot.pagination, filters, { persist: false, savedAt: snapshot.savedAt })
    }
    // Respect the original timestamp both on cold start and on late callbacks.
    this._prefetch = data => {
      if (!data || !this.data.initialLoading || getCacheRevision("vehicle:") !== 0 ||
          garageQueryKey(getFilters(this.data)) !== garageQueryKey(DEFAULT_FILTERS)) return
      const list = Array.isArray(data) ? data : data.list
      const { _prefetchedGarageAt: savedAt = Date.now() } = (app && app.globalData) || {}
      const age = Date.now() - savedAt
      if (Number.isFinite(savedAt) && age >= 0 && age < SNAPSHOT_MAX_AGE_MS && Array.isArray(list) && list.length) {
        this.applyCars(list, data.pagination || { total: list.length }, DEFAULT_FILTERS, { persist: false, savedAt })
      }
    }
    if (app) {
      this._prefetch((app.globalData || {})._prefetchedGarageList)
      app.onPrefetchGarageReady = this._prefetch
    }
  },

  onShow() {
    this.refreshTrip()
    this.loadOperationConfig()
    const changed = (this._carsDay && this._carsDay !== getChinaToday()) ||
      (this._vehicleRevision !== undefined && this._vehicleRevision !== getCacheRevision("vehicle:"))
    if (changed || !this._lastCarsLoadedAt || Date.now() - this._lastCarsLoadedAt >= SNAPSHOT_MAX_AGE_MS) {
      this.loadCars({ force: changed })
    }
    clearExpiredCache()
  },

  onPullDownRefresh() {
    if (this.data.loadingCars) {
      if (typeof wx.stopPullDownRefresh === "function") {
        wx.stopPullDownRefresh()
      }
      return
    }
    this.loadOperationConfig({ force: true })
    this.loadCars({
      force: true,
      done: () => {
        if (typeof wx.stopPullDownRefresh === "function") {
          wx.stopPullDownRefresh()
        }
      }
    })
  },

  onReachBottom() {
    this.handleLoadMore()
  },

  loadOperationConfig(options) {
    this.cancelOperationConfigRequest()
    this._cancelOperationConfigRequest = requestOperationConfig({
      force: Boolean(options && options.force),
      onPreview: config => {
        // Do not change route filters or dial cached contact numbers on first paint.
        this.applyState({
          pageTitle: config.garagePageTitle || this.data.pageTitle,
          pageSubtitle: config.garagePageSubtitle || this.data.pageSubtitle,
          announcementText: String(config.announcementText || "").trim()
        })
      },
      onSuccess: (config) => {
        const announcementText = String(config.announcementText || "").trim()
        const nextState = {
          pageTitle: config.garagePageTitle || this.data.pageTitle,
          pageSubtitle: String(config.garagePageSubtitle || "").trim() || this.data.pageSubtitle,
          servicePhone: String(config.servicePhone || "").trim(),
          announcementText
        }
        if (Array.isArray(config.cityOptions)) {
          nextState.cityOptions = config.cityOptions
          Object.assign(nextState, cityPicker(config.cityOptions, this.data.selectedCity))
        }
        if (Array.isArray(config.hotSearchKeywords) && config.hotSearchKeywords.length) {
          nextState.hotSearchKeywords = config.hotSearchKeywords
        }
        const resetCity = Array.isArray(config.cityOptions) && this.data.selectedCity &&
          !config.cityOptions.includes(this.data.selectedCity)
        if (resetCity) nextState.selectedCity = ""
        this.applyState(nextState)
        if (resetCity) this.loadCars({ force: true, city: "" })
      },
      onFailure: () => {
        this.applyState({ servicePhone: "" })
      }
    })
  },

  finishCarsLoadEffects() {
    const done = this._carsLoadDone
    this._carsLoadDone = null
    if (typeof done === "function") done()
  },

  loadCars(input = {}) {
    const { done } = input
    const day = getChinaToday()
    const crossedDay = this._carsDay && this._carsDay !== day
    const append = Boolean(input.append) && !crossedDay
    const force = Boolean(input.force || crossedDay)
    if (this.data.loadingCars && !force) {
      if (typeof done === "function") done()
      return
    }
    const controller = this.getController()
    const filters = getFilters(this.data, input)
    const page = append ? this.data.page + 1 : 0
    this.finishCarsLoadEffects()
    this._carsLoadDone = done
    this._vehicleRevision = getCacheRevision("vehicle:")
    this._carsDay = day
    if (crossedDay) this._lastCarsLoadedAt = 0
    this.applyState(crossedDay ? {
      loadingCars: true, initialLoading: true, showingSnapshot: false, cars: [], filteredCars: [],
      categories: [], page: 0, hasMore: false, total: 0, categorySummary: { name: "", total: 0, available: 0 }
    } : { loadingCars: true })
    const stale = () => {
      if (day === getChinaToday() && this._vehicleRevision === getCacheRevision("vehicle:")) return false
      this.finishCarsLoadEffects()
      this.applyState({ loadingCars: false })
      if (isPageCurrent(this)) this.loadCars({ ...getFilters(this.data), force: true })
      return true
    }
    const onFailure = (error = {}) => {
      if (stale()) return
      this.finishCarsLoadEffects()
      const timeout = error.code === "TIMEOUT"
      if (append) {
        this.applyState({ loadingCars: false })
        controller.showToast(timeout ? "加载超时，请重试" : "加载更多失败")
      } else if (this.data.cars.length && this._listQuery === garageQueryKey(filters) &&
                 this._listRevision === getCacheRevision("vehicle:")) {
        this.applyState({ loadingCars: false, showingSnapshot: true })
      } else {
        const message = timeout ? "加载超时，请检查网络后重试" : error.errMsg || error.message
        this.setCarsLoadError(message)
      }
    }
    controller.read("cars", {
      name: "garageVehicleList",
      data: { ...filters, page, pageSize: this.data.pageSize, refreshStats: force && !append, skipStats: append },
      onFailure,
      onSuccess: result => {
        if (stale()) return
        if (!Array.isArray(result.list)) return onFailure(result)
        this.finishCarsLoadEffects()
        if (!append) this._lastCarsLoadedAt = Date.now()
        const cars = append ? this.data.cars.concat(result.list) : result.list
        const pagination = paginationFor(result, page, cars.length, append ? this._carsPagination : {})
        this.applyCars(cars, pagination, filters, {
          savedAt: append ? this._carsSnapshotSavedAt : this._lastCarsLoadedAt
        })
      }
    })
  },

  onUnload() {
    if (this._unsubscribeNetworkStatus) this._unsubscribeNetworkStatus()
    const app = typeof getApp === "function" ? getApp() : null
    if (app && app.onPrefetchGarageReady === this._prefetch) app.onPrefetchGarageReady = null
    this.cancelOperationConfigRequest()
    this.finishCarsLoadEffects()
    if (this.controller) this.controller.dispose()
  },

  cancelOperationConfigRequest() {
    if (typeof this._cancelOperationConfigRequest === "function") {
      this._cancelOperationConfigRequest()
      this._cancelOperationConfigRequest = null
    }
  },

  setCarsLoadError(message) {
    this._lastCarsLoadedAt = 0
    this.applyState({
      loadError: true,
      showingSnapshot: false,
      initialLoading: false,
      loadingCars: false,
      loadErrorText: String(message || "车辆列表加载失败，请稍后重试"),
      categories: [],
      cars: [],
      filteredCars: [],
      page: 0,
      total: 0,
      truncated: false,
      hasMore: false,
      categorySummary: {
        name: "",
        total: 0,
        available: 0
      }
    })
  },

  applyCars(carList, pagination = {}, filterParams, options = {}) {
    const savedAt = Number.isFinite(options.savedAt) ? options.savedAt : Date.now()
    if (options.persist === false && getChinaToday(savedAt) !== getChinaToday()) return
    const cars = prepareCars(carList)
    const categories = buildCategoriesWithCount(cars, pagination.categoryCounts)
    const filters = getFilters(this.data, filterParams)
    if (!categories.some(item => item.id === filters.category)) filters.category = "all"
    this._carsPagination = { ...pagination }
    this._carsSnapshotSavedAt = savedAt
    this._carsDay = getChinaToday(savedAt)
    this._listQuery = garageQueryKey(filters)
    this._listRevision = getCacheRevision("vehicle:")
    this.applyState({
      ...projectList(cars, categories, filters, pagination),
      cars, categories,
      showingSnapshot: options.persist === false,
      loadError: false, initialLoading: false, searchDebouncing: false,
      loadingCars: options.persist === false && this.data.loadingCars,
      page: Number.isInteger(pagination.page) ? pagination.page : 0,
      total: "total" in pagination ? pagination.total : cars.length,
      truncated: Boolean(pagination.truncated), hasMore: Boolean(pagination.hasMore)
    })
    const covers = cars.slice(0, 6).map(car => car.cover).filter(Boolean)
    if (covers.length) preloadImages(covers, { priority: 30, imageTransform: CARD_IMAGE })
    // Avoid persisting free-text searches and unbounded pagination.
    if (options.persist !== false && !filters.keyword && !pagination.page) {
      setCache(GARAGE_KEY, { cars, pagination, filters, savedAt: this._carsSnapshotSavedAt })
    }
  },

  filterCars(category, availableOnly, keyword) {
    this.applyState(projectList(this.data.cars, this.data.categories,
      getFilters(this.data, { category, availableOnly, keyword })))
  },

  changeFilters(input) {
    if (this._debouncedFilterSearch) this._debouncedFilterSearch.cancel()
    const filters = getFilters(this.data, input)
    this.applyState({
      ...projectList(this.data.cars, this.data.categories, filters),
      ...cityPicker(this.data.cityOptions, filters.city),
      searchDebouncing: false, showHotSearch: false
    })
    if (canLoadGarageRemotely()) this.loadCars({ ...filters, force: true })
  },

  _runFilteredCarsSearch(keyword) {
    this.changeFilters({ keyword })
  },

  handleSearchInput(event) {
    const keyword = String((event.detail && event.detail.value) || "").slice(0, 50)
    this.getController().cancelRead("cars")
    this.finishCarsLoadEffects()
    this.applyState({ loadingCars: false, searchDebouncing: canLoadGarageRemotely() })
    this.filterCars(this.data.currentCategory, this.data.availableOnly, keyword)
    this._debouncedFilterSearch(keyword)
  },

  handleSearchConfirm(event) {
    const value = event && event.detail && event.detail.value
    this._runFilteredCarsSearch(String(value === undefined ? this.data.searchKeyword : value).slice(0, 50))
  },

  handleClearSearch() {
    this.changeFilters({ keyword: "" })
  },

  handleCityFilterTap(event) {
    const city = String(event.currentTarget.dataset.city || "").trim()
    this.changeFilters({ city: city === this.data.selectedCity ? "" : city })
  },

  handleCategoryTap(event) {
    const category = event.currentTarget.dataset.categoryId
    if (category && category !== this.data.currentCategory) this.changeFilters({ category })
  },

  handleAvailabilityFilterTap(event) {
    const availableOnly = event.currentTarget.dataset.mode === "available"
    if (availableOnly !== this.data.availableOnly) this.changeFilters({ availableOnly })
  },

  handleShowAllStatuses() {
    if (this.data.availableOnly) this.changeFilters({ availableOnly: false })
  },

  handleSortChange(event) {
    const sortBy = String(event.currentTarget.dataset.sort || "default").trim()
    if (sortBy === this.data.sortBy) return
    triggerHapticFeedback("light")
    this.changeFilters({ sortBy })
  },

  handleHotSearchTap(event) {
    const keyword = String(event.currentTarget.dataset.keyword || "").trim()
    if (!keyword) return
    triggerHapticFeedback("light")
    this.changeFilters({ keyword })
  },

  handleResetAllFilters() {
    triggerHapticFeedback("selection")
    this.handleClearTrip()
    this.changeFilters(DEFAULT_FILTERS)
  },

  handleLoadMore() {
    if (this.data.loadingCars || this.data.searchDebouncing || !this.data.hasMore) {
      return
    }

    this.loadCars({ append: true })
  },

  handleCarTap(event) {
    const detail = event.detail || {}
    const carId = detail.carId || event.currentTarget.dataset.carId

    if (!carId) {
      return
    }

    const findCar = (list) => {
      const arr = Array.isArray(list) ? list : []
      for (let i = 0; i < arr.length; i++) {
        const c = arr[i]
        if (c && String(c.id || "") === String(carId)) return c
      }
      return null
    }
    const targetCar = findCar(this.data.filteredCars) || findCar(this.data.cars)
    if (targetCar) {
      const preloadUrls = []
      if (targetCar.cover) preloadUrls.push(targetCar.cover)
      if (Array.isArray(targetCar.images)) {
        targetCar.images.forEach((img) => {
          if (img && preloadUrls.indexOf(img) === -1) preloadUrls.push(img)
        })
      }
      if (preloadUrls.length) {
        try {
          preloadImages(preloadUrls.slice(0, 4), { priority: 90, imageTransform: DETAIL_IMAGE })
        } catch (e) {}
      }
      try {
        const app = typeof getApp === "function" ? getApp() : null
        if (app && app.globalData) {
          app.globalData._tempCarDetailPreview = targetCar
        }
      } catch (e) {}
    }

    const action = this.getController().beginAction()
    const cityParam = this.data.selectedCity ? `&city=${encodeURIComponent(this.data.selectedCity)}` : ""
    const { startDate, endDate } = this.refreshTrip()
    const dates = startDate ? `&startDate=${startDate}&endDate=${endDate}` : ""
    wx.navigateTo({
      url: `/pages/car-detail/car-detail?carId=${encodeURIComponent(carId)}${cityParam}${dates}`,
      fail: () => {
        if (!this.controller.isActionActive(action)) {
          return
        }
        wx.showToast({
          title: "车辆详情打开失败",
          icon: "none"
        })
      }
    })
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

    trackEvent("phone_call")

    const action = this.getController().beginAction()
    wx.makePhoneCall({
      phoneNumber: phone,
      fail: (error) => {
        if (!this.controller.isActionActive(action)) {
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

  handleRetryLoad() {
    if (this.data.loadingCars || this.data.searchDebouncing) {
      return
    }

    this.loadCars()
  },

  handleDismissAnnouncement() {
    triggerHapticFeedback("light")
    this.setData({ announcementDismissed: true })
  },

  onShareAppMessage() {
    trackEvent("share")
    const params = ["channel=wechat_share"]
    if (this.data.currentCategory && this.data.currentCategory !== "all") params.push(`category=${encodeURIComponent(this.data.currentCategory)}`)
    if (this.data.selectedCity) params.push(`city=${encodeURIComponent(this.data.selectedCity)}`)
    if (this.data.sortBy && this.data.sortBy !== "default") params.push(`sortBy=${encodeURIComponent(this.data.sortBy)}`)
    return {
      title: "爱迦租车",
      imageUrl: LIST_SHARE_IMAGE,
      path: `/pages/garage/garage?${params.join("&")}`
    }
  },

  onShareTimeline() {
    trackEvent("share")
    const params = ["channel=moments"]
    if (this.data.currentCategory && this.data.currentCategory !== "all") params.push(`category=${encodeURIComponent(this.data.currentCategory)}`)
    if (this.data.selectedCity) params.push(`city=${encodeURIComponent(this.data.selectedCity)}`)
    if (this.data.sortBy && this.data.sortBy !== "default") params.push(`sortBy=${encodeURIComponent(this.data.sortBy)}`)
    return {
      title: `${this.data.pageTitle || "爱迦租车"} · ${this.data.pageSubtitle || "甄选座驾，为每一次出发预留专属席位"}`,
      imageUrl: LIST_SHARE_IMAGE,
      query: params.join("&")
    }
  }
}))
