const { themedPage } = require("../../shared/appearance")
const { formatToastTitle } = require("../../shared/uiFeedback")
const { markUnsaved, clearUnsaved, disposeUnsavedChanges, syncUnsavedChanges } = require("../../shared/unsavedChanges")
const {
  activatePageNativeActions,
  beginPageNativeAction,
  cancelPageNativeActions,
  isPageNativeActionActive
} = require("../../shared/pageNativeAction")
const { formatDisplayTime } = require("../../shared/formatTime")
const PRIVACY_REQUEST_LIST_TIMEOUT_MS = 15 * 1000
const PRIVACY_REQUEST_MUTATION_TIMEOUT_MS = 12 * 1000

const {
  TYPE_OPTIONS,
  TYPE_LABELS,
  STATUS_META,
  ACTIVE_STATUSES,
  getPrivacyTypeLabel,
  canCancelPrivacyRequest,
  isPrivacyRequestActive
} = require("../../shared/privacy")

function buildDescriptionState(value) {
  const text = String(value || "")
  const length = text.length
  const trimmedLength = text.trim().length
  const formReady = trimmedLength >= 2 && length <= 500

  return {
    description: text,
    descriptionLength: length,
    formReady,
    descriptionHint: formReady
      ? "说明已填写，可以提交申请"
      : trimmedLength
        ? `还需补充 ${Math.max(2 - trimmedLength, 0)} 个字`
        : "请简要说明希望处理的具体信息"
  }
}

function normalizeRequestItem(item) {
  const source = item && typeof item === "object" ? item : {}
  const status = Object.prototype.hasOwnProperty.call(STATUS_META, source.status)
    ? source.status
    : "pending"
  const statusMeta = STATUS_META[status]
  return {
    ...source,
    status,
    typeLabel: getPrivacyTypeLabel(source.type, "隐私申请"),
    statusLabel: statusMeta.label,
    statusClass: statusMeta.className,
    stageHint: statusMeta.stageHint,
    createdAtText: formatDisplayTime(source.createdAt),
    canCancel: canCancelPrivacyRequest(status),
    active: isPrivacyRequestActive(status)
  }
}

function buildRequestView(list, filter) {
  const normalizedList = (Array.isArray(list) ? list : []).map(normalizeRequestItem)
  const activeCount = normalizedList.filter((item) => item.active).length
  const completedCount = normalizedList.length - activeCount
  const visibleList =
    filter === "active"
      ? normalizedList.filter((item) => item.active)
      : filter === "completed"
        ? normalizedList.filter((item) => !item.active)
        : normalizedList

  return {
    list: normalizedList,
    visibleList,
    requestSummary: {
      total: normalizedList.length,
      active: activeCount,
      completed: completedCount
    }
  }
}

