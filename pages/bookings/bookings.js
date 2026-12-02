const { themedPage } = require("../../shared/appearance")
const { createPerformanceHelpers } = require('../../shared/performance');
const { formatToastTitle } = require("../../shared/uiFeedback")
const { triggerHapticFeedback } = require("../../shared/hapticFeedback")
const { buildVehicleDisplayIdentity } = require("../../shared/vehicle")
const {
  activatePageNativeActions,
  beginPageNativeAction,
  cancelPageNativeActions,
  isPageNativeActionActive,
  isPageCurrent
} = require("../../shared/pageNativeAction")
const { onNetworkReconnect } = require("../../shared/networkStatus")
const {
  mapStatusText,
  mapStatusClass,
  canCancelBooking,
  buildStatusGuidance,
  buildJourneyProgress,
  buildListSummary,
  filterBookings
} = require("../../shared/bookingStatus")
const BOOKINGS_LOAD_TIMEOUT_MS = 15 * 1000
const BOOKING_CANCEL_TIMEOUT_MS = 12 * 1000

const FILTER_LABELS = {
  all: "全部预约",
  ongoing: "进行中",
  completed: "已完成",
  cancelled: "已取消"
}

Page(themedPage({
  data: {
    initialLoading: true,
    loading: false,
    loadFailed: false,
    loadErrorText: "预约列表加载失败，请稍后重试",
    list: [],
    visibleList: [],
    currentFilter: "all",
    currentFilterLabel: FILTER_LABELS.all,
    listSummary: {
      ongoing: 0,
      completed: 0,
      cancelled: 0
    },
    page: 0,
    pageSize: 20,
    hasMore: false
  },

  applyState(patch) { this.setData(patch) },

  onLoad() {
    const perf = createPerformanceHelpers(this); this._perf = perf; this.applyState = perf.applyState; this.flushStateNow = perf.flushStateNow;
    activatePageNativeActions(this)
    const app = typeof getApp === "function" ? getApp() : null
    const env =
      app &&
      app.globalData &&
      app.globalData.cloudEnvId
        ? app.globalData.cloudEnvId
        : undefined

    if (typeof wx !== "undefined" && wx.cloud && typeof wx.cloud.init === "function") {
      try {
        wx.cloud.init({
          env,
          traceUser: true
        })
      } catch (error) {
        console.error("[bookings] cloud init failed:", error)
      }
    }

    try {
      if (typeof wx !== "undefined" && typeof wx.getStorageSync === "function") {
        const snapshot = wx.getStorageSync("bookings_last_snapshot")
        if (Array.isArray(snapshot) && snapshot.length > 0) {
          this.applyBookingList(snapshot, {
            initialLoading: false,
            loading: false,
            loadFailed: false,
            page: 0,
            hasMore: true
          })
          this._lastBookingsLoadedAt = 0
        }
      }
    } catch (error) {
      console.error("[bookings] getStorageSync failed:", error)
    }

    this._unsubscribeNetwork = onNetworkReconnect(() => {
      if (this.data.loadFailed) {
        this.loadList()
      }
    })
  },

  onReachBottom() {
    this.handleLoadMore()
  },

  onShow() {
    if (!isPageCurrent(this)) return
    if (this._pendingBookingCancelFeedback) {
      const title = this._pendingBookingCancelFeedback
      this._pendingBookingCancelFeedback = ""
      wx.showToast({ title, icon: "none" })
    }
    if (this._bookingCancelTimer || (this.data.loading && !(this._bookingsNeedRefresh && this._bookingsLoadTimer))) {
      return
    }
    const now = Date.now()
    const isFresh =
      Boolean(this._lastBookingsLoadedAt) &&
      now - this._lastBookingsLoadedAt < 30 * 1000 &&
      Array.isArray(this.data.list) &&
      this.data.list.length > 0
    if (!isFresh || this.data.loadFailed || this._bookingsNeedRefresh) {
      this._bookingsNeedRefresh = false
      this.loadList()
    }
  },

  onPullDownRefresh() {
    if (this.data.loading || this._bookingCancelTimer) {
      if (typeof wx.stopPullDownRefresh === "function") {
        wx.stopPullDownRefresh()
      }
      return
    }
    this.loadList({
      done: () => {
        if (typeof wx.stopPullDownRefresh === "function") {
          wx.stopPullDownRefresh()
        }
      }
    })
  },

  onUnload() {
    cancelPageNativeActions(this)
    if (typeof this._unsubscribeNetwork === "function") {
      this._unsubscribeNetwork()
      this._unsubscribeNetwork = null
    }
    this._bookingsRequestId = Number(this._bookingsRequestId || 0) + 1
    this._bookingCancelSerial = Number(this._bookingCancelSerial || 0) + 1
    this._pendingBookingCancelFeedback = ""
    this.finishBookingsLoadEffects()
    this.clearBookingCancelTimer()
    if (this._perf && typeof this._perf.dispose === 'function') {
      try {
        this._perf.dispose();
      } catch (error) {
        console.error("[bookings] perf dispose failed:", error)
      }
    }
  },

  finishBookingsLoadEffects() {
    this.clearBookingsLoadTimer()
    if (typeof this._bookingsLoadDone === "function") {
      const done = this._bookingsLoadDone
      this._bookingsLoadDone = null
      try {
        done()
      } catch (error) {
        console.error("[bookings] done callback failed:", error)
      }
    }
  },

  loadList(input) {
    if (this._bookingCancelTimer) {
      if (input && typeof input.done === "function") {
        try { input.done() } catch (error) {}
      }
      return
    }
    const append = Boolean(input && input.append)
    const keepExisting = append || Boolean(this._preserveBookingCancelResult)
    const nextPage = append ? this.data.page + 1 : 0
    const requestId = Number(this._bookingsRequestId || 0) + 1
    this._bookingsRequestId = requestId
    this.finishBookingsLoadEffects()

    if (!wx.cloud || typeof wx.cloud.callFunction !== "function") {
      this.applyState({
        initialLoading: false,
        loading: false,
        loadFailed: true,
        loadErrorText: "云能力未初始化，请稍后重试",
        list: keepExisting ? this.data.list : [],
        visibleList: keepExisting ? this.data.visibleList : [],
        listSummary: keepExisting ? this.data.listSummary : buildListSummary([]),
        page: keepExisting ? this.data.page : 0,
        hasMore: keepExisting ? this.data.hasMore : false
      })
      if (input && typeof input.done === "function") {
        try {
          input.done()
        } catch (error) {
          console.error("Error executing input done callback:", error)
        }
      }
      return
    }

    this._bookingsLoadDone = input && typeof input.done === "function" ? input.done : null
    this.applyState({
      loading: true,
      loadFailed: false
    })

    let settled = false
    const finishRequest = () => {
      if (settled || requestId !== this._bookingsRequestId) {
        return false
      }
      settled = true
      this.finishBookingsLoadEffects()
      return true
    }
    const handleFailure = (message) => {
      if (!finishRequest()) {
        return
      }
      if (isPageCurrent(this)) wx.showToast({
        title: "加载失败",
        icon: "none"
      })
      this.applyState({
        initialLoading: false,
        loading: false,
        loadFailed: true,
        loadErrorText: String(message || "预约列表加载失败，请稍后重试"),
        list: keepExisting ? this.data.list : [],
        visibleList: keepExisting ? this.data.visibleList : [],
        listSummary: keepExisting ? this.data.listSummary : buildListSummary([]),
        page: keepExisting ? this.data.page : 0,
        hasMore: keepExisting ? this.data.hasMore : false
      })
    }

    this._bookingsLoadTimer = setTimeout(() => {
      handleFailure("预约列表加载超时，请检查网络后重试")
    }, BOOKINGS_LOAD_TIMEOUT_MS)

    const requestOptions = {
      name: "bookingMyList",
      data: {
        page: nextPage,
        pageSize: this.data.pageSize
      },
      success: (res) => {
        if (!finishRequest()) {
          return
        }
        const result = res && res.result ? res.result : null
        if (!result || !result.ok) {
          if (isPageCurrent(this)) wx.showToast({
          title: formatToastTitle(result && result.message, "加载失败"),
            icon: "none"
          })
          this.applyState({
            initialLoading: false,
            loading: false,
            loadFailed: true,
            loadErrorText: (result && result.message) || "预约列表加载失败，请稍后重试",
            list: keepExisting ? this.data.list : [],
            visibleList: keepExisting ? this.data.visibleList : [],
            listSummary: keepExisting ? this.data.listSummary : buildListSummary([]),
            page: keepExisting ? this.data.page : 0,
            hasMore: keepExisting ? this.data.hasMore : false
          })
          return
        }

        const rawList = Array.isArray(result.list) ? result.list : []
        const list = rawList.map((item) => {
          const vehicleIdentity = buildVehicleDisplayIdentity(item.vehicleName)
          return {
            ...item,
            ...vehicleIdentity,
            vehicleReference: item.vehicleReference || vehicleIdentity.vehicleReference,
            statusText: mapStatusText(item.status),
            statusClass: mapStatusClass(item.status),
            canCancel: canCancelBooking(item.status),
            statusGuidance: buildStatusGuidance(item.status),
            journeyProgress: buildJourneyProgress(item.status)
          }
        })
        const nextList = append ? this.data.list.concat(list) : list
        if (!append) this._preserveBookingCancelResult = false
        if (!append && typeof wx !== "undefined" && typeof wx.setStorageSync === "function") {
          try {
            wx.setStorageSync("bookings_last_snapshot", nextList)
          } catch (error) {
            console.error("[bookings] setStorageSync failed:", error)
          }
        }
        this.applyBookingList(nextList, {
          page: Number.isInteger(result.page) ? result.page : nextPage,
          hasMore: Boolean(result.hasMore),
          initialLoading: false,
          loading: false,
          loadFailed: false
        })
      },
      fail: (error) => {
        handleFailure((error && (error.errMsg || error.message)) || "预约列表加载失败，请稍后重试")
      }
    }

    try {
      wx.cloud.callFunction(requestOptions)
    } catch (error) {
      handleFailure((error && (error.errMsg || error.message)) || "预约列表加载失败，请稍后重试")
    }
  },

  clearBookingsLoadTimer() {
    if (!this._bookingsLoadTimer) {
      return
    }
    clearTimeout(this._bookingsLoadTimer)
    this._bookingsLoadTimer = null
  },

  applyBookingList(list, options) {
    const input = options && typeof options === "object" ? options : {}
    const filter = Object.prototype.hasOwnProperty.call(FILTER_LABELS, input.filter)
      ? input.filter
      : this.data.currentFilter
    const nextList = Array.isArray(list) ? list : []
    const patch = {
      list: nextList,
      visibleList: filterBookings(nextList, filter),
      listSummary: buildListSummary(nextList),
      currentFilter: filter,
      currentFilterLabel: FILTER_LABELS[filter]
    }
    if (Number.isInteger(input.page)) {
      patch.page = input.page
    }
    if (typeof input.hasMore === "boolean") {
      patch.hasMore = input.hasMore
    }
    if (typeof input.initialLoading !== "undefined") {
      patch.initialLoading = input.initialLoading
    }
    if (typeof input.loading !== "undefined") {
      patch.loading = input.loading
    }
    if (typeof input.loadFailed !== "undefined") {
      patch.loadFailed = input.loadFailed
    }
    this._lastBookingsLoadedAt = Date.now()
    this.applyState(patch)
  },

  handleFilterTap(event) {
    const filter = String(event.currentTarget.dataset.filter || "")
    if (
      !Object.prototype.hasOwnProperty.call(FILTER_LABELS, filter) ||
      filter === this.data.currentFilter
    ) {
      return
    }
    triggerHapticFeedback("light")
    this.applyBookingList(this.data.list, {
      filter
    })
  },

  handleShowAllBookings() {
    if (this.data.currentFilter !== "all") {
      triggerHapticFeedback("light")
      this.applyBookingList(this.data.list, {
        filter: "all"
      })
    }
  },

  handleLoadMore() {
    if (this.data.loading || !this.data.hasMore) {
      return
    }

    this.loadList({ append: true })
  },

  handleViewDetail(event) {
    const id = String(event.currentTarget.dataset.id || "").trim()
    if (!id) {
      return
    }

    const current = this.data.list.find((item) => item.id === id)
    this._bookingsNeedRefresh = true

    const action = beginPageNativeAction(this)
    wx.navigateTo({
      url: `/pages/booking-detail/booking-detail?id=${id}`,
      success: (res) => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        if (current && res && res.eventChannel) {
          res.eventChannel.emit("acceptBookingDetail", {
            booking: current
          })
        }
      },
      fail: () => {
        if (!isPageNativeActionActive(this, action) || !isPageCurrent(this)) {
          return
        }
        wx.showToast({
          title: "页面跳转失败",
          icon: "none"
        })
      }
    })
  },

  handleCancel(event) {
    const id = String(event.currentTarget.dataset.id || "").trim()
    if (!id || this.data.loading) {
      return
    }

    const action = beginPageNativeAction(this, {
      requireCurrent: true,
      exclusiveKey: "booking-cancel-confirmation"
    })
    let confirmationSettled = false
    wx.showModal({
      title: "取消预约",
      content: "已完成的预约不可取消。确认取消当前预约吗？",
      confirmText: "确认取消",
      confirmColor: "#d46868",
      success: (res) => {
        if (confirmationSettled) return
        confirmationSettled = true
        if (!isPageNativeActionActive(this, action) || !res || !res.confirm) {
          return
        }

        this.cancelBooking(id)
      }
    })
  },

  cancelBooking(id) {
    const bookingId = String(id || "").trim()
    if (!bookingId || this.data.loading || this._bookingCancelTimer) {
      return
    }
    if (!wx.cloud || typeof wx.cloud.callFunction !== "function") {
      wx.showToast({
        title: "云能力未初始化",
        icon: "none"
      })
      return
    }

    const cancelSerial = Number(this._bookingCancelSerial || 0) + 1
    this._bookingCancelSerial = cancelSerial
    this._pendingBookingCancelFeedback = ""
    this.clearBookingCancelTimer()
    this.applyState({
      loading: true
    })

    let settled = false
    const finishRequest = () => {
      if (settled || cancelSerial !== this._bookingCancelSerial) {
        return false
      }
      settled = true
      this.clearBookingCancelTimer()
      return true
    }
    const handleFailure = (message) => {
      if (!finishRequest()) {
        return
      }
      const title = formatToastTitle(message, "取消失败")
      if (isPageCurrent(this)) wx.showToast({
        title,
        icon: "none"
      })
      else this._pendingBookingCancelFeedback = title
      this.applyState({
        loading: false
      })
    }

    this._bookingCancelTimer = setTimeout(() => {
      handleFailure("取消预约超时，请重试")
    }, BOOKING_CANCEL_TIMEOUT_MS)

    const requestOptions = {
      name: "bookingCancel",
      data: { id: bookingId },
      success: (res) => {
        if (!finishRequest()) {
          return
        }
        const result = res && res.result ? res.result : null
        if (!result || !result.ok) {
          const title = formatToastTitle(result && result.message, "取消失败")
          if (isPageCurrent(this)) wx.showToast({
            title,
            icon: "none"
          })
          else this._pendingBookingCancelFeedback = title
          this.applyState({
            loading: false
          })
          return
        }

        const nextList = this.data.list.map((item) => item.id === bookingId ? {
          ...item,
          status: "cancelled",
          statusText: mapStatusText("cancelled"),
          statusClass: mapStatusClass("cancelled"),
          canCancel: false,
          statusGuidance: buildStatusGuidance("cancelled"),
          journeyProgress: buildJourneyProgress("cancelled")
        } : item)
        this._preserveBookingCancelResult = true
        this.applyBookingList(nextList, { loading: false })
        if (typeof wx.setStorageSync === "function") {
          try { wx.setStorageSync("bookings_last_snapshot", nextList.slice(0, this.data.pageSize || 20)) } catch (error) {}
        }
        if (!isPageCurrent(this)) {
          this._pendingBookingCancelFeedback = "预约已取消"
          this._bookingsNeedRefresh = true
          return
        }
        wx.showToast({
          title: "预约已取消",
          icon: "none"
        })
        this.loadList()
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

  clearBookingCancelTimer() {
    if (!this._bookingCancelTimer) {
      return
    }
    clearTimeout(this._bookingCancelTimer)
    this._bookingCancelTimer = null
  },

  handleBackGarage() {
    const action = beginPageNativeAction(this, { requireCurrent: true })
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
    if (this.data.loading || this._bookingCancelTimer) {
      return
    }
    this.loadList()
  },

  onShareAppMessage() {
    return {
      title: "爱迦租车 · 我的尊享自驾旅程",
      path: "/pages/bookings/bookings?channel=wechat_share"
    }
  }
}))
