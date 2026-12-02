const { themedPage } = require("../../shared/appearance")
const { closePageCsvPreview, openPageCsvPreview, beginPageCsvFileAction, isPageCsvFileActionActive, markPageCsvFileRemoved, applyPageCsvFileRemoval } = require("../../shared/pageCsvFileActions")
const { removeCsvFile, isUserCancelError } = require("../../shared/csvFile")
const { createPerformanceHelpers } = require('../../shared/performance');
const { cancelPagePermissionCheck, requirePagePermission } = require("../../shared/pageAuth")
const { formatToastTitle } = require("../../shared/uiFeedback")
const {
  activatePageNativeActions,
  beginPageNativeAction,
  cancelPageNativeActions,
  isPageNativeActionActive
} = require("../../shared/pageNativeAction")
const { buildHandoverReport, formatHandoverCsvContent, getHandoverFileName } = require("../../shared/handoverReport")
const { PRESET_CUSTOMER_TAGS, normalizeTags, autoTagBooking, deriveBookingIntelligentTags } = require("../../shared/bookingTags")
const {
  STATUS_TEXT_MAP,
  STATUS_CLASS_MAP,
  PRIORITY_TEXT_MAP,
  COORDINATION_TEXT_MAP,
  showStatusUpdateFeedback,
  normalizePhone,
  normalizeRemark
} = require("../../shared/bookingStatus")
const { formatDisplayTime } = require("../../shared/formatTime")
const { getRentalDiscountTier, formatYuan } = require("../../shared/rentalPricing")
const { calculateRentalDays, getChinaToday } = require("../../shared/dateUtils")
const BOOKING_DETAIL_LOAD_TIMEOUT_MS = 15 * 1000
const BOOKING_DETAIL_WRITE_TIMEOUT_MS = 20 * 1000
const HANDOVER_ANGLES = [
  { angle: "front", label: "车头" },
  { angle: "rear", label: "车尾" },
  { angle: "left", label: "左侧" },
  { angle: "right", label: "右侧" }
]
const HANDOVER_MAX_IMAGE_BYTES = 10 * 1024 * 1024
const { createImageUploadRequestId, uploadAdminImage } = require("../../shared/adminImageUpload")
const { chooseImageFiles } = require("../../shared/imageSelection")



function normalizeQuote(item) {
  const quote = item && typeof item === "object" ? item : {}
  return {
    id: quote.id || "",
    bookingId: quote.bookingId || "",
    startDate: quote.startDate || "",
    endDate: quote.endDate || "",
    rentalDays: Math.max(0, Number(quote.rentalDays || 0)),
    baseRentalCents: Math.max(0, Number(quote.baseRentalCents || 0)),
    protectionCents: Math.max(0, Number(quote.protectionCents || 0)),
    serviceFeeCents: Math.max(0, Number(quote.serviceFeeCents || 0)),
    deliveryFeeCents: Math.max(0, Number(quote.deliveryFeeCents || 0)),
    otherFeeCents: Math.max(0, Number(quote.otherFeeCents || 0)),
    totalCents: Math.max(0, Number(quote.totalCents || 0)),
    totalText: formatYuan(quote.totalCents),
    depositText: quote.depositText || "",
    validUntil: quote.validUntil || "",
    customerNote: quote.customerNote || "",
    adjustmentNote: quote.adjustmentNote || "",
    version: Math.max(0, Number(quote.version || 0)),
    revision: Math.max(0, Number(quote.revision || 0)),
    status: quote.status || "",
    statusText: {
      sent: "已发送",
      confirmed: "用户已确认",
      adjustment_requested: "用户申请调整",
      expired: "已失效"
    }[quote.status] || "草稿",
    sentAtText: formatDisplayTime(quote.sentAt),
    confirmedAtText: formatDisplayTime(quote.confirmedAt),
    adjustmentRequestedAtText: formatDisplayTime(quote.adjustmentRequestedAt),
    expiredAtText: formatDisplayTime(quote.expiredAt)
  }
}
function createQuoteForm(quote) {
  const source = quote && typeof quote === "object" ? quote : {}
  return {
    baseRentalAmount: formatYuan(source.baseRentalCents),
    protectionAmount: formatYuan(source.protectionCents),
    serviceFeeAmount: formatYuan(source.serviceFeeCents),
    deliveryFeeAmount: formatYuan(source.deliveryFeeCents),
    otherFeeAmount: formatYuan(source.otherFeeCents),
    depositText: source.depositText || "",
    validUntil: source.validUntil || "",
    customerNote: source.customerNote || ""
  }
}

function createHandoverForm() {
  return {
    expectedVersion: null,
    mileageKm: "",
    energyType: "fuel",
    energyLevelPercent: "",
    damageNote: "",
    additionalNote: "",
    photos: HANDOVER_ANGLES.map((item) => ({ ...item, fileId: "", url: "" }))
  }
}
function normalizeHandover(item) {
  const record = item && typeof item === "object" ? item : {}
  const status = String(record.status || "")
  const report = buildHandoverReport({}, record)
  const scratchItems = Array.isArray(record.scratchItems) ? record.scratchItems : []
  const scratchSummary = scratchItems.length > 0
    ? scratchItems.map((s) => `${s.partLabel || s.part || "部位"}: ${s.typeLabel || s.type || "损伤"}${s.description ? `(${s.description})` : ""}`).join("; ")
    : ""
  return {
    ...record,
    id: String(record.id || ""),
    stageText: record.stage === "return" ? "还车" : "取车",
    statusText: { submitted: "待用户核对", confirmed: "用户已核对", superseded: "已被新版本替代", archived: "已归档" }[status] || status,
    mileageText: report.mileageKm === null ? "里程未记录" : `${report.mileageKm} km`,
    energyText: report.energyLevelPercent === null || !report.energyType ? "能源未记录" : `${report.energyType === "electric" ? "电量" : "油量"} ${report.energyLevelPercent}%`,
    submittedAtText: formatDisplayTime(record.submittedAt),
    confirmedAtText: formatDisplayTime(record.confirmedAt),
    photos: Array.isArray(record.photos) ? record.photos : [],
    scratchSummary: scratchSummary || record.scratchSummary || ""
  }
}
function normalizeBooking(item) {
  const booking = item && typeof item === "object" ? item : {}
  const status = String(booking.status || "pending").trim() || "pending"
  const coordinationStatus =
    status === "completed" || status === "cancelled"
      ? "resolved"
      : COORDINATION_TEXT_MAP[booking.coordinationStatus]
        ? booking.coordinationStatus
        : "pending"
  return {
    id: booking.id || "",
    openid: booking.openid || "",
    vehicleId: booking.vehicleId || "",
    vehicleName: booking.vehicleName || "",
    userName: booking.userName || "",
    phone: booking.phone || "",
    startDate: booking.startDate || "",
    endDate: booking.endDate || "",
    city: booking.city || "",
    location: booking.location || "",
    pickupLocation: booking.pickupLocation || "",
    returnLocation: booking.returnLocation || "",
    note: booking.note || "",
    adminRemark: booking.adminRemark || "",
    adminRemarkDraft: booking.adminRemark || "",
    adminRemarkUpdatedAt: booking.adminRemarkUpdatedAt || "",
    tagBaseline: Array.isArray(booking.tags) ? booking.tags.slice() : null,
    tags: Array.isArray(booking.tags) ? normalizeTags(booking.tags) : autoTagBooking(booking),
    tagMap: (Array.isArray(booking.tags) ? normalizeTags(booking.tags) : autoTagBooking(booking)).reduce((acc, t) => { acc[t] = true; return acc }, {}),
    schedulePriority: PRIORITY_TEXT_MAP[booking.schedulePriority]
      ? booking.schedulePriority
      : "normal",
    coordinationStatus,
    coordinationUpdatedAt: booking.coordinationUpdatedAt || "",
    latestQuoteId: booking.latestQuoteId || "",
    latestQuoteVersion: Math.max(0, Number(booking.latestQuoteVersion || 0)),
    latestPickupHandoverId: booking.latestPickupHandoverId || "",
    latestPickupHandoverVersion: Math.max(0, Number(booking.latestPickupHandoverVersion || 0)),
    latestReturnHandoverId: booking.latestReturnHandoverId || "",
    latestReturnHandoverVersion: Math.max(0, Number(booking.latestReturnHandoverVersion || 0)),
    pickupHandoverConfirmedAt: booking.pickupHandoverConfirmedAt || "",
    returnHandoverConfirmedAt: booking.returnHandoverConfirmedAt || "",
    status,
    createdAt: booking.createdAt || "",
    updatedAt: booking.updatedAt || ""
  }
}
function normalizeConflictBooking(item) {
  const booking = item && typeof item === "object" ? item : {}
  const status = String(booking.status || "pending").trim() || "pending"
  const schedulePriority = PRIORITY_TEXT_MAP[booking.schedulePriority]
    ? booking.schedulePriority
    : "normal"
  const coordinationStatus =
    status === "completed" || status === "cancelled"
      ? "resolved"
      : COORDINATION_TEXT_MAP[booking.coordinationStatus]
        ? booking.coordinationStatus
        : "pending"
  return {
    id: booking.id || "",
    userName: booking.userName || "",
    phone: booking.phone || "",
    startDate: booking.startDate || "",
    endDate: booking.endDate || "",
    city: booking.city || "",
    status,
    statusText: STATUS_TEXT_MAP[status] || "待处理",
    statusClass: STATUS_CLASS_MAP[status] || "status-pending",
    schedulePriority,
    schedulePriorityText: PRIORITY_TEXT_MAP[schedulePriority],
    priorityClass: `priority-${schedulePriority}`,
    coordinationStatus,
    coordinationStatusText: COORDINATION_TEXT_MAP[coordinationStatus],
    coordinationClass: `coordination-${coordinationStatus}`
  }
}
const { reportDiagnostic } = require("../../shared/diagnostics")

