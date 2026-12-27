const { themedPage } = require("../../shared/core/appearance")
const { closePageCsvPreview, openPageCsvPreview } = require("../../shared/core/pageCsvFileActions")
const { cancelPagePermissionCheck, requirePagePermission } = require("../../shared/services/pageAuth")
const { formatToastTitle } = require("../../shared/core/uiFeedback")
const {
  activatePageCsvFileActions,
  applyPageCsvFileRemoval,
  beginPageCsvFileAction,
  cancelPageCsvFileActions,
  cancelPageCsvWrites,
  isPageCsvFileActionActive,
  markPageCsvFileRemoved,
  savePageCsvFile
} = require("../../shared/core/pageCsvFileActions")
const {
  activatePageNativeActions,
  beginPageNativeAction,
  cancelPageNativeActions,
  isPageNativeActionActive
} = require("../../shared/core/pageNativeAction")
const { formatDisplayTime } = require("../../shared/core/formatTime")
const { STATUS_TEXT_MAP: BOOKING_STATUS_LABELS } = require("../../shared/domains/bookingStatus")
const {
  canShareCsvFile,
  isUserCancelError,

  removeCsvFile,
  shareCsvFile
} = require("../../shared/core/csvFile")
const INVENTORY_LOAD_TIMEOUT_MS = 15 * 1000
const INVENTORY_EXPORT_TIMEOUT_MS = 20 * 1000
const REQUEST_TYPE_LABELS = {
  access: "查询信息",
  correction: "更正信息",
  deletion: "删除信息"
}
const REQUEST_STATUS_LABELS = {
  pending: "待处理",
  processing: "处理中",
  completed: "已完成",
  rejected: "未通过",
  cancelled: "已撤回"
}
const REQUEST_TYPE_META = {
  access: {
    className: "request-type-access",
    iconClass: "request-type-icon-access"
  },
  correction: {
    className: "request-type-correction",
    iconClass: "request-type-icon-correction"
  },
  deletion: {
    className: "request-type-deletion",
    iconClass: "request-type-icon-deletion"
  }
}
const REQUEST_STATUS_CLASS = {
  pending: "request-status-pending",
  processing: "request-status-processing",
  completed: "request-status-completed",
  rejected: "request-status-rejected",
  cancelled: "request-status-cancelled"
}