Page(themedPage({
  data: {
    typeOptions: TYPE_OPTIONS.map((item) => ({ ...item, active: item.value === "access" })),
    currentType: "access",
    description: "",
    descriptionLength: 0,
    descriptionHint: "请简要说明希望处理的具体信息",
    formReady: false,
    submitting: false,
    cancellingId: "",
    initialLoading: true,
    loading: false,
    loadError: "",
    list: [],
    visibleList: [],
    currentFilter: "all",
    requestSummary: {
      total: 0,
      active: 0,
      completed: 0
    },
    page: 0,
    pageSize: 20,
    hasMore: false
  },

  onLoad() {
    activatePageNativeActions(this)
    try {
      if (typeof wx !== "undefined" && typeof wx.getStorageSync === "function") {
        const snapshot = wx.getStorageSync("privacy_requests_snapshot")
        if (Array.isArray(snapshot) && snapshot.length > 0) {
          this.applyRequestList(snapshot, {
            filter: this.data.currentFilter,
            page: 0,
            hasMore: true
          })
          this.setData({ initialLoading: false, loading: false })
        }
      }
    } catch (e) {}
    this.fetchList()
  },

  onShow() {
    syncUnsavedChanges(this)
    if (typeof this._privacyMutationDeferredResult === "function") {
      const deliver = this._privacyMutationDeferredResult
      this._privacyMutationDeferredResult = null
      deliver()
    }
  },

  onHide() {
    this._privacyCancelConfirmation = null
  },

  onReachBottom() {
    this.handleLoadMore()
  },

  onPullDownRefresh() {
    if (this.data.submitting || this.data.cancellingId) {
      if (typeof wx.stopPullDownRefresh === "function") {
        wx.stopPullDownRefresh()
      }
      return
    }
    this.fetchList({
      done: () => wx.stopPullDownRefresh()
    })
  },

  onUnload() {
    this._privacyCancelConfirmation = null
    disposeUnsavedChanges(this)
    cancelPageNativeActions(this)
    this._listRequestId = Number(this._listRequestId || 0) + 1
    this._submitRequestSerial = Number(this._submitRequestSerial || 0) + 1
    this._cancelRequestSerial = Number(this._cancelRequestSerial || 0) + 1
    this._privacyMutationDeferredResult = null
    this.finishListRequestEffects()
    this.clearSubmitRequestTimer()
    this.clearCancelRequestTimer()
  },

  handleTypeTap(event) {
    if (this.data.submitting) {
      return
    }
    const value = String(event.currentTarget.dataset.value || "")
    if (!TYPE_LABELS[value]) {
      return
    }
    this.setData({
      currentType: value,
      typeOptions: this.data.typeOptions.map((item) => ({
        ...item,
        active: item.value === value
      }))
    })
  },

  handleDescriptionInput(event) {
    if (this.data.submitting) {
      return
    }
    const value = (event.detail && event.detail.value) || ""
    if (value.trim().length > 0) {
      markUnsaved(this)
    } else {
      clearUnsaved(this)
    }
    this.setData(buildDescriptionState(value))
  },

  handleRecordFilterTap(event) {
    const filter = String(event.currentTarget.dataset.filter || "")
    if (!["all", "active", "completed"].includes(filter) || filter === this.data.currentFilter) {
      return
    }
    this.applyRequestList(this.data.list, {
      filter
    })
  },

  handleShowAllRecords() {
    if (this.data.currentFilter !== "all") {
      this.applyRequestList(this.data.list, {
        filter: "all"
      })
    }
  },

  handleSubmit() {
    if (this.data.submitting || this.data.cancellingId) {
      return
    }
    const action = beginPageNativeAction(this, { requireCurrent: true })
    if (!isPageNativeActionActive(this, action)) return
    const description = String(this.data.description || "").trim()
    if (description.length < 2) {
      wx.showToast({
        title: "请填写申请说明",
        icon: "none"
      })
      return
    }
    if (description.length > 500) {
      wx.showToast({
        title: "说明最多 500 字",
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

    const requestType = String(this.data.currentType || "access")
    const snapshot = JSON.stringify({ type: requestType, description })
    if (!this._submissionSnapshot || this._submissionSnapshot.content !== snapshot) {
      this._submissionSnapshot = { content: snapshot, requestId: `privacy_${Date.now()}_${Math.random().toString(36).slice(2, 10)}` }
    }
    const submitSerial = Number(this._submitRequestSerial || 0) + 1
    this._submitRequestSerial = submitSerial
    this.clearSubmitRequestTimer()
    this.setData({ submitting: true })
    const isCurrent = () => submitSerial === this._submitRequestSerial
    const deliver = (callback) => this.deliverPrivacyMutation(action, isCurrent, callback)

    let settled = false
    const finishRequest = () => {
      if (settled || submitSerial !== this._submitRequestSerial) {
        return false
      }
      settled = true
      this.clearSubmitRequestTimer()
      return true
    }
    const handleFailure = (message) => {
      if (!finishRequest()) {
        return
      }
      deliver(() => {
        this.setData({ submitting: false })
        wx.showToast({
          title: formatToastTitle(message, "提交失败"),
          icon: "none"
        })
      })
    }

    this._submitRequestTimer = setTimeout(() => {
      handleFailure("提交超时，请重试")
    }, PRIVACY_REQUEST_MUTATION_TIMEOUT_MS)

    const requestOptions = {
      name: "privacyRequestCreate",
      data: {
        type: requestType,
        description,
        requestId: this._submissionSnapshot.requestId
      },
      success: (res) => {
        if (!finishRequest()) {
          return
        }
        const result = res && res.result ? res.result : null
        deliver(() => {
          if (!result || !result.ok) {
            this.setData({ submitting: false })
            wx.showToast({
              title: formatToastTitle(result && result.message, "提交失败"),
              icon: "none"
            })
            return
          }
          this.applyConfirmedRequest({
            id: result.id,
            type: requestType,
            description,
            status: result.status
          }, true)
          clearUnsaved(this)
          this._submissionSnapshot = null
          this.setData({
            ...buildDescriptionState(""),
            submitting: false
          })
          wx.showToast({
            title: "申请已提交",
            icon: "success"
          })
          this.fetchList()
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

  clearSubmitRequestTimer() {
    if (!this._submitRequestTimer) {
      return
    }
    clearTimeout(this._submitRequestTimer)
    this._submitRequestTimer = null
  },

  deliverPrivacyMutation(action, isCurrent, callback) {
    if (!isCurrent() || this._nativeActionsUnloaded === true) return
    if (!isPageNativeActionActive(this, action)) {
      this._privacyMutationDeferredResult = () => this.deliverPrivacyMutation(action, isCurrent, callback)
      return
    }
    callback()
  },

  handleRetry() {
    if (this.data.loading || this.data.submitting || this.data.cancellingId) {
      return
    }
    this.fetchList()
  },

  handleLoadMore() {
    if (this.data.loading || this.data.submitting || this.data.cancellingId || !this.data.hasMore) {
      return
    }
    this.fetchList({ append: true })
  },

  handleCancelRequest(event) {
    const id = String(event.currentTarget.dataset.id || "")
    if (!id || this.data.loading || this.data.submitting || this.data.cancellingId) {
      return
    }
    if (this._privacyCancelConfirmation && isPageNativeActionActive(this, this._privacyCancelConfirmation)) return

    const action = beginPageNativeAction(this, {
      exclusiveKey: "privacy-request-cancel-confirmation",
      requireCurrent: true
    })
    if (!isPageNativeActionActive(this, action)) return
    this._privacyCancelConfirmation = action
    const finish = () => {
      if (this._privacyCancelConfirmation !== action) return false
      this._privacyCancelConfirmation = null
      return true
    }
    const handleFailure = (error) => {
      if (!finish() || !isPageNativeActionActive(this, action)) return
      if (/cancel/i.test(String(error && (error.errMsg || error.message) || ""))) return
      wx.showToast({ title: "撤回窗口打开失败", icon: "none" })
    }
    try {
      wx.showModal({
        title: "撤回隐私申请",
        content: "仅待处理申请可以撤回。撤回后如仍有需要，可稍后重新提交。",
        confirmText: "确认撤回",
        confirmColor: "#d46868",
        success: (res) => {
          if (!finish() || !isPageNativeActionActive(this, action)) return
          if (res && res.confirm) this.cancelRequest(id)
        },
        fail: handleFailure
      })
    } catch (error) {
      handleFailure(error)
    }
  },

  cancelRequest(id) {
    const requestId = String(id || "").trim()
    if (
      !requestId ||
      this.data.loading ||
      this.data.submitting ||
      this.data.cancellingId
    ) {
      return
    }
    const action = beginPageNativeAction(this, { requireCurrent: true })
    if (!isPageNativeActionActive(this, action)) return
    if (!wx.cloud || typeof wx.cloud.callFunction !== "function") {
      wx.showToast({
        title: "云能力未初始化",
        icon: "none"
      })
      return
    }

    const cancelSerial = Number(this._cancelRequestSerial || 0) + 1
    this._cancelRequestSerial = cancelSerial
    this._listRequestId = Number(this._listRequestId || 0) + 1
    this.finishListRequestEffects()
    this.clearCancelRequestTimer()
    this.setData({ cancellingId: requestId, loading: false })
    const isCurrent = () => cancelSerial === this._cancelRequestSerial
    const deliver = (callback) => this.deliverPrivacyMutation(action, isCurrent, callback)

    let settled = false
    const finishRequest = () => {
      if (settled || cancelSerial !== this._cancelRequestSerial) {
        return false
      }
      settled = true
      this.clearCancelRequestTimer()
      return true
    }
    const handleFailure = (message) => {
      if (!finishRequest()) {
        return
      }
      deliver(() => {
        this.setData({ cancellingId: "" })
        wx.showToast({
          title: formatToastTitle(message, "撤回失败"),
          icon: "none"
        })
      })
    }

    this._cancelRequestTimer = setTimeout(() => {
      handleFailure("撤回超时，请重试")
    }, PRIVACY_REQUEST_MUTATION_TIMEOUT_MS)

    const requestOptions = {
      name: "privacyRequestCancel",
      data: { id: requestId },
      success: (res) => {
        if (!finishRequest()) {
          return
        }
        const result = res && res.result ? res.result : null
        deliver(() => {
          if (!result || !result.ok) {
            this.setData({ cancellingId: "" })
            wx.showToast({
              title: formatToastTitle(result && result.message, "撤回失败"),
              icon: "none"
            })
            if (result && ["STATUS_CONFLICT", "STATUS_NOT_ALLOWED"].includes(result.code)) {
              this.fetchList()
            }
            return
          }
          this.applyConfirmedRequest({ id: requestId, status: "cancelled" })
          wx.showToast({
            title: "申请已撤回",
            icon: "none"
          })
          this.setData({ cancellingId: "" })
          this.fetchList()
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

  clearCancelRequestTimer() {
    if (!this._cancelRequestTimer) {
      return
    }
    clearTimeout(this._cancelRequestTimer)
    this._cancelRequestTimer = null
  },

  applyConfirmedRequest(item, allowInsert) {
    const id = typeof item.id === "string" ? item.id.trim() : ""
    if (!id || !Object.prototype.hasOwnProperty.call(STATUS_META, item.status)) return
    const list = this.data.list
    const exists = list.some((record) => record.id === id)
    if (!exists && !allowInsert) return
    const nextList = exists
      ? list.map((record) => record.id === id ? { ...record, ...item, id } : record)
      : [{ ...item, id }, ...list]
    this._preservePrivacyMutationResult = true
    this.applyRequestList(nextList)
    if (typeof wx.setStorageSync === "function") {
      try {
        wx.setStorageSync("privacy_requests_snapshot", this.data.list.slice(0, this.data.pageSize || 20))
      } catch (e) {}
    }
  },

  applyRequestList(list, options) {
    const input = options && typeof options === "object" ? options : {}
    const filter =
      ["all", "active", "completed"].includes(input.filter)
        ? input.filter
        : this.data.currentFilter
    const view = buildRequestView(list, filter)
    const patch = {
      ...view,
      currentFilter: filter
    }

    if (Number.isInteger(input.page)) {
      patch.page = input.page
    }
    if (typeof input.hasMore === "boolean") {
      patch.hasMore = input.hasMore
    }
    this.setData(patch)
  },

  fetchList(options) {
    const input = options && typeof options === "object" ? options : {}
    const preserveFacts = Boolean(this._preservePrivacyMutationResult)
    const append = Boolean(input.append) && !preserveFacts
    const nextPage = append ? this.data.page + 1 : 0
    const requestId = Number(this._listRequestId || 0) + 1
    this._listRequestId = requestId
    this.finishListRequestEffects()

    if (!wx.cloud || typeof wx.cloud.callFunction !== "function") {
      this.setData({
        initialLoading: false,
        loading: false,
        loadError: "云能力未初始化"
      })
      if (typeof input.done === "function") {
        input.done()
      }
      return
    }

    this._listRequestDone = typeof input.done === "function" ? input.done : null
    this.setData({
      loading: true,
      loadError: append ? this.data.loadError : ""
    })

    let settled = false
    const finishRequest = () => {
      if (settled || requestId !== this._listRequestId) {
        return false
      }
      settled = true
      this.finishListRequestEffects()
      return true
    }
    const handleFailure = (message) => {
      if (!finishRequest()) {
        return
      }
      this.setData({
        initialLoading: false,
        loading: false,
        loadError: String(message || "申请记录加载失败")
      })
      if (!append && !preserveFacts) {
        this.applyRequestList([], {
          filter: this.data.currentFilter,
          page: 0,
          hasMore: false
        })
      }
    }

    this._listRequestTimer = setTimeout(() => {
      handleFailure("申请记录加载超时，请检查网络后重试")
    }, PRIVACY_REQUEST_LIST_TIMEOUT_MS)

    const requestOptions = {
      name: "privacyRequestMyList",
      data: {
        page: nextPage,
        pageSize: this.data.pageSize
      },
      success: (res) => {
        if (!finishRequest()) {
          return
        }
        const result = res && res.result ? res.result : null
        if (!result || !result.ok || !Array.isArray(result.list)) {
          this.setData({
            initialLoading: false,
            loading: false,
            loadError: (result && result.message) || "申请记录加载失败"
          })
          if (!append && !preserveFacts) {
            this.applyRequestList([], {
              filter: this.data.currentFilter,
              page: 0,
              hasMore: false
            })
          }
          return
        }

        const list = result.list
        const nextList = append ? this.data.list.concat(list) : list
        if (!append) this._preservePrivacyMutationResult = false
        if (!append && typeof wx !== "undefined" && typeof wx.setStorageSync === "function") {
          try { wx.setStorageSync("privacy_requests_snapshot", nextList) } catch (e) {}
        }
        this.applyRequestList(nextList, {
          filter: this.data.currentFilter,
          page: Number.isInteger(result.page) ? result.page : nextPage,
          hasMore: Boolean(result.hasMore)
        })
        this.setData({
          initialLoading: false,
          loading: false,
          loadError: ""
        })
      },
      fail: (error) => {
        handleFailure((error && (error.errMsg || error.message)) || "申请记录加载失败")
      }
    }

    try {
      wx.cloud.callFunction(requestOptions)
    } catch (error) {
      handleFailure((error && (error.errMsg || error.message)) || "申请记录加载失败")
    }
  },

  finishListRequestEffects() {
    if (this._listRequestTimer) {
      clearTimeout(this._listRequestTimer)
      this._listRequestTimer = null
    }
    const done = this._listRequestDone
    this._listRequestDone = null
    if (typeof done === "function") {
      done()
    }
  }
}))