Page(themedPage({
  data: {
    id: "",
    initialLoading: true,
    loading: false,
    loadFailed: false,
    loadErrorText: "预约详情加载失败，请稍后重试",
    pageAuthorized: false,
    booking: {},
    remarkDirty: false,
    statusText: "待联系",
    statusClass: "status-pending",
    createdAtText: "",
    updatedAtText: "",
    adminRemarkUpdatedAtText: "",
    customerReview: null,
    conflicts: [],
    conflictTotal: 0,
    conflictsTruncated: false,
    conflictsUnavailable: false,
    conflictCheckSkipped: false,
    coordinationLoading: false,
    coordinationEditable: false,
    coordinationUpdatedAtText: "",
    quoteLoading: false,
    quoteDirty: false,
    quoteDraft: {},
    quoteHistory: [],
    quotesUnavailable: false,
    quoteMinDate: getChinaToday(),
    quoteForm: createQuoteForm(),
    rentalDays: 0,
    recommendedDiscount: null,
    handoverLoading: false,
    handoverEnergyOptions: ["燃油", "纯电"],
    handoverStage: "pickup",
    handoverForm: createHandoverForm(),
    handoverHistory: [],
    handoverHistoryUnavailable: false,
    handoverReadyForCompletion: false,
    presetTags: PRESET_CUSTOMER_TAGS,
    recommendedTags: [],
    exportedHandoverPath: "",
    exportingHandover: false
  },
  applyState(patch) { this.setData(patch) },
  onLoad(options) {
    const perf = createPerformanceHelpers(this); this._perf = perf; this.applyState = perf.applyState; this.flushStateNow = perf.flushStateNow;
    activatePageNativeActions(this)
    const id = String((options && options.id) || "").trim()
    this.setData({ id })
    const app = getApp()
    const env = app && app.globalData && app.globalData.cloudEnvId ? app.globalData.cloudEnvId : undefined
    if (wx.cloud && typeof wx.cloud.init === "function") {
      try {
        wx.cloud.init({
          env,
          traceUser: true
        })
      } catch (error) {}
    }
    const eventChannel = this.getOpenerEventChannel && this.getOpenerEventChannel()
    if (eventChannel && typeof eventChannel.on === "function") {
      const eventAction = beginPageNativeAction(this)
      const handleManageBookingDetail = (payload) => {
        if (!isPageNativeActionActive(this, eventAction)) {
          return
        }
        const booking = normalizeBooking(payload && payload.booking)
        if (
          booking.id &&
          this.data.pageAuthorized &&
          !this.data.remarkDirty &&
          !this.isBookingDetailInteractionBusy()
        ) {
          this.applyBooking(booking)
        }
      }
      this._manageBookingDetailEventChannel = eventChannel
      this._manageBookingDetailEventHandler = handleManageBookingDetail
      eventChannel.on("acceptManageBookingDetail", handleManageBookingDetail)
    }
    requirePagePermission(this, {
      required: "canManageBookings",
      noPermissionMessage: "无权访问预约详情管理",
      onAuthorized: () => {
        if (this.data.id) {
          this.loadDetail()
          return
        }
        this.setData({ initialLoading: false })
      }
    })
  },
  onShow() {
    applyPageCsvFileRemoval(this)
    if (this._handoverExportNeedsReset) {
      this._handoverExportNeedsReset = false
      this.applyState({ exportingHandover: false })
    }
    if (this._handoverPhotoNeedsReset) {
      this._handoverPhotoNeedsReset = false
      this.applyState({ handoverLoading: false })
    }
    const photoFeedback = this._handoverPhotoDeferredFeedback
    if (photoFeedback) {
      this._handoverPhotoDeferredFeedback = null
      if (isPageNativeActionActive(this, photoFeedback.action) && this.data.id === photoFeedback.bookingId && this.data.handoverStage === photoFeedback.stage) {
        wx.showToast({ title: photoFeedback.message, icon: "none" })
      }
    }
    if (typeof this._bookingDetailMutationDeferredResult === "function") {
      const deliverResult = this._bookingDetailMutationDeferredResult
      this._bookingDetailMutationDeferredResult = null
      deliverResult()
      return
    }
    if (
      this.data.pageAuthorized &&
      this.data.id &&
      !this.data.remarkDirty &&
      !this.data.quoteDirty &&
      !this.data.handoverLoading &&
      !this._bookingDetailMutationActive &&
      !this._bookingDetailStatusFeedbackPending
    ) {
      this.loadDetail()
    }
  },
  isBookingDetailInteractionBusy() {
    return Boolean(
      this.data.loading ||
      this.data.coordinationLoading ||
      this.data.quoteLoading ||
      this.data.handoverLoading ||
      this._bookingDetailMutationActive ||
      this._bookingDetailStatusFeedbackPending
    )
  },
  onPullDownRefresh() {
    if (
      this.isBookingDetailInteractionBusy() ||
      this.data.remarkDirty ||
      this.data.quoteDirty
    ) {
      if (typeof wx.stopPullDownRefresh === "function") {
        wx.stopPullDownRefresh()
      }
      return
    }
    this.loadDetail({
      done: () => {
        if (typeof wx.stopPullDownRefresh === "function") {
          wx.stopPullDownRefresh()
        }
      }
    })
  },
  onHide() { closePageCsvPreview(this) },
  handleCloseCsvPreview() { closePageCsvPreview(this) },
  onUnload() {
    closePageCsvPreview(this, { unload: true })
    cancelPagePermissionCheck(this)
    cancelPageNativeActions(this)
    if (
      this._manageBookingDetailEventChannel &&
      typeof this._manageBookingDetailEventChannel.off === "function" &&
      this._manageBookingDetailEventHandler
    ) {
      this._manageBookingDetailEventChannel.off(
        "acceptManageBookingDetail",
        this._manageBookingDetailEventHandler
      )
    }
    this._manageBookingDetailEventChannel = null
    this._manageBookingDetailEventHandler = null
    this._bookingDetailRequestId = Number(this._bookingDetailRequestId || 0) + 1
    this._bookingDetailMutationRequestId =
      Number(this._bookingDetailMutationRequestId || 0) + 1
    this.finishBookingDetailLoadEffects()
    this.clearBookingDetailTimer()
    this.clearBookingDetailMutationTimer()
    this._bookingDetailMutationDeferredResult = null
    this._bookingDetailMutationActive = false
    this._bookingDetailStatusFeedbackPending = false
    this._handoverRequestId = Number(this._handoverRequestId || 0) + 1
    if (this._handoverPhotoTimer) clearTimeout(this._handoverPhotoTimer)
    this._handoverPhotoTimer = null
    if (this._handoverUploadTask) this._handoverUploadTask.abort()
    this._handoverUploadTask = null
    this._handoverPhotoDeferredFeedback = null
    if (this._handoverExportTimer) clearTimeout(this._handoverExportTimer)
    this._handoverExportTimer = null
    this.cleanupPendingHandoverUploads()
    if (this._perf && typeof this._perf.dispose === 'function') {
      try {
        this._perf.dispose();
      } catch (e) {
        reportDiagnostic("[booking-manage-detail] perf dispose failed")
      }
    }
  },
  applyBooking(booking, conflictResult, quoteResult, handoverResult, handoverHistoryUnavailable = false) {
    const conflictData = conflictResult && typeof conflictResult === "object"
      ? conflictResult
      : {}
    const quoteData = quoteResult && typeof quoteResult === "object" ? quoteResult : {}
    const quoteDraft = normalizeQuote(quoteData.draft)
    const quoteHistory = Array.isArray(quoteData.history)
      ? quoteData.history.map(normalizeQuote)
      : []
    const handoverHistory = Array.isArray(handoverResult)
      ? handoverResult.map(normalizeHandover)
      : []
    const latestPickup = handoverHistory.find((item) => item.id === booking.latestPickupHandoverId)
    const latestReturn = handoverHistory.find((item) => item.id === booking.latestReturnHandoverId)
    // Match the inclusive calendar-day estimate; saved formal quotes are unchanged.
    const rentalDays = calculateRentalDays(booking.startDate, booking.endDate)
    const tier = booking.rentalDiscountUnavailable ? null : getRentalDiscountTier(rentalDays, booking.rentalDiscountTiers)
    const recommendedDiscount = tier ? {
      minDays: tier.minDays,
      discountRate: tier.discountRate,
      label: tier.label,
      discountPercent: Math.round((1 - tier.discountRate) * 100)
    } : null
    let customerReview = booking.customerReview || null
    if (!customerReview && booking.id && typeof wx !== "undefined" && typeof wx.getStorageSync === "function") {
      try {
        const stored = wx.getStorageSync(`booking_review_${booking.id}`)
        if (stored && stored.rating) customerReview = stored
      } catch (e) {}
    }
    const intelligentTags = deriveBookingIntelligentTags(booking)
    const currentTagMap = booking.tagMap || {}
    const recommendedTags = intelligentTags.filter((tag) => !currentTagMap[tag])
    this.applyState({
      booking,
      recommendedTags,
      rentalDays,
      quoteDateRangeTooLong: rentalDays > 47,
      recommendedDiscount,
      customerReview,
      remarkDirty: false,
      initialLoading: false,
      loading: false,
      loadFailed: false,
      statusText: STATUS_TEXT_MAP[booking.status] || "待联系",
      statusClass: STATUS_CLASS_MAP[booking.status] || "status-pending",
      createdAtText: formatDisplayTime(booking.createdAt),
      updatedAtText: formatDisplayTime(booking.updatedAt),
      adminRemarkUpdatedAtText: formatDisplayTime(booking.adminRemarkUpdatedAt),
      coordinationUpdatedAtText: formatDisplayTime(booking.coordinationUpdatedAt),
      coordinationEditable: !["completed", "cancelled"].includes(booking.status),
      coordinationLoading: false,
      quoteLoading: false,
      quoteDirty: false,
      quoteDraft,
      quoteHistory,
      quotesUnavailable: Boolean(quoteData.unavailable),
      quoteForm: createQuoteForm(quoteDraft),
      handoverLoading: false,
      handoverHistory,
      handoverHistoryUnavailable: Boolean(handoverHistoryUnavailable),
      handoverReadyForCompletion: Boolean(latestPickup && latestPickup.status === "confirmed" && latestReturn && latestReturn.status === "confirmed"),
      conflicts: Array.isArray(conflictData.list)
        ? conflictData.list.map(normalizeConflictBooking)
        : [],
      conflictTotal: Math.max(0, Number(conflictData.total || 0)),
      conflictsTruncated: Boolean(conflictData.truncated),
      conflictsUnavailable: Boolean(conflictData.unavailable),
      conflictCheckSkipped: Boolean(conflictData.skipped)
    })
  },
  finishBookingDetailLoadEffects() {
    this.clearBookingDetailTimer()
    if (typeof this._bookingDetailLoadDone === "function") {
      const done = this._bookingDetailLoadDone
      this._bookingDetailLoadDone = null
      try {
        done()
      } catch (error) {}
    }
  },
  loadDetail(options) {
    const input = options && typeof options === "object" ? options : {}
    const id = String(this.data.id || "").trim()
    if (!id) {
      this.applyState({
        initialLoading: false,
        loading: false
      })
      if (typeof input.done === "function") {
        try { input.done() } catch (e) {}
      }
      return
    }
    if (
      this.data.coordinationLoading ||
      this.data.remarkDirty ||
      this.data.quoteDirty ||
      this.data.handoverLoading ||
      this._bookingDetailMutationActive ||
      this._bookingDetailStatusFeedbackPending
    ) {
      if (typeof input.done === "function") {
        try { input.done() } catch (e) {}
      }
      return
    }
    const requestId = Number(this._bookingDetailRequestId || 0) + 1
    this._bookingDetailRequestId = requestId
    this.finishBookingDetailLoadEffects()
    if (!wx.cloud || typeof wx.cloud.callFunction !== "function") {
      this.applyState({
        initialLoading: false,
        loading: false,
        loadFailed: true,
        loadErrorText: "云能力未初始化，请稍后重试"
      })
      if (typeof input.done === "function") {
        try { input.done() } catch (e) {}
      }
      return
    }
    this._bookingDetailLoadDone = typeof input.done === "function" ? input.done : null
    this.applyState({
      loading: true,
      loadFailed: false
    })
    let settled = false
    const finishRequest = () => {
      if (settled || this._bookingDetailRequestId !== requestId) {
        return false
      }
      settled = true
      this.finishBookingDetailLoadEffects()
      return true
    }
    const handleFailure = (message) => {
      if (!finishRequest()) {
        return
      }
      wx.showToast({
        title: formatToastTitle(message, "加载失败"),
        icon: "none"
      })
      this.applyState({
        initialLoading: false,
        loading: false,
        loadFailed: true,
        loadErrorText: message || "预约详情加载失败，请稍后重试"
      })
    }
    this._bookingDetailTimer = setTimeout(() => {
      handleFailure("详情加载超时，请重试")
    }, BOOKING_DETAIL_LOAD_TIMEOUT_MS)
    const requestOptions = {
      name: "bookingDetail",
      data: {
        id
      },
      success: (res) => {
        if (!finishRequest()) {
          return
        }
        const result = res && res.result ? res.result : null
        const current = result && result.ok ? result.detail : null
        if (!current) {
          wx.showToast({
            title: formatToastTitle(result && result.message, "预约不存在"),
            icon: "none"
          })
          this.applyState({
            initialLoading: false,
            loading: false,
            loadFailed: true,
            loadErrorText: (result && result.message) || "预约详情加载失败，请稍后重试"
          })
          return
        }
        this.applyBooking(normalizeBooking(current), {
          list: result.conflicts,
          total: result.conflictTotal,
          truncated: result.conflictsTruncated,
          unavailable: result.conflictsUnavailable,
          skipped: result.conflictCheckSkipped
        }, {
          draft: result.quoteDraft,
          history: result.quoteHistory,
          unavailable: result.quotesUnavailable
        }, result.handoverHistory, result.handoverHistoryUnavailable)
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
  handleRemarkInput(event) {
    if (this.isBookingDetailInteractionBusy()) {
      return
    }
    const value = normalizeRemark(event.detail && event.detail.value)
    const savedValue = normalizeRemark(
      this.data.booking && this.data.booking.adminRemark
    )
    this.setData({
      "booking.adminRemarkDraft": value,
      remarkDirty: value !== savedValue
    })
  },
  handleSaveRemark() {
    if (
      this.data.loading ||
      this.data.coordinationLoading ||
      this._bookingDetailMutationActive ||
      !this.data.id
    ) {
      return
    }
    const id = String(this.data.id || "").trim()
    const adminRemark = normalizeRemark(this.data.booking.adminRemarkDraft)
    this.runBookingDetailMutation({
      name: "bookingUpdateAdminRemark",
      data: {
        id,
        adminRemark,
        expectedAdminRemark: normalizeRemark(this.data.booking.adminRemark)
      },
      startState: { loading: true },
      endState: { loading: false },
      timeoutTitle: "保存超时，请重试",
      failureFallback: "保存失败",
      onResult: (result, isCurrent) => {
        if (!result || !result.ok) {
          if (result && result.code === "VERSION_CONFLICT") {
            this.applyState({ loading: false })
            this.promptReloadRemark()
            return
          }
          wx.showToast({
            title: formatToastTitle(result && result.message, "保存失败"),
            icon: "none"
          })
          this.applyState({ loading: false })
          return
        }
        wx.showToast({
          title: "备注已保存",
          icon: "none"
        })
        if (isCurrent()) {
          const savedRemark = typeof result.adminRemark === "string" ? normalizeRemark(result.adminRemark) : adminRemark
          this.applyState({
            "booking.adminRemark": savedRemark,
            "booking.adminRemarkDraft": savedRemark,
            remarkDirty: false,
            loading: false
          })
          this.loadDetail()
        }
      }
    })
  },
  handleQuoteInput(event) {
    if (this.isBookingDetailInteractionBusy()) return
    const field = String(event.currentTarget.dataset.field || "")
    const allowed = ["baseRentalAmount", "protectionAmount", "serviceFeeAmount", "deliveryFeeAmount", "otherFeeAmount", "depositText", "customerNote"]
    if (!allowed.includes(field)) return
    const maxLength = field === "customerNote" ? 300 : field === "depositText" ? 200 : 20
    this.setData({ [`quoteForm.${field}`]: String(event.detail && event.detail.value || "").slice(0, maxLength), quoteDirty: true })
  },
  promptReloadRemark() {
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.showModal({
      title: "备注已更新",
      confirmColor: "#528fff",
      content: "其他操作已修改备注。重新加载会替换本次输入，请核对最新内容后再修改。",
      confirmText: "重新加载",
      cancelText: "保留输入",
      success: (choice) => {
        if (!isPageNativeActionActive(this, action) || !choice || !choice.confirm) return
        this.applyState({ remarkDirty: false })
        this.loadDetail()
      }
    })
  },
  handleQuoteValidUntilChange(event) {
    if (this.isBookingDetailInteractionBusy()) return
    this.setData({ "quoteForm.validUntil": String(event.detail && event.detail.value || ""), quoteDirty: true })
  },
  handleApplyRecommendedDiscount() {
    if (this.isBookingDetailInteractionBusy()) return
    const tier = this.data.recommendedDiscount
    if (!tier || !tier.discountRate) return
    const currentBase = parseFloat(this.data.quoteForm && this.data.quoteForm.baseRentalAmount) || 0
    if (currentBase <= 0) {
      wx.showToast({ title: "请先输入基础租金", icon: "none" })
      return
    }
    const discounted = (currentBase * tier.discountRate).toFixed(2)
    if (this.data.quoteForm) {
      this.data.quoteForm.baseRentalAmount = discounted
    }
    this.setData({
      "quoteForm.baseRentalAmount": discounted,
      quoteDirty: true
    })
    wx.showToast({
      title: `已应用${tier.label}`,
      icon: "none"
    })
  },
  buildQuotePayload(action) {
    const form = this.data.quoteForm || {}
    return {
      action,
      bookingId: String(this.data.id || ""),
      expectedQuoteVersion: Number(this.data.booking.latestQuoteVersion || 0),
      expectedDraftRevision: Number(this.data.quoteDraft.revision || 0),
      baseRentalAmount: form.baseRentalAmount,
      protectionAmount: form.protectionAmount,
      serviceFeeAmount: form.serviceFeeAmount,
      deliveryFeeAmount: form.deliveryFeeAmount,
      otherFeeAmount: form.otherFeeAmount,
      depositText: form.depositText,
      validUntil: form.validUntil,
      customerNote: form.customerNote
    }
  },
  handleSaveQuoteDraft() {
    if (this.isBookingDetailInteractionBusy() || !this.data.id) return
    if (this.data.quoteDateRangeTooLong) { wx.showToast({ title: "用车日期超过47天", icon: "none" }); return }
    const payload = this.buildQuotePayload("saveDraft")
    const key = JSON.stringify(payload)
    if (!this._quoteDraftSnapshot || this._quoteDraftSnapshot.key !== key) {
      this._quoteDraftSnapshot = { key, requestId: `draft_${Date.now()}_${Math.random().toString(36).slice(2, 10)}` }
    }
    this.runBookingDetailMutation({
      name: "bookingQuoteManage",
      data: { ...payload, requestId: this._quoteDraftSnapshot.requestId },
      startState: { quoteLoading: true },
      endState: { quoteLoading: false },
      timeoutTitle: "报价保存超时，请重试",
      failureFallback: "报价保存失败",
      onResult: (result, isCurrent) => {
        if (!result || !result.ok) {
          this.applyState({ quoteLoading: false })
          if (result && result.code === "VERSION_CONFLICT") { this.promptReloadQuote(); return }
          wx.showToast({ title: formatToastTitle(result && result.message, "报价保存失败"), icon: "none" })
          return
        }
        wx.showToast({ title: "报价草稿已保存", icon: "none" })
        this._quoteDraftSnapshot = null
        this.applyState({ quoteLoading: false, quoteDirty: false, ...(result.quote ? { quoteDraft: normalizeQuote(result.quote) } : {}) })
        if (isCurrent()) this.loadDetail()
      }
    })
  },
  handleSendQuote() {
    if (this.isBookingDetailInteractionBusy() || this.data.quoteDirty || !this.data.quoteDraft.id) return
    if (this.data.quoteDateRangeTooLong) { wx.showToast({ title: "用车日期超过47天", icon: "none" }); return }
    const payload = {
      action: "send", bookingId: this.data.id,
      expectedQuoteVersion: Number(this.data.booking.latestQuoteVersion || 0),
      expectedDraftRevision: Number(this.data.quoteDraft.revision || 0)
    }
    const snapshotKey = JSON.stringify(payload)
    if (!this._quoteSendSnapshot || this._quoteSendSnapshot.key !== snapshotKey) {
      this._quoteSendSnapshot = { key: snapshotKey, requestId: `quote_${Date.now()}_${Math.random().toString(36).slice(2, 10)}` }
    }
    const requestId = this._quoteSendSnapshot.requestId
    const action = beginPageNativeAction(this, { exclusiveKey: "quote-send-confirmation", requireCurrent: true })
    wx.showModal({
      title: "发送报价",
      content: `确认发送报价 v${this.data.quoteDraft.version}？发送后该版本不可修改。`,
      confirmText: "确认发送",
      confirmColor: "#528fff",
      success: (res) => {
        if (!isPageNativeActionActive(this, action) || !res || !res.confirm) return
        if (this.data.id !== payload.bookingId || this.data.quoteDirty ||
            Number(this.data.booking.latestQuoteVersion || 0) !== payload.expectedQuoteVersion ||
            Number(this.data.quoteDraft.revision || 0) !== payload.expectedDraftRevision) {
          wx.showToast({ title: "报价已更新，请核对", icon: "none" })
          return
        }
        this.runBookingDetailMutation({
          name: "bookingQuoteManage",
          data: { ...payload, requestId },
          startState: { quoteLoading: true },
          endState: { quoteLoading: false },
          timeoutTitle: "报价发送超时，请重试",
          failureFallback: "报价发送失败",
          onResult: (result, isCurrent, deliverResult) => {
            if (!result || !result.ok) {
              this.applyState({ quoteLoading: false })
              if (result && result.code === "VERSION_CONFLICT") { this.promptReloadQuote(); return }
              wx.showToast({ title: formatToastTitle(result && result.message, "报价发送失败"), icon: "none" })
              return
            }
            showStatusUpdateFeedback(result, () => deliverResult(() => {
              this.applyState({ quoteLoading: false })
              if (isCurrent()) this.loadDetail()
            }))
          }
        })
      }
    })
  },
  promptReloadQuote() {
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.showModal({
      title: "报价已更新",
      confirmColor: "#528fff",
      content: "其他操作已更新报价。重新加载会替换当前填写内容，请核对最新金额后再保存或发送。",
      confirmText: "重新加载",
      cancelText: "保留输入",
      success: (choice) => {
        if (!isPageNativeActionActive(this, action) || !choice || !choice.confirm) return
        this.applyState({ quoteDirty: false })
        this.loadDetail()
      }
    })
  },
  handleExpireQuote(event) {
    if (this.isBookingDetailInteractionBusy()) return
    const quoteId = String(event.currentTarget.dataset.id || "")
    if (!quoteId) return
    this.runBookingDetailMutation({
      name: "bookingQuoteManage",
      data: { action: "expire", bookingId: this.data.id, quoteId },
      startState: { quoteLoading: true },
      endState: { quoteLoading: false },
      timeoutTitle: "报价失效操作超时",
      failureFallback: "报价失效操作失败",
      onResult: (result, isCurrent) => {
        wx.showToast({ title: formatToastTitle(result && result.message, result && result.ok ? "报价已失效" : "操作失败"), icon: "none" })
        this.applyState({ quoteLoading: false })
        if (result && result.ok && isCurrent()) this.loadDetail()
      }
    })
  },
  handleUpdateCoordination(event) {
    if (
      this.data.loading ||
      this.data.coordinationLoading ||
      this.data.quoteLoading ||
      this._bookingDetailMutationActive ||
      this.data.remarkDirty ||
      !this.data.coordinationEditable ||
      !this.data.id
    ) {
      return
    }
    const field = String(event.currentTarget.dataset.field || "")
    const value = String(event.currentTarget.dataset.value || "")
    if (
      (field !== "schedulePriority" && field !== "coordinationStatus") ||
      (field === "schedulePriority" && !PRIORITY_TEXT_MAP[value]) ||
      (field === "coordinationStatus" && !COORDINATION_TEXT_MAP[value])
    ) {
      return
    }
    const schedulePriority =
      field === "schedulePriority" ? value : this.data.booking.schedulePriority
    const coordinationStatus =
      field === "coordinationStatus" ? value : this.data.booking.coordinationStatus
    if (
      schedulePriority === this.data.booking.schedulePriority &&
      coordinationStatus === this.data.booking.coordinationStatus
    ) {
      return
    }
    const id = String(this.data.id || "").trim()
    this.runBookingDetailMutation({
      name: "bookingUpdateCoordination",
      data: {
        id,
        [field]: value,
        expectedValues: { [field]: this.data.booking[field] }
      },
      startState: { coordinationLoading: true },
      endState: { coordinationLoading: false },
      timeoutTitle: "协调更新超时，请重试",
      failureFallback: "协调更新失败",
      onResult: (result, isCurrent) => {
        if (!result || !result.ok) {
          wx.showToast({
            title: formatToastTitle(result && result.message, "协调更新失败"),
            icon: "none"
          })
          this.applyState({ coordinationLoading: false })
          return
        }
        wx.showToast({
          title: result.changed === false ? "协调安排未变化" : "协调安排已更新",
          icon: "none"
        })
        this.applyState({
          "booking.schedulePriority": PRIORITY_TEXT_MAP[result.schedulePriority] ? result.schedulePriority : schedulePriority,
          "booking.coordinationStatus": COORDINATION_TEXT_MAP[result.coordinationStatus] ? result.coordinationStatus : coordinationStatus,
          coordinationLoading: false
        })
        if (isCurrent()) {
          this.loadDetail()
        }
      }
    })
  },
  callPhone(value) {
    if (this.isBookingDetailInteractionBusy()) {
      return
    }
    const phone = normalizePhone(value)
    if (!phone) {
      wx.showToast({
        title: "手机号不可用",
        icon: "none"
      })
      return
    }
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.makePhoneCall({
      phoneNumber: phone,
      fail: (error) => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        const message = error && (error.errMsg || error.message)
        if (message && String(message).includes("cancel")) {
          return
        }
        wx.showToast({
          title: "拨号失败，请复制号码",
          icon: "none"
        })
      }
    })
  },
  handleCallPhone() {
    this.callPhone(this.data.booking && this.data.booking.phone)
  },
  handleConflictCall(event) {
    this.callPhone(event.currentTarget.dataset.phone)
  },
  handleConflictTap(event) {
    const id = String(event.currentTarget.dataset.id || "").trim()
    if (this.isBookingDetailInteractionBusy() || !id || id === this.data.id) {
      return
    }
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.navigateTo({
      url: `/pages/booking-manage-detail/booking-manage-detail?id=${id}`,
      fail: () => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        wx.showToast({
          title: "冲突预约打开失败",
          icon: "none"
        })
      }
    })
  },
  handleCopyContact(event) {
    if (this.isBookingDetailInteractionBusy()) {
      return
    }
    const field = String(event.currentTarget.dataset.field || "")
    const labels = {
      phone: "手机号",
      openid: "OpenID"
    }
    if (!labels[field]) {
      return
    }
    const value = String((this.data.booking && this.data.booking[field]) || "").trim()
    if (!value) {
      wx.showToast({
        title: `${labels[field]}为空`,
        icon: "none"
      })
      return
    }
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.setClipboardData({
      data: value,
      success: () => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        wx.showToast({
          title: `${labels[field]}已复制`,
          icon: "none"
        })
      },
      fail: () => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        wx.showToast({
          title: `${labels[field]}复制失败`,
          icon: "none"
        })
      }
    })
  },
  handleHandoverStageChange(event) {
    if (this.isBookingDetailInteractionBusy()) return
    const stage = String(event.currentTarget.dataset.stage || "")
    if (!["pickup", "return"].includes(stage) || stage === this.data.handoverStage) return
    const bookingId = this.data.id
    const previousStage = this.data.handoverStage
    const form = this.data.handoverForm
    const snapshot = JSON.stringify(form)
    const fileList = form.photos.map((item) => item.fileId).filter(Boolean)
    const action = beginPageNativeAction(this, { exclusiveKey: "handover-stage-confirmation", requireCurrent: true })
    if (!isPageNativeActionActive(this, action)) return
    const applyStage = () => {
      if (!isPageNativeActionActive(this, action) || this.isBookingDetailInteractionBusy() ||
          this.data.id !== bookingId || this.data.handoverStage !== previousStage ||
          JSON.stringify(this.data.handoverForm) !== snapshot) return
      if (fileList.length) this.queueHandoverUploadCleanup(fileList, previousStage, bookingId)
      this._handoverSubmitSnapshot = null
      this.setData({ handoverStage: stage, handoverForm: createHandoverForm() })
    }
    const hasDraft = [form.mileageKm, form.energyLevelPercent, form.damageNote, form.additionalNote].some((value) => String(value || "").length > 0) ||
      form.energyType !== "fuel" || form.photos.some((item) => item.fileId || item.url)
    if (!hasDraft) {
      applyStage()
      return
    }
    try {
      wx.showModal({
        title: "切换交接阶段",
        content: "切换会清空本次未提交的交接内容和照片，是否继续？",
        confirmText: "放弃并切换",
        cancelText: "继续填写",
        confirmColor: "#528fff",
        success: (choice) => {
          if (isPageNativeActionActive(this, action) && choice && choice.confirm) applyStage()
        }
      })
    } catch (error) {
      if (isPageNativeActionActive(this, action)) wx.showToast({ title: "暂时无法切换，请重试", icon: "none" })
    }
  },
  handleHandoverInput(event) {
    if (this.data.handoverLoading) return
    const field = String(event.currentTarget.dataset.field || "")
    if (!["mileageKm", "energyLevelPercent", "damageNote", "additionalNote"].includes(field)) return
    this.captureHandoverVersion()
    const maxLength = field.includes("Note") ? 500 : 8
    this.setData({ [`handoverForm.${field}`]: String(event.detail && event.detail.value || "").slice(0, maxLength) })
  },
  handleHandoverEnergyType(event) {
    if (this.data.handoverLoading) return
    this.captureHandoverVersion()
    const values = ["fuel", "electric"]
    this.setData({ "handoverForm.energyType": values[Number(event.detail && event.detail.value)] || "fuel" })
  },
  handleChooseHandoverPhoto(event) {
    if (this.isBookingDetailInteractionBusy() || !wx.cloud || !wx.cloud.callFunction) return
    const angle = String(event.currentTarget.dataset.angle || "")
    const index = this.data.handoverForm.photos.findIndex((item) => item.angle === angle)
    if (index < 0) return
    const bookingId = this.data.id
    const stage = this.data.handoverStage
    this.captureHandoverVersion()
    const action = beginPageNativeAction(this, { exclusiveKey: "handover-photo", requireCurrent: true })
    let settled = false
    const isActive = () => !settled && isPageNativeActionActive(this, action) && this.data.id === bookingId && this.data.handoverStage === stage
    const finish = (message) => {
      if (settled) return
      const active = isActive()
      settled = true
      if (this._handoverPhotoTimer) clearTimeout(this._handoverPhotoTimer)
      this._handoverPhotoTimer = null
      this._handoverUploadTask = null
      if (!active) {
        this._handoverPhotoNeedsReset = true
        if (message && !this._nativeActionsUnloaded) {
          this._handoverPhotoDeferredFeedback = { action, bookingId, stage, message }
        }
        return
      }
      this.applyState({ handoverLoading: false })
      if (message) wx.showToast({ title: message, icon: "none" })
    }
    this.applyState({ handoverLoading: true })
    const chooseOptions = {
      count: 1,
      sizeType: ["compressed", "original"],
      sourceType: ["camera", "album"],
      success: (selection) => {
        if (!isActive()) { finish(); return }
        const path = selection && selection.tempFilePaths && selection.tempFilePaths[0]
        const file = selection && selection.tempFiles && selection.tempFiles[0]
        const extension = String(path || "").split(".").pop().toLowerCase()
        if (!path || !["jpg", "jpeg", "png", "webp"].includes(extension) || Number(file && file.size || 0) > HANDOVER_MAX_IMAGE_BYTES) {
          finish("图片格式或大小有误")
          return
        }
        const renewTimeout = (timeout = 20000) => {
          if (settled) return
          if (this._handoverPhotoTimer) clearTimeout(this._handoverPhotoTimer)
          this._handoverPhotoTimer = setTimeout(() => {
            const task = this._handoverUploadTask
            finish("图片上传超时")
            if (task) task.abort()
          }, timeout)
        }
        renewTimeout()
        const uploadOptions = {
          kind: "handover",
          targetId: bookingId,
          stage,
          requestId: createImageUploadRequestId(),
          extension,
          filePath: path,
          onProgress: ({ phase }) => renewTimeout(phase === "verifying" ? 65000 : 20000),
          success: (upload) => {
            const fileId = String(upload && upload.fileID || "")
            if (!isActive()) {
              if (fileId) this.queueHandoverUploadCleanup([fileId], stage, bookingId)
              finish()
              return
            }
            if (!fileId) {
              finish("图片上传失败")
              return
            }
            const oldFileId = this.data.handoverForm.photos[index].fileId
            if (oldFileId) this.queueHandoverUploadCleanup([oldFileId], stage)
            this.setData({
              [`handoverForm.photos[${index}].fileId`]: fileId,
              [`handoverForm.photos[${index}].url`]: path
            })
            finish()
          },
          fail: (error) => {
            const match = String(error && error.errMsg || "").match(/^image upload ([A-Z][A-Z0-9_]*)$/)
            const code = error && typeof error.code === "string" ? error.code : match ? match[1] : ""
            const titles = {
              FORBIDDEN: "无图片上传权限",
              UPLOAD_LIMIT: "上传数量或频次已达限",
              STATUS_NOT_ALLOWED: "预约状态不允许上传",
              PICKUP_NOT_CONFIRMED: "请先核对取车记录",
              NOT_FOUND: "上传目标不存在",
              UPLOAD_BUSY: "图片处理中，请稍后",
              UPLOAD_EXPIRED: "上传已过期，请重选",
              VALIDATION_ERROR: "图片格式或大小有误",
              INTERNAL_ERROR: "上传服务暂不可用",
              IDEMPOTENCY_CONFLICT: "请重新选择图片",
              UPLOAD_INCOMPLETE: "图片未传完，请重选"
            }
            finish(Object.prototype.hasOwnProperty.call(titles, code) ? titles[code] : "图片上传失败，请重试")
          }
        }
        try {
          const task = uploadAdminImage(uploadOptions)
          if (!settled) this._handoverUploadTask = task
        } catch (error) { finish("图片上传失败，请重试") }
      },
      fail: (error) => {
        finish(String(error && error.errMsg || "").includes("cancel") ? "" : "选择图片失败，请重试")
      }
    }
    try { chooseImageFiles(chooseOptions) } catch (error) { finish("选择图片失败，请重试") }
  },
  queueHandoverUploadCleanup(fileList, stage, bookingId) {
    const files = (Array.isArray(fileList) ? fileList : []).filter(Boolean)
    if (!files.length || !wx.cloud || !wx.cloud.callFunction) return
    try { wx.cloud.callFunction({
      name: "bookingHandover",
      data: { action: "cleanupUpload", bookingId: bookingId || this.data.id, stage: stage || this.data.handoverStage, fileList: files },
      fail: () => {}
    }) } catch (error) {}
  },
  cleanupPendingHandoverUploads() {
    const form = this.data && this.data.handoverForm
    const fileList = form && Array.isArray(form.photos) ? form.photos.map((item) => item.fileId).filter(Boolean) : []
    if (fileList.length) this.queueHandoverUploadCleanup(fileList, this.data.handoverStage)
  },
  captureHandoverVersion() {
    if (this.data.handoverForm.expectedVersion !== null && this.data.handoverForm.expectedVersion !== undefined) return
    const field = this.data.handoverStage === "pickup" ? "latestPickupHandoverVersion" : "latestReturnHandoverVersion"
    this.setData({ "handoverForm.expectedVersion": Number(this.data.booking[field] || 0) })
  },
  handleSubmitHandover() {
    if (this.isBookingDetailInteractionBusy() || this.data.booking.status !== "confirmed") return
    const form = this.data.handoverForm
    const mileageKm = Number(form.mileageKm)
    const energyLevelPercent = Number(form.energyLevelPercent)
    if (!String(form.mileageKm).trim() || !String(form.energyLevelPercent).trim() || !Number.isInteger(mileageKm) || mileageKm < 0 || !Number.isInteger(energyLevelPercent) || energyLevelPercent < 0 || energyLevelPercent > 100 || !String(form.damageNote).trim() || form.photos.some((item) => !item.fileId)) {
      wx.showToast({ title: "请完善交接信息", icon: "none" })
      return
    }
    const stage = this.data.handoverStage
    this.captureHandoverVersion()
    const payload = {
      action: "submit", bookingId: this.data.id, stage,
      expectedVersion: Number(this.data.handoverForm.expectedVersion || 0),
      mileageKm, energyType: form.energyType, energyLevelPercent,
      damageNote: String(form.damageNote).trim(), additionalNote: String(form.additionalNote).trim(),
      photos: form.photos.map((item) => ({ angle: item.angle, fileId: item.fileId }))
    }
    const snapshotKey = JSON.stringify(payload)
    if (!this._handoverSubmitSnapshot || this._handoverSubmitSnapshot.key !== snapshotKey) {
      this._handoverSubmitSnapshot = { key: snapshotKey, requestId: `handover_${Date.now()}_${Math.random().toString(36).slice(2, 10)}` }
    }
    this.runBookingDetailMutation({
      name: "bookingHandover",
      data: { ...payload, requestId: this._handoverSubmitSnapshot.requestId },
      startState: { handoverLoading: true },
      endState: { handoverLoading: false },
      timeoutTitle: "交接提交超时",
      failureFallback: "提交失败，请重试",
      onResult: (result, isCurrent) => {
        this.applyState({ handoverLoading: false })
        if (!result || !result.ok) {
          if (result && result.code === "VERSION_CONFLICT") { this.promptReloadHandover(); return }
          if (result && result.code === "IMAGE_DELETION_CONFLICT") { wx.showToast({ title: "请重新上传交接图片", icon: "none" }); return }
          wx.showToast({ title: formatToastTitle(result && result.message, "提交失败"), icon: "none" })
          return
        }
        this._handoverSubmitSnapshot = null
        this.setData({ handoverForm: createHandoverForm() })
        wx.showToast({ title: result.duplicate ? "记录已提交" : "交接记录已提交", icon: "none" })
        if (isCurrent()) this.loadDetail()
      }
    })
  },
  promptReloadHandover() {
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.showModal({
      title: "交接记录已更新",
      confirmColor: "#528fff",
      content: "请先核对最新交接记录。重新加载会清空本次未提交内容和照片。",
      confirmText: "重新加载",
      cancelText: "保留输入",
      success: (choice) => {
        if (!isPageNativeActionActive(this, action) || !choice || !choice.confirm) return
        this.cleanupPendingHandoverUploads()
        this._handoverSubmitSnapshot = null
        this.setData({ handoverForm: createHandoverForm() })
        this.loadDetail()
      }
    })
  },
  handlePreviewHandoverPhoto(event) {
    const url = String(event.currentTarget.dataset.url || "")
    const urls = (event.currentTarget.dataset.urls || []).filter(Boolean)
    const action = beginPageNativeAction(this, { requireCurrent: true })
    if (url && wx.previewImage) wx.previewImage({
      current: url,
      urls: urls.length ? urls : [url],
      fail: () => {
        if (isPageNativeActionActive(this, action)) wx.showToast({ title: "图片预览失败", icon: "none" })
      }
    })
  },
  handleHandoverImageError() {},
  handleArchiveHandover(event) {
    if (this.isBookingDetailInteractionBusy()) return
    const handoverId = String(event.currentTarget.dataset.id || "")
    const stage = String(event.currentTarget.dataset.stage || "")
    const action = beginPageNativeAction(this, { exclusiveKey: "handover-archive-confirmation", requireCurrent: true })
    wx.showModal({
      title: "归档交接记录",
      content: "归档会清除该版本的交接照片，文字审计信息会保留。确认继续？",
      confirmText: "确认归档",
      confirmColor: "#d46868",
      success: (choice) => {
        if (!isPageNativeActionActive(this, action) || !choice || !choice.confirm) return
        this.runBookingDetailMutation({
          name: "bookingHandover",
          data: { action: "archive", bookingId: this.data.id, handoverId, stage },
          startState: { handoverLoading: true },
          endState: { handoverLoading: false },
          timeoutTitle: "交接归档超时",
          failureFallback: "归档失败，请重试",
          onResult: (result, isCurrent) => {
            this.applyState({ handoverLoading: false })
            wx.showToast({ title: result && result.ok ? "已归档并进入清理队列" : formatToastTitle(result && result.message, "归档失败"), icon: "none" })
            if (result && result.ok && isCurrent()) this.loadDetail()
          }
        })
      }
    })
  },
  handleExportHandoverReport(event) {
    if (this.data.exportingHandover) return
    const action = beginPageNativeAction(this, { exclusiveKey: "handover-export", requireCurrent: true })
    const handoverId = event && event.currentTarget && event.currentTarget.dataset && event.currentTarget.dataset.id
    const history = Array.isArray(this.data.handoverHistory) ? this.data.handoverHistory : []
    const target = (handoverId && history.find((h) => h.id === handoverId)) || history[0] || this.data.handoverForm || {}
    this.setData({ exportingHandover: true })
    const csvContent = formatHandoverCsvContent(this.data.booking, target)
    const fileName = getHandoverFileName(this.data.booking, target)
    let fs
    try { fs = wx.getFileSystemManager && wx.getFileSystemManager() } catch (error) {}
    if (!fs || !wx.env || !wx.env.USER_DATA_PATH) {
      this.setData({ exportingHandover: false })
      if (typeof wx !== "undefined" && wx.showToast) wx.showToast({ title: "系统暂不支持文件导出", icon: "none" })
      return
    }
    const filePath = `${wx.env.USER_DATA_PATH}/${fileName}`
    const cleanupWrite = () => removeCsvFile(filePath).catch(() => {})
    let settled = false
    let writeSuccessHandled = false
    const finish = () => {
      if (settled) return false
      settled = true
      if (this._handoverExportTimer) clearTimeout(this._handoverExportTimer)
      this._handoverExportTimer = null
      if (!isPageNativeActionActive(this, action)) { this._handoverExportNeedsReset = true; return false }
      return true
    }
    const fail = () => {
      if (writeSuccessHandled) return
      cleanupWrite()
      if (!finish()) return
      this.setData({ exportingHandover: false })
      wx.showToast({ title: "留证单导出失败", icon: "none" })
    }
    this._handoverExportTimer = setTimeout(fail, BOOKING_DETAIL_WRITE_TIMEOUT_MS)
    const writeOptions = {
      filePath,
      data: csvContent,
      encoding: "utf8",
      success: () => {
        if (writeSuccessHandled) return
        writeSuccessHandled = true
        if (!finish()) {
          cleanupWrite()
          return
        }
        const previousPath = this.data.exportedHandoverPath
        closePageCsvPreview(this)
        this.setData({ exportedHandoverPath: filePath, exportingHandover: false })
        if (previousPath && previousPath !== filePath && typeof fs.unlink === "function") {
          try { fs.unlink({ filePath: previousPath, fail: () => {} }) } catch (error) {}
        }
        if (typeof wx !== "undefined" && wx.showToast) wx.showToast({ title: "留证单已导出", icon: "success" })
      },
      fail
    }
    try { fs.writeFile(writeOptions) } catch (error) { fail() }
  },
  handleOpenExportedHandover() {
    return openPageCsvPreview(this, this.data.exportedHandoverPath, this.data.exportedHandoverFileName, "exportedHandoverPath")
  },
  handleShareExportedHandover() {
    const filePath = this.data.exportedHandoverPath
    if (!filePath || typeof wx === "undefined") return
    const action = beginPageNativeAction(this, { requireCurrent: true })
    if (!isPageNativeActionActive(this, action)) return
    if (typeof wx.shareFileMessage !== "function") {
      wx.showToast({ title: "请升级微信后分享", icon: "none" })
      return
    }
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      if (!isPageNativeActionActive(this, action) || this.data.exportedHandoverPath !== filePath || isUserCancelError(error)) return
      wx.showToast({ title: "分享文件失败", icon: "none" })
    }
    const shareOptions = {
      filePath,
      success: () => { settled = true },
      fail
    }
    try { wx.shareFileMessage(shareOptions) } catch (error) { fail(error) }
  },
  handleDeleteExportedHandover() {
    const filePath = this.data.exportedHandoverPath
    if (!filePath) return
    const action = beginPageNativeAction(this, { requireCurrent: true })
    if (!isPageNativeActionActive(this, action)) return
    const fileAction = beginPageCsvFileAction(this, filePath, {
      pathField: "exportedHandoverPath",
      clearFields: ["exportedHandoverFileName", "exportedHandoverStage"]
    })
    return removeCsvFile(filePath).then(() => {
      if (!markPageCsvFileRemoved(this, fileAction) || !isPageNativeActionActive(this, action)) return
      applyPageCsvFileRemoval(this)
      wx.showToast({ title: "缓存已清理", icon: "none" })
    }).catch(() => {
      if (!isPageCsvFileActionActive(this, fileAction) || !isPageNativeActionActive(this, action)) return
      wx.showToast({ title: "清理失败", icon: "none" })
    })
  },
  handleToggleCustomerTag(event) {
    const dataset = event && event.currentTarget && event.currentTarget.dataset || {}
    const tag = String(dataset.tag || "").trim()
    if (!tag || !this.data.id) return
    const booking = this.data.booking || {}
    if (["completed", "cancelled"].includes(booking.status)) return
    if (
      this.data.loading ||
      this.data.coordinationLoading ||
      this.data.quoteLoading ||
      this.data.handoverLoading ||
      this._bookingDetailMutationActive
    ) {
      return
    }
    const currentTags = Array.isArray(booking.tags) ? [...booking.tags] : []
    const idx = currentTags.indexOf(tag)
    let nextTags
    if (idx >= 0) {
      if (dataset.recommended === true) return
      nextTags = currentTags.filter((t) => t !== tag)
    } else {
      if (currentTags.length >= 5) {
        if (typeof wx !== "undefined" && wx.showToast) wx.showToast({ title: "最多添加 5 个标签", icon: "none" })
        return
      }
      nextTags = [...currentTags, tag]
    }
    this.runBookingDetailMutation({
      name: "bookingUpdateCoordination",
      data: {
        id: this.data.id,
        tags: nextTags,
        expectedValues: {
          tags: Object.prototype.hasOwnProperty.call(booking, "tagBaseline")
            ? booking.tagBaseline
            : Array.isArray(booking.tags) ? booking.tags.slice() : null
        }
      },
      startState: { coordinationLoading: true },
      endState: { coordinationLoading: false },
      timeoutTitle: "标签保存超时",
      failureFallback: "标签保存失败",
      onResult: (result) => {
        this.applyState({ coordinationLoading: false })
        if (!result || !result.ok) {
          wx.showToast({ title: formatToastTitle(result && result.message, "标签保存失败"), icon: "none" })
          return
        }
        wx.showToast({ title: "标签已更新", icon: "none" })
        const savedTags = normalizeTags(result.tags || nextTags)
        const tagMap = savedTags.reduce((acc, t) => { acc[t] = true; return acc }, {})
        if (!this.data.booking) this.data.booking = {}
        this.data.booking.tags = savedTags
        this.data.booking.tagMap = tagMap
        this.data.booking.tagBaseline = savedTags.slice()
        const intelligentTags = deriveBookingIntelligentTags(this.data.booking)
        const recommendedTags = intelligentTags.filter((t) => !tagMap[t])
        this.data.recommendedTags = recommendedTags
        this.setData({
          "booking.tags": savedTags,
          "booking.tagBaseline": savedTags.slice(),
          "booking.tagMap": tagMap,
          recommendedTags
        })
      }
    })
  },
  handleApplyAllRecommendedTags() {
    if (
      this.data.loading ||
      this.data.coordinationLoading ||
      this.data.quoteLoading ||
      this.data.handoverLoading ||
      this._bookingDetailMutationActive ||
      !this.data.coordinationEditable ||
      !this.data.id
    ) {
      return
    }
    const booking = this.data.booking || {}
    if (["completed", "cancelled"].includes(booking.status)) return
    const recommended = Array.isArray(this.data.recommendedTags) ? this.data.recommendedTags : []
    if (!recommended.length) return
    const currentTags = Array.isArray(booking.tags) ? [...booking.tags] : []
    const combined = [...currentTags]
    for (const tag of recommended) {
      if (!combined.includes(tag) && combined.length < 5) {
        combined.push(tag)
      }
    }
    if (combined.length === currentTags.length) return
    const nextTags = normalizeTags(combined)
    this.runBookingDetailMutation({
      name: "bookingUpdateCoordination",
      data: {
        id: this.data.id,
        tags: nextTags,
        expectedValues: {
          tags: Object.prototype.hasOwnProperty.call(booking, "tagBaseline")
            ? booking.tagBaseline
            : Array.isArray(booking.tags) ? booking.tags.slice() : null
        }
      },
      startState: { coordinationLoading: true },
      endState: { coordinationLoading: false },
      timeoutTitle: "推荐标签应用超时",
      failureFallback: "推荐标签应用失败",
      onResult: (result) => {
        this.applyState({ coordinationLoading: false })
        if (!result || !result.ok) {
          wx.showToast({ title: formatToastTitle(result && result.message, "推荐标签保存失败"), icon: "none" })
          return
        }
        wx.showToast({ title: "已应用推荐标签", icon: "none" })
        const savedTags = normalizeTags(result.tags || nextTags)
        const tagMap = savedTags.reduce((acc, t) => { acc[t] = true; return acc }, {})
        if (!this.data.booking) this.data.booking = {}
        this.data.booking.tags = savedTags
        this.data.booking.tagMap = tagMap
        this.data.booking.tagBaseline = savedTags.slice()
        const intelligentTags = deriveBookingIntelligentTags(this.data.booking)
        const nextRecommendedTags = intelligentTags.filter((t) => !tagMap[t])
        this.data.recommendedTags = nextRecommendedTags
        this.setData({
          "booking.tags": savedTags,
          "booking.tagBaseline": savedTags.slice(),
          "booking.tagMap": tagMap,
          recommendedTags: nextRecommendedTags
        })
      }
    })
  },
  handleUpdateStatus(event) {
    if (
      this.data.loading ||
      this.data.coordinationLoading ||
      this.data.quoteLoading ||
      this.data.handoverLoading ||
      this._bookingDetailMutationActive ||
      this.data.remarkDirty ||
      !this.data.id
    ) {
      return
    }
    const status = String(event.currentTarget.dataset.status || "").trim()
    if (!status) {
      return
    }
    const statusText = STATUS_TEXT_MAP[status] || status
    const action = beginPageNativeAction(this, {
      exclusiveKey: "booking-status-confirmation",
      requireCurrent: true
    })
    wx.showModal({
      title: "更新状态",
      content: `确认将该预约更新为「${statusText}」？`,
      confirmText: "确认更新",
      confirmColor: status === "cancelled" ? "#d46868" : "#528fff",
      success: (res) => {
        if (!isPageNativeActionActive(this, action) || !res || !res.confirm) {
          return
        }
        this.updateStatus(status)
      }
    })
  },
  updateStatus(status) {
    if (
      this.data.loading ||
      this.data.coordinationLoading ||
      this.data.quoteLoading ||
      this.data.handoverLoading ||
      this._bookingDetailMutationActive ||
      this._bookingDetailStatusFeedbackPending ||
      this.data.remarkDirty
    ) {
      return
    }
    const id = String(this.data.id || "").trim()
    if (!id) {
      return
    }
    this.runBookingDetailMutation({
      name: "bookingUpdateStatus",
      data: {
        id,
        status
      },
      startState: { loading: true },
      endState: { loading: false },
      timeoutTitle: "更新超时，请重试",
      failureFallback: "更新失败",
      onResult: (result, isCurrent, deliverResult) => {
        if (!result || !result.ok) {
          wx.showToast({
            title: formatToastTitle(result && result.message, "更新失败"),
            icon: "none"
          })
          this.applyState({ loading: false })
          return
        }
        this.applyState({ loading: false })
        this._bookingDetailStatusFeedbackPending = true
        showStatusUpdateFeedback(result, () => deliverResult(() => {
          this._bookingDetailStatusFeedbackPending = false
          if (isCurrent()) {
            this.loadDetail()
          }
        }))
      }
    })
  },
  runBookingDetailMutation(options) {
    const input = options && typeof options === "object" ? options : {}
    if (
      this.data.loading ||
      this.data.coordinationLoading ||
      this._bookingDetailMutationActive ||
      this._bookingDetailStatusFeedbackPending
    ) {
      return
    }
    const nativeAction = beginPageNativeAction(this, { requireCurrent: true })
    if (!isPageNativeActionActive(this, nativeAction)) return
    if (!wx.cloud || typeof wx.cloud.callFunction !== "function") {
      if (input.endState) {
        this.applyState(input.endState)
      }
      wx.showToast({
        title: "云能力未初始化",
        icon: "none"
      })
      return
    }
    const requestId = Number(this._bookingDetailMutationRequestId || 0) + 1
    this._bookingDetailMutationRequestId = requestId
    const bookingId = this.data.id
    const lifecycleAction = { ...nativeAction, requireCurrent: false }
    this._bookingDetailMutationDeferredResult = null
    this._bookingDetailMutationActive = true
    this.clearBookingDetailMutationTimer()
    if (input.startState) {
      this.applyState(input.startState)
    }
    let settled = false
    const isRequestCurrent = () =>
      this._bookingDetailMutationRequestId === requestId && this.data.id === bookingId &&
      isPageNativeActionActive(this, lifecycleAction)
    const isCurrent = () => isRequestCurrent() && isPageNativeActionActive(this, nativeAction)
    const finishRequest = () => {
      if (settled || !isRequestCurrent()) {
        return false
      }
      settled = true
      this.clearBookingDetailMutationTimer()
      return true
    }
    const deliverResult = (callback) => {
      if (!isRequestCurrent()) return
      if (!isPageNativeActionActive(this, nativeAction)) {
        this._bookingDetailMutationDeferredResult = () => deliverResult(callback)
        return
      }
      this._bookingDetailMutationDeferredResult = null
      this._bookingDetailMutationActive = false
      callback()
    }
    const handleFailure = (message) => {
      if (!finishRequest()) {
        return
      }
      deliverResult(() => {
        if (input.endState) this.applyState(input.endState)
        wx.showToast({
          title: formatToastTitle(message, input.failureFallback || "操作失败"),
          icon: "none"
        })
      })
    }
    this._bookingDetailMutationTimer = setTimeout(() => {
      handleFailure(input.timeoutTitle || "操作超时，请重试")
    }, BOOKING_DETAIL_WRITE_TIMEOUT_MS)
    const requestOptions = {
      name: input.name,
      data: input.data,
      success: (res) => {
        if (!finishRequest()) {
          return
        }
        const result = res && res.result ? res.result : null
        deliverResult(() => {
          if (typeof input.onResult === "function") input.onResult(result, isCurrent, deliverResult)
          else if (input.endState) this.applyState(input.endState)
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
  clearBookingDetailTimer() {
    if (this._bookingDetailTimer) {
      clearTimeout(this._bookingDetailTimer)
      this._bookingDetailTimer = null
    }
  },
  clearBookingDetailMutationTimer() {
    if (this._bookingDetailMutationTimer) {
      clearTimeout(this._bookingDetailMutationTimer)
      this._bookingDetailMutationTimer = null
    }
  },
  handleRetryLoad() {
    if (this.isBookingDetailInteractionBusy() || this.data.remarkDirty) {
      return
    }
    this.loadDetail()
  },
  handleBackManage() {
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
            url: "/pages/booking-manage/booking-manage",
            fail: () => {
              if (!isPageNativeActionActive(this, action)) {
                return
              }
              wx.reLaunch({
                url: "/pages/booking-manage/booking-manage",
                fail: () => {
                  if (!isPageNativeActionActive(this, action)) {
                    return
                  }
                  wx.showToast({
                    title: "返回预约管理失败",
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
      url: "/pages/booking-manage/booking-manage",
      fail: () => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        wx.reLaunch({
          url: "/pages/booking-manage/booking-manage",
          fail: () => {
            if (!isPageNativeActionActive(this, action)) {
              return
            }
            wx.showToast({
              title: "返回预约管理失败",
              icon: "none"
            })
          }
        })
      }
    })
  }
}))
