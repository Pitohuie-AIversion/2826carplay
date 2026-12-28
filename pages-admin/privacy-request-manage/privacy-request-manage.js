const { themedPage } = require("../../shared/core/appearance")
const { cancelPagePermissionCheck, requirePagePermission } = require("../../shared/services/pageAuth")
const { formatToastTitle } = require("../../shared/core/uiFeedback")
const {
  activatePageNativeActions,
  beginPageNativeAction,
  cancelPageNativeActions,
  isPageNativeActionActive
} = require("../../shared/core/pageNativeAction")
const { formatDisplayTime } = require("../../shared/core/formatTime")
const PRIVACY_MANAGE_LIST_TIMEOUT_MS = 15 * 1000
const PRIVACY_MANAGE_WRITE_TIMEOUT_MS = 20 * 1000
const {
  TYPE_FILTER_OPTIONS: TYPE_OPTIONS,
  STATUS_OPTIONS,
  TYPE_META,
  STATUS_META
} = require("../../shared/domains/privacy")
function getOptionLabel(options, value, fallback) {
  const option = options.find((item) => item.value === value)
  return option ? option.label : fallback
}
function buildRequestJourney(item) {
  const status = String(item.status || "pending")
  if (status === "processing") {
    return {
      journeyStage: 2,
      journeyProgress: 67,
      journeyClass: "request-journey-processing",
      journeyHint: item.type === "access" && !item.dataExportedAt
        ? "下一步：核验并导出个人数据"
        : "下一步：填写处理反馈并结束申请"
    }
  }
  if (status === "completed") {
    return {
      journeyStage: 3,
      journeyProgress: 100,
      journeyClass: "request-journey-completed",
      journeyHint: "本次隐私申请已完成"
    }
  }
  if (status === "rejected") {
    return {
      journeyStage: 3,
      journeyProgress: 100,
      journeyClass: "request-journey-rejected",
      journeyHint: "本次申请未通过，处理反馈已留存"
    }
  }
  if (status === "cancelled") {
    return {
      journeyStage: 1,
      journeyProgress: 33,
      journeyClass: "request-journey-cancelled",
      journeyHint: "用户已撤回，无需继续处理"
    }
  }
  return {
    journeyStage: 1,
    journeyProgress: 33,
    journeyClass: "request-journey-pending",
    journeyHint: "下一步：确认申请并开始处理"
  }
}

function normalizeRequestItem(item) {
  const statusMeta = STATUS_META[item.status] || STATUS_META.pending
  const typeMeta = TYPE_META[item.type] || {
    label: "隐私申请",
    className: "request-type-default",
    iconClass: "request-type-icon-default"
  }
  return {
    ...item,
    typeLabel: typeMeta.label,
    typeClass: typeMeta.className,
    typeIconClass: typeMeta.iconClass,
    statusLabel: statusMeta.label,
    statusClass: statusMeta.className,
    cardStatusClass: `request-status-${item.status || "pending"}`,
    createdAtText: formatDisplayTime(item.createdAt),
    dataExportedAtText: formatDisplayTime(item.dataExportedAt),
    canHandle: ["pending", "processing"].includes(item.status),
    ...buildRequestJourney(item)
  }
}