function normalizeCategory(category, mapper) {
  const source = category && typeof category === "object" ? category : {}
  const list = Array.isArray(source.list) ? source.list.map(mapper) : []
  return {
    count: Number(source.count) || 0,
    truncated: Boolean(source.truncated),
    list
  }
}
function decorateCategory(key, category, unavailable, truncated, iconClass) {
  const isUnavailable = unavailable.includes(key)
  const isTruncated = truncated.includes(key) || Boolean(category.truncated)
  return {
    ...category,
    iconClass,
    isUnavailable,
    isTruncated,
    isComplete: !isUnavailable && !isTruncated,
    stateLabel: isUnavailable ? "暂不可用" : isTruncated ? "展示受限" : "核验完整",
    stateClass: isUnavailable
      ? "metric-state-unavailable"
      : isTruncated
        ? "metric-state-truncated"
        : "metric-state-complete"
  }
}
function buildViewData(result) {
  const request = result && result.request ? result.request : {}
  const categories = result && result.categories ? result.categories : {}
  const unavailable = Array.isArray(result && result.unavailable) ? result.unavailable : []
  const truncated = Array.isArray(result && result.truncated) ? result.truncated : []
  const unavailableLabels = {
    bookings: "预约数据",
    quotes: "报价数据",
    handovers: "交接数据",
    favorites: "收藏数据",
    privacyRequests: "隐私申请"
  }
  const bookings = decorateCategory(
    "bookings",
    normalizeCategory(categories.bookings, (item) => ({
      ...item,
      statusLabel: BOOKING_STATUS_LABELS[item.status] || "状态未知",
      createdAtText: formatDisplayTime(item.createdAt) || "—",
      dateText:
        item.startDate && item.endDate
          ? `${item.startDate} 至 ${item.endDate}`
          : item.startDate || item.endDate || "—"
    })),
    unavailable,
    truncated,
    "metric-native-icon-booking"
  )
  const favorites = decorateCategory(
    "favorites",
    normalizeCategory(categories.favorites, (item) => ({
      ...item,
      createdAtText: formatDisplayTime(item.createdAt) || "—"
    })),
    unavailable,
    truncated,
    "metric-native-icon-favorite"
  )
  const quotes = decorateCategory(
    "quotes",
    normalizeCategory(categories.quotes, (item) => ({
      ...item,
      totalText: (Math.max(0, Number(item.totalCents || 0)) / 100).toFixed(2),
      createdAtText: formatDisplayTime(item.createdAt) || "—"
    })),
    unavailable,
    truncated,
    "metric-native-icon-booking"
  )
  const privacyRequests = decorateCategory(
    "privacyRequests",
    normalizeCategory(categories.privacyRequests, (item) => ({
      ...item,
      typeLabel: REQUEST_TYPE_LABELS[item.type] || "隐私申请",
      statusLabel: REQUEST_STATUS_LABELS[item.status] || "状态未知",
      createdAtText: formatDisplayTime(item.createdAt) || "—"
    })),
    unavailable,
    truncated,
    "metric-native-icon-privacy"
  )
  const handovers = decorateCategory(
    "handovers",
    normalizeCategory(categories.handovers, (item) => ({
      ...item,
      stageLabel: item.stage === "return" ? "还车" : "取车",
      energyLabel: item.energyType === "electric" ? "电量" : "油量",
      createdAtText: formatDisplayTime(item.createdAt) || "—"
    })),
    unavailable,
    truncated,
    "metric-native-icon-booking"
  )
  const categoryList = [bookings, quotes, handovers, favorites, privacyRequests]
  const verifiedCategoryCount = categoryList.filter((item) => item.isComplete).length
  const totalRecordCount = categoryList.reduce((total, item) => total + item.count, 0)
  const requestTypeMeta = REQUEST_TYPE_META[request.type] || {
    className: "request-type-default",
    iconClass: "request-type-icon-default"
  }
  return {
    partial: Boolean(result && result.partial),
    verifiedCategoryCount,
    inventoryProgress: Math.round((verifiedCategoryCount / categoryList.length) * 100),
    inventoryStatusLabel: verifiedCategoryCount === categoryList.length ? "核验完整" : "需要继续核验",
    inventoryStatusClass:
      verifiedCategoryCount === categoryList.length ? "inventory-status-complete" : "inventory-status-partial",
    totalRecordCount,
    unavailable,
    truncated,
    unavailableText: unavailable
      .map((item) => unavailableLabels[item] || item)
      .join("、"),
    issueText: [
      unavailable.length
        ? `${unavailable.map((item) => unavailableLabels[item] || item).join("、")}暂不可用`
        : "",
      truncated.length
        ? `${truncated.map((item) => unavailableLabels[item] || item).join("、")}超过单类 200 条展示上限`
        : ""
    ]
      .filter(Boolean)
      .join("；"),
    request: {
      ...request,
      typeLabel: REQUEST_TYPE_LABELS[request.type] || "隐私申请",
      statusLabel: REQUEST_STATUS_LABELS[request.status] || "状态未知",
      typeClass: requestTypeMeta.className,
      typeIconClass: requestTypeMeta.iconClass,
      statusClass: REQUEST_STATUS_CLASS[request.status] || "request-status-unknown",
      createdAtText: formatDisplayTime(request.createdAt) || "—"
    },
    bookings,
    quotes,
    handovers,
    favorites,
    privacyRequests
  }
}
Page(themedPage({
  data: {
    pageAuthorized: false,
    requestId: "",
    loading: true,
    refreshing: false,
    loadError: "",
    exporting: false,
    exportFilePath: "",
    exportFileName: "",
    exportConfirmationPending: false,
    canShareExport: true,
    partial: false,
    unavailable: [],
    truncated: [],
    unavailableText: "",
    issueText: "",
    verifiedCategoryCount: 0,
    inventoryProgress: 0,
    inventoryStatusLabel: "等待核验",
    inventoryStatusClass: "inventory-status-pending",
    totalRecordCount: 0,
    request: {},
    bookings: { count: 0, truncated: false, list: [] },
    quotes: { count: 0, truncated: false, list: [] },
    handovers: { count: 0, truncated: false, list: [] },
    favorites: { count: 0, truncated: false, list: [] },
    privacyRequests: { count: 0, truncated: false, list: [] }
  },
  onLoad(options) {
    activatePageCsvFileActions(this)
    activatePageNativeActions(this)
    const requestId = String((options && options.id) || "").trim()
    this.setData({
      requestId,
      canShareExport: canShareCsvFile()
    })
    requirePagePermission(this, {
      required: "canManageRoles",
      noPermissionMessage: "无权核验隐私申请数据",
      onAuthorized: () => {
        if (!requestId) {
          this.setData({
            loading: false,
            loadError: "缺少隐私申请 ID"
          })
          return
        }
        this.loadInventory()
      }
    })
  },
  onHide() { closePageCsvPreview(this) },
  handleCloseCsvPreview() { closePageCsvPreview(this) },
  onUnload() {
    closePageCsvPreview(this, { unload: true })
    cancelPagePermissionCheck(this)
    cancelPageCsvFileActions(this)
    cancelPageNativeActions(this)
    this._inventoryRequestId = Number(this._inventoryRequestId || 0) + 1
    this._exportRequestSerial = Number(this._exportRequestSerial || 0) + 1
    this._exportNeedsReset = false
    this._exportDeferredResult = null
    this.finishInventoryRequestEffects()
    this.clearExportRequestTimer()
  },
  onShow() {
    this.applyExportFileRemoval()
    if (this._exportNeedsReset) {
      this._exportNeedsReset = false
      this.setData({ exporting: false })
    }
    const deferredResult = this._exportDeferredResult
    this._exportDeferredResult = null
    if (typeof deferredResult === "function") {
      deferredResult()
    }
  },
  onPullDownRefresh() {
    if (!this.data.pageAuthorized || !this.data.requestId) {
      wx.stopPullDownRefresh()
      return
    }
    this.loadInventory({
      refreshing: true,
      done: () => wx.stopPullDownRefresh()
    })
  },
  handleRefresh() {
    if (!this.data.loading && !this.data.refreshing && this.data.requestId) {
      this.loadInventory({ refreshing: true })
    }
  },
  handleCopyOpenid() {
    if (this.data.loading || this.data.refreshing || this.data.exporting) {
      return
    }
    const openid = String(this.data.request.openid || "")
    if (!openid) {
      wx.showToast({
        title: "申请账号不可用",
        icon: "none"
      })
      return
    }
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.setClipboardData({
      data: openid,
      success: () => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        wx.showToast({
          title: "申请账号已复制",
          icon: "none"
        })
      },
      fail: () => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        wx.showToast({
          title: "申请账号复制失败",
          icon: "none"
        })
      }
    })
  },
  handleBookingTap(event) {
    const id = String(event.currentTarget.dataset.id || "")
    if (this.data.loading || this.data.refreshing || this.data.exporting || !id) {
      return
    }
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.navigateTo({
      url: `/pages-admin/booking-manage-detail/booking-manage-detail?id=${encodeURIComponent(id)}`,
      fail: () => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        wx.showToast({
          title: "预约详情打开失败",
          icon: "none"
        })
      }
    })
  },
  handleExport() {
    if (this.data.loading || this.data.refreshing || this.data.exporting) {
      return
    }
    if (this.data.request.type !== "access") {
      wx.showToast({
        title: "仅查询信息申请可导出",
        icon: "none"
      })
      return
    }
    if (["cancelled", "rejected"].includes(this.data.request.status)) {
      wx.showToast({ title: "当前申请不可导出", icon: "none" })
      return
    }
    if (this.data.partial) {
      wx.showToast({
        title: "数据未就绪",
        icon: "none"
      })
      return
    }
    if (!wx.cloud || typeof wx.cloud.callFunction !== "function") {
      wx.showToast({
        title: "云能力未初始化",
        icon: "none"
      })
      return
    }
    const inventoryRequestId = String(this.data.requestId || "").trim()
    const action = beginPageNativeAction(this, {
      requireCurrent: true,
      exclusiveKey: "privacy-inventory-export-confirmation"
    })
    wx.showModal({
      title: "导出个人数据",
      content: "文件包含用户 OpenID、姓名、手机号和申请内容，请仅用于本次隐私申请并妥善保管。",
      confirmText: "确认导出",
      confirmColor: "#528fff",
      success: (modalResult) => {
        if (
          !isPageNativeActionActive(this, action) ||
          !modalResult ||
          !modalResult.confirm
        ) {
          return
        }
        if (
          this.data.loading || this.data.refreshing || this.data.exporting ||
          this.data.partial || this.data.request.type !== "access" ||
          ["cancelled", "rejected"].includes(this.data.request.status) ||
          inventoryRequestId !== String(this.data.requestId || "").trim()
        ) {
          return
        }
        const exportSerial = Number(this._exportRequestSerial || 0) + 1
        this._exportRequestSerial = exportSerial
        this.clearExportRequestTimer()
        this.setData({ exporting: true })
        let settled = false
        let preparationSettled = false
        const isActive = () => !settled && exportSerial === this._exportRequestSerial
        const finishRequest = () => {
          if (!isActive()) {
            return false
          }
          settled = true
          cancelPageCsvWrites(this)
          this.clearExportRequestTimer()
          return true
        }
        const handleFailure = (message, fallback = "导出失败") => {
          if (!finishRequest()) {
            return
          }
          this.deliverExportResult(action, exportSerial, () => {
            this.setData({ exporting: false })
            wx.showToast({
              title: formatToastTitle(message, fallback),
              icon: "none"
            })
          })
        }
        this._exportRequestTimer = setTimeout(() => {
          handleFailure("导出超时，请重试")
        }, INVENTORY_EXPORT_TIMEOUT_MS)
        const handlePreparationFailure = (error) => {
          if (preparationSettled) return
          preparationSettled = true
          handleFailure(error && (error.errMsg || error.message))
        }
        const requestOptions = {
          name: "privacyRequestDataInventory",
          data: {
            requestId: inventoryRequestId,
            mode: "export"
          },
          success: (res) => {
            if (!isActive() || preparationSettled) {
              return
            }
            preparationSettled = true
            const result = res && res.result ? res.result : null
            if (!result || !result.ok || !result.csvText || !result.exportToken) {
              handleFailure(result && result.message)
              return
            }
            if (!isPageNativeActionActive(this, action)) {
              finishRequest()
              this._exportNeedsReset = true
              return
            }
            savePageCsvFile(this, {
              fileName: result.fileName,
              fallbackFileName: `privacy-data-${inventoryRequestId}.csv`,
              csvText: result.csvText
            })
              .then(({ filePath, fileName }) => {
                if (!isActive() || !isPageNativeActionActive(this, action)) {
                  if (isActive()) { finishRequest(); this._exportNeedsReset = true }
                  if (filePath) {
                    removeCsvFile(filePath).catch(() => {})
                  }
                  return
                }
                const previousFilePath = this.data.exportFilePath
                closePageCsvPreview(this)
                this.setData({
                  exportFilePath: filePath,
                  exportFileName: fileName,
                  exportConfirmationPending: true
                })
                if (previousFilePath && previousFilePath !== filePath) {
                  removeCsvFile(previousFilePath).catch(() => {})
                }
                const confirmationOptions = {
                  name: "privacyRequestDataInventory",
                  data: { requestId: inventoryRequestId, mode: "confirmExport", exportToken: result.exportToken },
                  success: (confirmation) => {
                    const confirmed = confirmation && confirmation.result
                    if (!confirmed || !confirmed.ok) { handleFailure(confirmed && confirmed.message, "导出确认失败"); return }
                    if (!finishRequest()) return
                    this.deliverExportResult(action, exportSerial, () => {
                      this.setData({ exporting: false, exportConfirmationPending: false })
                      wx.showToast({ title: "个人数据已生成", icon: "none" })
                    })
                  },
                  fail: () => handleFailure("导出确认失败")
                }
                try {
                  wx.cloud.callFunction(confirmationOptions)
                } catch (error) {
                  handleFailure("导出确认失败")
                }
              })
              .catch((error) => {
                handleFailure(error && (error.errMsg || error.message), "保存失败")
              })
          },
          fail: handlePreparationFailure
        }
        try {
          wx.cloud.callFunction(requestOptions)
        } catch (error) {
          handlePreparationFailure(error)
        }
      }
    })
  },
  handleShareExportedFile() {
    if (this.data.exporting || !this.data.exportFilePath || !this.data.exportFileName) {
      return
    }
    const filePath = this.data.exportFilePath
    const action = beginPageCsvFileAction(this, filePath)
    const nativeAction = beginPageNativeAction(this, { requireCurrent: true })
    shareCsvFile(filePath, this.data.exportFileName).catch((error) => {
      if ((!isPageCsvFileActionActive(this, action) || !isPageNativeActionActive(this, nativeAction))) {
        return
      }
      if (isUserCancelError(error)) {
        return
      }
      this.handleOpenExportedFile()
    })
  },
  handleOpenExportedFile() {
    if (this.data.exporting || !this.data.exportFilePath) return
    return openPageCsvPreview(this, this.data.exportFilePath, this.data.exportFileName)
  },
  handleDeleteExportedFile() {
    const filePath = String(this.data.exportFilePath || "")
    if (this.data.exporting || !filePath) {
      return
    }
    const action = beginPageCsvFileAction(this, filePath)
    const nativeAction = beginPageNativeAction(this, { requireCurrent: true })
    wx.showModal({
      title: "删除本地个人数据",
      content: "将从当前设备删除这份 CSV，删除后无法恢复。云端用户数据和隐私申请不会受到影响。",
      confirmText: "确认删除",
      confirmColor: "#d46868",
      success: (res) => {
        if (
          this.data.exporting ||
          (!isPageCsvFileActionActive(this, action) || !isPageNativeActionActive(this, nativeAction)) ||
          !res.confirm
        ) {
          return
        }
        removeCsvFile(filePath)
          .then(() => {
            if (!markPageCsvFileRemoved(this, action) || !isPageNativeActionActive(this, nativeAction)) {
              return
            }
            this.applyExportFileRemoval()
            wx.showToast({
              title: "本地文件已删除",
              icon: "none"
            })
          })
          .catch((error) => {
            if ((!isPageCsvFileActionActive(this, action) || !isPageNativeActionActive(this, nativeAction))) {
              return
            }
            wx.showToast({
              title: "删除失败",
              icon: "none"
            })
          })
      }
    })
  },
  applyExportFileRemoval() {
    const hadPendingRemoval = Boolean(this._removedCsvFileAction)
    applyPageCsvFileRemoval(this)
    if (hadPendingRemoval && !this.data.exportFilePath && this.data.exportConfirmationPending) {
      this.setData({ exportConfirmationPending: false })
    }
  },
  deliverExportResult(action, exportSerial, callback) {
    if (exportSerial !== this._exportRequestSerial || this._nativeActionsUnloaded) {
      return
    }
    if (!isPageNativeActionActive(this, action)) {
      this._exportDeferredResult = () => this.deliverExportResult(action, exportSerial, callback)
      return
    }
    callback()
  },
  loadInventory(options) {
    const input = options && typeof options === "object" ? options : {}
    const requestId = Number(this._inventoryRequestId || 0) + 1
    this._inventoryRequestId = requestId
    this.finishInventoryRequestEffects()
    if (!wx.cloud || typeof wx.cloud.callFunction !== "function") {
      this.setData({
        loading: false,
        refreshing: false,
        loadError: "云能力未初始化"
      })
      if (typeof input.done === "function") {
        input.done()
      }
      return
    }
    this._inventoryRequestDone = typeof input.done === "function" ? input.done : null
    this.setData({
      loading: !input.refreshing,
      refreshing: Boolean(input.refreshing),
      loadError: ""
    })
    let settled = false
    const finishRequest = () => {
      if (settled || requestId !== this._inventoryRequestId) {
        return false
      }
      settled = true
      this.finishInventoryRequestEffects()
      return true
    }
    const handleFailure = (message) => {
      if (!finishRequest()) {
        return
      }
      this.setData({
        loading: false,
        refreshing: false,
        loadError: String(message || "相关数据核验失败，请稍后重试")
      })
    }
    this._inventoryRequestTimer = setTimeout(() => {
      handleFailure("相关数据核验超时，请检查网络后重试")
    }, INVENTORY_LOAD_TIMEOUT_MS)
    const inventoryRequestId = String(this.data.requestId || "").trim()
    const requestOptions = {
      name: "privacyRequestDataInventory",
      data: {
        requestId: inventoryRequestId
      },
      success: (res) => {
        if (!finishRequest()) {
          return
        }
        const result = res && res.result ? res.result : null
        if (!result || !result.ok) {
          this.setData({
            loading: false,
            refreshing: false,
            loadError: (result && result.message) || "相关数据核验失败，请稍后重试"
          })
          return
        }
        this.setData({
          loading: false,
          refreshing: false,
          loadError: "",
          ...buildViewData(result)
        })
      },
      fail: (error) => {
        handleFailure((error && (error.errMsg || error.message)) || "相关数据核验失败，请稍后重试")
      }
    }
    try {
      wx.cloud.callFunction(requestOptions)
    } catch (error) {
      handleFailure((error && (error.errMsg || error.message)) || "相关数据核验失败，请稍后重试")
    }
  },
  finishInventoryRequestEffects() {
    if (this._inventoryRequestTimer) {
      clearTimeout(this._inventoryRequestTimer)
      this._inventoryRequestTimer = null
    }
    const done = this._inventoryRequestDone
    this._inventoryRequestDone = null
    if (typeof done === "function") {
      done()
    }
  },
  clearExportRequestTimer() {
    if (!this._exportRequestTimer) {
      return
    }
    clearTimeout(this._exportRequestTimer)
    this._exportRequestTimer = null
  }
}))