Page(themedPage({
  data: {
    pageAuthorized: false,
    typeOptions: TYPE_OPTIONS,
    statusOptions: STATUS_OPTIONS,
    currentType: "all",
    currentStatus: "pending",
    currentTypeLabel: "全部类型",
    currentStatusLabel: "待处理",
    keyword: "",
    initialLoading: true,
    loading: false,
    updatingId: "",
    hasLoaded: false,
    list: [],
    page: 0,
    pageSize: 20,
    hasMore: false,
    total: 0,
    truncated: false
  },
  onLoad() {
    activatePageNativeActions(this)
    requirePagePermission(this, {
      required: "canManageRoles",
      noPermissionMessage: "无权处理隐私申请",
      onAuthorized: () => this.fetchList()
    })
  },
  onShow() {
    const needsRefresh = this._privacyManageNeedsRefresh === true
    this._privacyManageNeedsRefresh = false
    if (typeof this._privacyManageDeferredResult === "function") {
      const resume = this._privacyManageDeferredResult
      this._privacyManageDeferredResult = null
      resume()
      return
    }
    if (
      this.data.pageAuthorized &&
      (this.data.hasLoaded || needsRefresh) &&
      (!this.data.loading || needsRefresh) &&
      !this.data.updatingId
    ) {
      this.fetchList(this._privacyManageReadFilters || this._privacyManageListFilters || {})
    }
  },
  onHide() {
    this._privacyManageNeedsRefresh = true
    this._privacyManageConfirmationAction = null
  },
  onUnload() {
    this._privacyManageConfirmationAction = null
    cancelPagePermissionCheck(this)
    cancelPageNativeActions(this)
    this._privacyManageListRequestId =
      Number(this._privacyManageListRequestId || 0) + 1
    this._privacyManageWriteRequestId =
      Number(this._privacyManageWriteRequestId || 0) + 1
    this.finishPrivacyManageListEffects()
    this.clearPrivacyManageWriteTimer()
    this._privacyManageWriteActive = false
    this._privacyManageDeferredResult = null
  },
  onPullDownRefresh() {
    if (!this.data.pageAuthorized || this.data.updatingId) {
      wx.stopPullDownRefresh()
      return
    }
    this.fetchList({
      done: () => wx.stopPullDownRefresh()
    })
  },
  handleTypeTap(event) {
    const value = String(event.currentTarget.dataset.value || "")
    if (
      this.data.updatingId ||
      !TYPE_OPTIONS.some((item) => item.value === value) ||
      value === this.data.currentType
    ) {
      return
    }
    this.setData({
      currentType: value,
      currentTypeLabel: getOptionLabel(TYPE_OPTIONS, value, "全部类型")
    })
    this.fetchList({ type: value })
  },
  handleStatusTap(event) {
    const value = String(event.currentTarget.dataset.value || "")
    if (
      this.data.updatingId ||
      !STATUS_OPTIONS.some((item) => item.value === value) ||
      value === this.data.currentStatus
    ) {
      return
    }
    this.setData({
      currentStatus: value,
      currentStatusLabel: getOptionLabel(STATUS_OPTIONS, value, "全部状态")
    })
    this.fetchList({ status: value })
  },
  handleKeywordInput(event) {
    this.setData({
      keyword: String((event.detail && event.detail.value) || "")
    })
  },
  handleClearKeyword() {
    if (!this.data.keyword || this.data.updatingId) {
      return
    }
    this.setData({ keyword: "" })
    this.fetchList({ keyword: "" })
  },
  handleSearch() {
    if (this.data.updatingId) {
      return
    }
    this.fetchList()
  },
  handleSearchConfirm(event) {
    if (this.data.updatingId) return
    const keyword = String(event && event.detail && event.detail.value !== undefined ? event.detail.value : this.data.keyword || "")
    this.setData({ keyword })
    this.fetchList({ keyword })
  },
  handleResetFilters() {
    if (
      this.data.updatingId ||
      (!this.data.keyword &&
        this.data.currentType === "all" &&
        this.data.currentStatus === "pending")
    ) {
      return
    }
    this.setData({
      keyword: "",
      currentType: "all",
      currentStatus: "pending",
      currentTypeLabel: "全部类型",
      currentStatusLabel: "待处理"
    })
    this.fetchList({ keyword: "", type: "all", status: "pending" })
  },
  handleLoadMore() {
    if (!this.data.loading && !this.data.updatingId && this.data.hasMore) {
      this.fetchList({ append: true })
    }
  },
  handleCopyOpenid(event) {
    if (this.data.loading || this.data.updatingId) {
      return
    }
    const openid = String(event.currentTarget.dataset.openid || "")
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
  handleInventoryTap(event) {
    const id = String(event.currentTarget.dataset.id || "")
    if (this.data.loading || this.data.updatingId || !id) {
      return
    }
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.navigateTo({
      url: `/pages-admin/privacy-data-inventory/privacy-data-inventory?id=${encodeURIComponent(id)}`,
      fail: () => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        wx.showToast({
          title: "数据清单打开失败",
          icon: "none"
        })
      }
    })
  },
  handleRequestAction(event) {
    const id = String(event.currentTarget.dataset.id || "")
    const item = this.data.list.find((record) => record.id === id)
    if (!item || !item.canHandle || this.data.loading || this.data.updatingId) {
      return
    }
    if (this._privacyManageConfirmationAction && isPageNativeActionActive(this, this._privacyManageConfirmationAction)) return
    const canComplete = item.type !== "access" || Boolean(item.dataExportedAt)
    const actions = []
    if (item.status === "pending") {
      actions.push({ label: "标记为处理中", status: "processing" })
    }
    if (canComplete) {
      actions.push({ label: "完成申请", status: "completed" })
    }
    actions.push({ label: "驳回申请", status: "rejected" })
    const nativeAction = beginPageNativeAction(this, {
      requireCurrent: true,
      exclusiveKey: "privacy-status-confirmation"
    })
    if (!isPageNativeActionActive(this, nativeAction)) return
    this._privacyManageConfirmationAction = nativeAction
    const handleFailure = (error) => this.failPrivacyManageConfirmation(nativeAction, error)
    try {
      wx.showActionSheet({
        alertText: "选择申请处理结果",
        itemList: actions.map((action) => action.label),
        itemColor: "#528fff",
        success: (res) => {
          if (!this.finishPrivacyManageConfirmation(nativeAction) || !isPageNativeActionActive(this, nativeAction) || !res) return
          const action = actions[res.tapIndex]
          if (!action) return
          if (action.status === "processing") {
            this.updateStatus(item, action.status, "")
            return
          }
          this.promptResolution(item, action)
        },
        fail: handleFailure
      })
    } catch (error) {
      handleFailure(error)
    }
  },
  promptResolution(item, action) {
    if (this.data.loading || this.data.updatingId || this._privacyManageWriteActive) return
    if (this._privacyManageConfirmationAction && isPageNativeActionActive(this, this._privacyManageConfirmationAction)) return
    const nativeAction = beginPageNativeAction(this, {
      requireCurrent: true,
      exclusiveKey: "privacy-status-confirmation"
    })
    if (!isPageNativeActionActive(this, nativeAction)) return
    this._privacyManageConfirmationAction = nativeAction
    const handleFailure = (error) => this.failPrivacyManageConfirmation(nativeAction, error)
    try {
      wx.showModal({
        title: action.status === "completed" ? "填写处理结果" : "填写未通过原因",
        content: "该说明会展示给申请用户，请清晰说明处理结果或后续方式。",
        confirmText: action.status === "completed" ? "提交结果" : "确认驳回",
        confirmColor: action.status === "completed" ? "#528fff" : "#d46868",
        editable: true,
        placeholderText: action.status === "completed" ? "例如：已完成核验并通过客服反馈" : "例如：依法需保留相关交易记录",
        success: (res) => {
          if (!this.finishPrivacyManageConfirmation(nativeAction) || !isPageNativeActionActive(this, nativeAction) || !res || !res.confirm) return
          const note = String(res.content || "").trim()
          if (note.length < 2) {
            wx.showToast({ title: "说明至少 2 字", icon: "none" })
            return
          }
          this.updateStatus(item, action.status, note)
        },
        fail: handleFailure
      })
    } catch (error) {
      handleFailure(error)
    }
  },
  finishPrivacyManageConfirmation(action) {
    if (this._privacyManageConfirmationAction !== action) return false
    this._privacyManageConfirmationAction = null
    return true
  },
  failPrivacyManageConfirmation(action, error) {
    if (!this.finishPrivacyManageConfirmation(action) || !isPageNativeActionActive(this, action)) return
    if (/cancel/i.test(String(error && (error.errMsg || error.message) || ""))) return
    wx.showToast({ title: "操作窗口打开失败", icon: "none" })
  },
  updateStatus(item, status, resolutionNote) {
    if (
      !item ||
      !item.id ||
      this.data.loading ||
      this.data.updatingId ||
      this._privacyManageWriteActive
    ) {
      return
    }
    const payload = {
      id: String(item.id),
      status: String(status || ""),
      resolutionNote: String(resolutionNote || "")
    }
    this.runPrivacyManageWrite({
      name: "privacyRequestUpdateStatus",
      data: payload,
      updatingId: payload.id,
      timeoutTitle: "更新超时，请重试",
      failureFallback: "更新失败",
      onResult: (result, isCurrent) => {
        if (!result || !result.ok) {
          if (result && result.code === "FORBIDDEN") {
            this._privacyManageConfirmedFilters = null
            this._privacyManageListFilters = null
            this.setData({ list: [], page: 0, total: 0, hasMore: false, truncated: false })
          }
          wx.showToast({
            title: formatToastTitle(result && result.message, "更新失败"),
            icon: "none"
          })
          this.setData({ updatingId: "" })
          return
        }
        this.applyConfirmedPrivacyStatus(result, payload)
        this.setData({ updatingId: "" })
        wx.showToast({
          title: "状态已更新",
          icon: "success"
        })
        if (isCurrent()) {
          this.fetchList(this._privacyManageListFilters || {})
        }
      }
    })
  },
  applyConfirmedPrivacyStatus(result, payload) {
    if (
      typeof result.id !== "string" || result.id.trim() !== payload.id.trim() ||
      !["processing", "completed", "rejected"].includes(result.status) ||
      result.status !== payload.status.trim() ||
      !this._privacyManageListFilters
    ) return
    const record = this.data.list.find((item) => item.id === result.id.trim())
    if (!record) return
    const filters = this._privacyManageListFilters
    const remove = Boolean(filters.status && filters.status !== result.status)
    const updated = normalizeRequestItem({ ...record, status: result.status, resolutionNote: payload.resolutionNote.trim() })
    this._privacyManageConfirmedFilters = { ...filters }
    this.setData({
      list: remove
        ? this.data.list.filter((item) => item.id !== record.id)
        : this.data.list.map((item) => item.id === record.id ? updated : item),
      total: remove ? Math.max(0, this.data.total - 1) : this.data.total
    })
  },
  runPrivacyManageWrite(options) {
    const input = options && typeof options === "object" ? options : {}
    if (this._privacyManageWriteActive) {
      return
    }
    if (!wx.cloud || typeof wx.cloud.callFunction !== "function") {
      this.setData({ updatingId: "" })
      wx.showToast({
        title: "云能力未初始化",
        icon: "none"
      })
      return
    }
    const requestId = Number(this._privacyManageWriteRequestId || 0) + 1
    this._privacyManageWriteRequestId = requestId
    this._privacyManageWriteActive = true
    const nativeAction = beginPageNativeAction(this, { requireCurrent: true })
    this._privacyManageDeferredResult = null
    this.clearPrivacyManageWriteTimer()
    this.setData({ updatingId: String(input.updatingId || "") })
    let settled = false
    const isCurrent = () => this._privacyManageWriteRequestId === requestId
    const deliverResult = (callback) => {
      if (!isCurrent()) return
      if (!isPageNativeActionActive(this, nativeAction)) {
        this._privacyManageDeferredResult = () => deliverResult(callback)
        return
      }
      callback()
    }
    const finishRequest = () => {
      if (settled || !isCurrent()) {
        return false
      }
      settled = true
      this._privacyManageWriteActive = false
      this.clearPrivacyManageWriteTimer()
      return true
    }
    const handleFailure = (message) => {
      if (!finishRequest()) {
        return
      }
      deliverResult(() => {
        this.setData({ updatingId: "" })
        wx.showToast({
          title: formatToastTitle(message, input.failureFallback || "操作失败"),
          icon: "none"
        })
      })
    }
    this._privacyManageWriteTimer = setTimeout(() => {
      handleFailure(input.timeoutTitle || "操作超时，请重试")
    }, PRIVACY_MANAGE_WRITE_TIMEOUT_MS)
    const requestOptions = {
      name: input.name,
      data: input.data,
      success: (res) => {
        if (!finishRequest()) {
          return
        }
        const result = res && res.result ? res.result : null
        deliverResult(() => {
          if (typeof input.onResult === "function") {
            input.onResult(result, isCurrent)
          }
        })
      },
      fail: (error) => {
        handleFailure(error && (error.errMsg || error.message))
      },
      complete: () => {}
    }
    try {
      wx.cloud.callFunction(requestOptions)
    } catch (error) {
      handleFailure(error && (error.errMsg || error.message))
    }
  },
  fetchList(options) {
    const input = options && typeof options === "object" ? options : {}
    let append = Boolean(input.append)
    const requestId = Number(this._privacyManageListRequestId || 0) + 1
    this._privacyManageListRequestId = requestId
    this.finishPrivacyManageListEffects()
    this._privacyManageListDone =
      typeof input.done === "function" ? input.done : null
    if (this.data.updatingId) {
      this.finishPrivacyManageListEffects()
      return
    }
    const baseFilters = append && this._privacyManageListFilters ? this._privacyManageListFilters : {
      type: this.data.currentType,
      status: this.data.currentStatus,
      keyword: this.data.keyword
    }
    const query = {}
    Object.keys(baseFilters).forEach((key) => {
      query[key] = input[key] !== undefined ? input[key] : baseFilters[key]
    })
    query.type = query.type === "all" ? "" : query.type
    query.status = query.status === "all" ? "" : query.status
    query.keyword = String(query.keyword || "").trim()
    if (append && this._privacyManageListFilters &&
      Object.keys(query).some((key) => query[key] !== this._privacyManageListFilters[key])) {
      append = false
    }
    const preserveFacts = this._privacyManageConfirmedFilters &&
      Object.keys(query).every((key) => query[key] === this._privacyManageConfirmedFilters[key])
    if (preserveFacts) append = false
    else this._privacyManageConfirmedFilters = null
    const nextPage = append ? this.data.page + 1 : 0
    if (!append && !preserveFacts) this._privacyManageListFilters = null
    this._privacyManageReadFilters = query
    const filters = { ...query, page: nextPage, pageSize: this.data.pageSize }
    const applyFailureState = (forceClear) => {
      const keepList = !forceClear && (append || preserveFacts)
      if (forceClear) {
        this._privacyManageConfirmedFilters = null
        this._privacyManageListFilters = null
      }
      this.setData({
        initialLoading: false,
        loading: false,
        hasLoaded: true,
        page: keepList ? this.data.page : 0,
        list: keepList ? this.data.list : [],
        total: keepList ? this.data.total : 0,
        hasMore: keepList ? this.data.hasMore : false,
        truncated: keepList ? this.data.truncated : false
      })
    }
    if (!wx.cloud || typeof wx.cloud.callFunction !== "function") {
      applyFailureState()
      this.finishPrivacyManageListEffects()
      return
    }
    this.setData({ loading: true })
    let settled = false
    const finishRequest = () => {
      if (settled || this._privacyManageListRequestId !== requestId) {
        return false
      }
      settled = true
      this.finishPrivacyManageListEffects()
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
      applyFailureState()
    }
    this._privacyManageListTimer = setTimeout(() => {
      handleFailure("加载超时，请重试")
    }, PRIVACY_MANAGE_LIST_TIMEOUT_MS)
    const requestOptions = {
      name: "privacyRequestList",
      data: filters,
      success: (res) => {
        if (!finishRequest()) {
          return
        }
        const result = res && res.result ? res.result : null
        if (!result || !result.ok || !Array.isArray(result.list)) {
          wx.showToast({
            title: formatToastTitle(result && result.message, "加载失败"),
            icon: "none"
          })
          applyFailureState(result && result.code === "FORBIDDEN")
          return
        }
        const list = result.list.map(normalizeRequestItem)
        if (!append) this._privacyManageConfirmedFilters = null
        this._privacyManageListFilters = query
        this.setData({
          initialLoading: false,
          loading: false,
          hasLoaded: true,
          page: Number.isInteger(result.page) ? result.page : nextPage,
          hasMore: Boolean(result.hasMore),
          total: Number(result.total) || 0,
          truncated: Boolean(result.truncated),
          list: append ? this.data.list.concat(list) : list
        })
      },
      fail: (error) => {
        handleFailure(error && (error.errMsg || error.message))
      },
      complete: () => {}
    }
    try {
      wx.cloud.callFunction(requestOptions)
    } catch (error) {
      handleFailure(error && (error.errMsg || error.message))
    }
  },
  finishPrivacyManageListEffects() {
    if (this._privacyManageListTimer) {
      clearTimeout(this._privacyManageListTimer)
      this._privacyManageListTimer = null
    }
    if (typeof this._privacyManageListDone === "function") {
      const done = this._privacyManageListDone
      this._privacyManageListDone = null
      done()
    }
  },
  clearPrivacyManageWriteTimer() {
    if (this._privacyManageWriteTimer) {
      clearTimeout(this._privacyManageWriteTimer)
      this._privacyManageWriteTimer = null
    }
  }
}))
