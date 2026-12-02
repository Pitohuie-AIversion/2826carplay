const { themedPage } = require("../../shared/appearance")
const { cancelPagePermissionCheck, requirePagePermission } = require("../../shared/pageAuth")
const { formatToastTitle } = require("../../shared/uiFeedback")
const {
  activatePageNativeActions,
  beginPageNativeAction,
  cancelPageNativeActions,
  isPageNativeActionActive
} = require("../../shared/pageNativeAction")
const {
  buildBookingWorkbench,
  normalizeUsablePhone
} = require("../../shared/bookingWorkbench")
const { createPerformanceHelpers } = require('../../shared/performance')
const { hasMatchingTag, PRESET_CUSTOMER_TAGS, autoTagBooking, normalizeTags } = require("../../shared/bookingTags")
const {
  STATUS_TEXT_MAP,
  WORKBENCH_PRIORITY_OPTIONS
} = require("../../shared/bookingStatus")

const WORKBENCH_LOAD_TIMEOUT_MS = 15 * 1000
const WORKBENCH_WRITE_TIMEOUT_MS = 20 * 1000
const STATUS_LABELS = STATUS_TEXT_MAP
const FILTER_OPTIONS = [
  { key: "todo", label: "全部待办" },
  { key: "pending", label: "待启动" },
  { key: "coordinating", label: "协调中" },
  { key: "priority", label: "优先" },
  { key: "overdue", label: "超时" },
  { key: "pickupAttention", label: "用车提醒" },
  { key: "contactIssue", label: "号码异常" },
  { key: "standby", label: "候补" }
]
const SORT_OPTIONS = [
  { key: "smart", label: "智能排序", hint: "优先处理超时、临近用车、号码异常与高优先级预约" },
  { key: "waiting", label: "等待最久", hint: "按提交时间从早到晚排列" },
  { key: "pickup", label: "用车日期", hint: "按预计用车日期从近到远排列" }
]
const PRIORITY_OPTIONS = WORKBENCH_PRIORITY_OPTIONS
function formatSyncTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return ""
  }
  const month = `${date.getMonth() + 1}`.padStart(2, "0")
  const day = `${date.getDate()}`.padStart(2, "0")
  const hour = `${date.getHours()}`.padStart(2, "0")
  const minute = `${date.getMinutes()}`.padStart(2, "0")
  const second = `${date.getSeconds()}`.padStart(2, "0")
  return `${month}-${day} ${hour}:${minute}:${second}`
}
function formatQueueItem(item) {
  const priority =
    PRIORITY_OPTIONS.find((option) => option.key === item.schedulePriority) ||
    PRIORITY_OPTIONS[1]
  const normalizedPhone = normalizeUsablePhone(item.phone)
  return {
    ...item,
    vehicleName: item.vehicleName || "车辆预约",
    userName: item.userName || "未填写姓名",
    phone: item.phone || "",
    phoneDisplay: normalizedPhone || "手机号待补充",
    phoneAvailable: Boolean(normalizedPhone),
    tags: Array.isArray(item.tags) ? normalizeTags(item.tags) : autoTagBooking(item),
    city: item.city || "未填写城市",
    startDate: item.startDate || "—",
    endDate: item.endDate || "—",
    adminRemark: String(item.adminRemark || "").trim(),
    priorityLabel: priority.label,
    statusLabel: STATUS_LABELS[item.status] || "待处理",
    statusClass: `status-${item.status || "pending"}`
  }
}
function filterQueueByKeyword(queue, keyword, selectedTag) {
  let list = queue
  if (selectedTag) {
    list = list.filter((item) => hasMatchingTag(item, selectedTag))
  }
  const tokens = String(keyword || "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  if (!tokens.length) {
    return list
  }
  return list.filter((item) => {
    const searchableFields = [
      item.id,
      item.vehicleName,
      item.userName,
      item.phone,
      item.city,
      item.adminRemark,
      Array.isArray(item.tags) ? item.tags.join(" ") : ""
    ].map((value) => String(value || "").toLowerCase())
    return tokens.every((token) =>
      searchableFields.some((field) => field.includes(token))
    )
  })
}
function getPickupTimestamp(value) {
  const date = String(value || "").trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return Number.MAX_SAFE_INTEGER
  }
  const timestamp = new Date(`${date}T00:00:00.000Z`).getTime()
  return Number.isFinite(timestamp) ? timestamp : Number.MAX_SAFE_INTEGER
}
function sortQueue(queue, mode) {
  if (mode === "smart") {
    return queue
  }
  return queue
    .map((item, index) => ({
      item,
      index
    }))
    .sort((left, right) => {
      if (mode === "waiting") {
        const leftTime = left.item.createdTimestamp || Number.MAX_SAFE_INTEGER
        const rightTime = right.item.createdTimestamp || Number.MAX_SAFE_INTEGER
        return leftTime - rightTime || left.index - right.index
      }
      const pickupDifference =
        getPickupTimestamp(left.item.startDate) -
        getPickupTimestamp(right.item.startDate)
      if (pickupDifference) {
        return pickupDifference
      }
      const leftTime = left.item.createdTimestamp || Number.MAX_SAFE_INTEGER
      const rightTime = right.item.createdTimestamp || Number.MAX_SAFE_INTEGER
      return leftTime - rightTime || left.index - right.index
    })
    .map((entry) => entry.item)
}
const WORKBENCH_SORT_STORAGE_KEY = "workbench_sort_preference"
function getSavedSortPreference() {
  if (typeof wx === "undefined" || typeof wx.getStorageSync !== "function") {
    return ""
  }
  try {
    return wx.getStorageSync(WORKBENCH_SORT_STORAGE_KEY) || ""
  } catch (error) {
    return ""
  }
}
function saveSortPreference(sort) {
  if (typeof wx === "undefined" || typeof wx.setStorageSync !== "function") {
    return
  }
  try {
    wx.setStorageSync(WORKBENCH_SORT_STORAGE_KEY, sort)
  } catch (error) {}
}
Page(themedPage({
  data: {
    pageAuthorized: false,
    loading: true,
    refreshing: false,
    loadError: "",
    selectedMode: "todo",
    allBookings: [],
    queue: [],
    filterOptions: FILTER_OPTIONS,
    sortOptions: SORT_OPTIONS,
    summary: {
      todo: 0,
      pending: 0,
      priority: 0,
      overdue: 0,
      pickupAttention: 0,
      contactIssue: 0,
      standby: 0,
      coordinating: 0
    },
    truncated: false,
    updatingId: "",
    keyword: "",
    queueTotal: 0,
    selectedSort: "smart",
    sortHint: SORT_OPTIONS[0].hint,
    editingRemarkId: "",
    remarkDraft: "",
    savingRemark: false,
    selectedTag: "",
    tagScrollTarget: "workbench-tag-0",
    presetTags: PRESET_CUSTOMER_TAGS,
    statusUpdatingId: "",
    lastSyncedText: "",
    viewCustomized: false
  },
  applyState(patch) { this.setData(patch) },
  restoreSortPreference() {
    const saved = getSavedSortPreference()
    const option = SORT_OPTIONS.find((item) => item.key === saved)
    if (option && option.key !== this.data.selectedSort) {
      this.setData({
        selectedSort: option.key,
        sortHint: option.hint,
        viewCustomized: Boolean(
          this.data.selectedMode !== "todo" ||
          String(this.data.keyword || "").trim() ||
          option.key !== "smart"
        )
      })
    }
  },
  onLoad() {
    const perf = createPerformanceHelpers(this)
    this._perf = perf
    this.applyState = perf.applyState
    this.flushStateNow = perf.flushStateNow
    activatePageNativeActions(this)
    this.restoreSortPreference()
    requirePagePermission(this, {
      required: "canManageBookings",
      noPermissionMessage: "无权访问待协调工作台",
      onAuthorized: () => this.fetchBookings()
    })
  },
  onPullDownRefresh() {
    if (!this.data.pageAuthorized || this.isWorkbenchWriteBusy()) {
      wx.stopPullDownRefresh()
      return
    }
    this.fetchBookings(() => wx.stopPullDownRefresh())
  },
  onShow() {
    if (typeof this._workbenchWriteResume === "function") {
      const resume = this._workbenchWriteResume
      this._workbenchWriteResume = null
      resume()
      return
    }
    if (this._workbenchNativeReset) {
      this.applyState(this._workbenchNativeReset)
      this._workbenchNativeReset = null
    }
    if (
      this.data.pageAuthorized &&
      !this.data.loading &&
      !this.data.refreshing &&
      !this.isWorkbenchWriteBusy()
    ) {
      this.fetchBookings()
    }
  },
  isWorkbenchWriteBusy() {
    return Boolean(
      this._workbenchWriteActive ||
      this._workbenchWriteResume ||
      this._workbenchStatusFeedbackPending ||
      this.data.updatingId ||
      this.data.savingRemark ||
      this.data.statusUpdatingId
    )
  },
  isWorkbenchInteractionBusy() {
    return Boolean(
      this.data.loading ||
      this.data.refreshing ||
      this.isWorkbenchWriteBusy()
    )
  },
  onUnload() {
    if (this._perf && this._perf.dispose) try { this._perf.dispose() } catch(e) {}
    cancelPagePermissionCheck(this)
    cancelPageNativeActions(this)
    this._workbenchLoadRequestId =
      Number(this._workbenchLoadRequestId || 0) + 1
    this._workbenchWriteRequestId =
      Number(this._workbenchWriteRequestId || 0) + 1
    this.finishWorkbenchLoadRequestEffects()
    this.clearWorkbenchWriteTimer()
    this._workbenchWriteResume = null
    this._workbenchWriteActive = false
    this._workbenchStatusFeedbackPending = false
  },
  applyWorkbench(mode, input = {}) {
    const keyword = typeof input.keyword === "string" ? input.keyword : this.data.keyword
    const selectedTag = typeof input.selectedTag === "string" ? input.selectedTag : this.data.selectedTag
    const selectedSort = input.selectedSort || this.data.selectedSort
    const view = buildBookingWorkbench(
      this.data.allBookings,
      mode || this.data.selectedMode,
      Date.now()
    )
    const filterOptions = FILTER_OPTIONS.map((item) => ({
      ...item,
      count: Number(view.summary[item.key]) || 0
    }))
    const formattedQueue = sortQueue(
      view.queue.map(formatQueueItem),
      selectedSort
    )
    this.setData({
      selectedMode: view.mode,
      tagScrollTarget: `workbench-tag-${Math.max(0, PRESET_CUSTOMER_TAGS.indexOf(selectedTag))}`,
      queue: filterQueueByKeyword(formattedQueue, keyword, selectedTag),
      queueTotal: formattedQueue.length,
      summary: view.summary,
      filterOptions,
      viewCustomized: Boolean(
        view.mode !== "todo" ||
        String(keyword || "").trim() ||
        Boolean(selectedTag) ||
        selectedSort !== "smart"
      )
    })
  },
  handleKeywordInput(event) {
    const keyword = String(event.detail.value || "").slice(0, 40)
    this.setData({
      keyword
    })
    this.applyWorkbench(undefined, { keyword })
  },
  handleSearchConfirm(event) {
    const value = event && event.detail && typeof event.detail.value === "string"
      ? event.detail.value
      : this.data.keyword
    const keyword = String(value || "").slice(0, 40)
    this.setData({ keyword })
    this.applyWorkbench(undefined, { keyword })
  },
  handleKeywordConfirm(event) {
    this.handleSearchConfirm(event)
  },
  handleClearKeyword() {
    if (!this.data.keyword) {
      return
    }
    this.setData({
      keyword: ""
    })
    this.applyWorkbench(undefined, { keyword: "" })
  },
  handleManualRefresh() {
    if (
      !this.data.pageAuthorized ||
      this.data.loading ||
      this.data.refreshing ||
      this.data.updatingId ||
      this.data.savingRemark ||
      this.data.statusUpdatingId
    ) {
      return
    }
    this.fetchBookings()
  },
  handleResetView() {
    if (!this.data.viewCustomized && !this.data.selectedTag) {
      return
    }
    this.setData({
      keyword: "",
      selectedTag: "",
      selectedSort: "smart",
      sortHint: SORT_OPTIONS[0].hint
    })
    saveSortPreference("smart")
    this.applyWorkbench("todo", { keyword: "", selectedTag: "", selectedSort: "smart" })
  },
  handleTagFilter(event) {
    const tag = String((event && event.currentTarget && event.currentTarget.dataset && event.currentTarget.dataset.tag) || "").trim()
    const nextTag = this.data.selectedTag === tag ? "" : tag
    this.setData({ selectedTag: nextTag })
    this.applyWorkbench(undefined, { selectedTag: nextTag })
  },
  handleSortTap(event) {
    const selectedSort = String(event.currentTarget.dataset.sort || "")
    const option = SORT_OPTIONS.find((item) => item.key === selectedSort)
    if (!option || selectedSort === this.data.selectedSort) {
      return
    }
    this.setData({
      selectedSort,
      sortHint: option.hint
    })
    saveSortPreference(selectedSort)
    this.applyWorkbench(undefined, { selectedSort })
  },
  handleFilterTap(event) {
    const mode = String(event.currentTarget.dataset.mode || "")
    if (!mode || mode === this.data.selectedMode) {
      return
    }
    this.applyWorkbench(mode)
  },
  handleSummaryTap(event) {
    const mode = String(event.currentTarget.dataset.mode || "")
    if (!mode) {
      return
    }
    this.applyWorkbench(mode)
  },
  handleViewDetail(event) {
    const id = String(event.currentTarget.dataset.id || "").trim()
    if (this.isWorkbenchInteractionBusy() || !id) {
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
          title: "预约详情打开失败",
          icon: "none"
        })
      }
    })
  },
  handleCallPhone(event) {
    if (this.isWorkbenchInteractionBusy()) {
      return
    }
    const phone = normalizeUsablePhone(event.currentTarget.dataset.phone)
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
        if (!message || !String(message).includes("cancel")) {
          wx.showToast({
            title: "拨号失败，可复制号码",
            icon: "none"
          })
        }
      }
    })
  },
  handleCopyPhone(event) {
    if (this.isWorkbenchInteractionBusy()) {
      return
    }
    const phone = normalizeUsablePhone(event.currentTarget.dataset.phone)
    if (!phone) {
      wx.showToast({
        title: "手机号不可用",
        icon: "none"
      })
      return
    }
    if (typeof wx.setClipboardData !== "function") {
      wx.showToast({
        title: "当前版本不支持复制",
        icon: "none"
      })
      return
    }
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.setClipboardData({
      data: phone,
      success: () => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        wx.showToast({
          title: "手机号已复制",
          icon: "none"
        })
      },
      fail: () => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        wx.showToast({
          title: "手机号复制失败",
          icon: "none"
        })
      }
    })
  },
  handlePriorityTap(event) {
    const dataset = event.currentTarget.dataset || {}
    const id = String(dataset.id || "").trim()
    const currentPriority = String(dataset.schedulePriority || "normal")
    const coordinationStatus = String(dataset.coordinationStatus || "pending")
    if (
      !id ||
      this.isWorkbenchInteractionBusy()
    ) {
      return
    }
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.showActionSheet({
      alertText: "调整预约优先级",
      itemList: PRIORITY_OPTIONS.map((item) => item.label),
      itemColor: "#528fff",
      success: (res) => {
        if (!isPageNativeActionActive(this, action) || !res) {
          return
        }
        const option = PRIORITY_OPTIONS[Number(res.tapIndex)]
        if (!option) {
          return
        }
        if (option.key === currentPriority) {
          wx.showToast({
            title: `当前已是${option.label}`,
            icon: "none"
          })
          return
        }
        this.updateCoordination(
          {
            id,
            schedulePriority: option.key,
            expectedValues: { schedulePriority: currentPriority }
          },
          "优先级已更新"
        )
      }
    })
  },
  handleOpenRemark(event) {
    const dataset = event.currentTarget.dataset || {}
    const id = String(dataset.id || "").trim()
    if (
      !id ||
      this.isWorkbenchInteractionBusy()
    ) {
      return
    }
    this.applyState({
      editingRemarkId: id,
      remarkDraft: String(dataset.remark || "").slice(0, 200)
    })
  },
  handleRemarkInput(event) {
    this.setData({
      remarkDraft: String(event.detail.value || "").slice(0, 200)
    })
  },
  handleCancelRemark() {
    if (this.data.savingRemark) {
      return
    }
    this.applyState({
      editingRemarkId: "",
      remarkDraft: ""
    })
  },
  handleSaveRemark() {
    const id = String(this.data.editingRemarkId || "").trim()
    const adminRemark = String(this.data.remarkDraft || "").trim()
    if (
      !id ||
      this.isWorkbenchInteractionBusy()
    ) {
      return
    }
    const current = this.data.allBookings.find(
      (item) => String(item.id || item._id || "").trim() === id
    )
    if (String((current && current.adminRemark) || "").trim() === adminRemark) {
      this.applyState({
        editingRemarkId: "",
        remarkDraft: ""
      })
      wx.showToast({
        title: "备注未发生变化",
        icon: "none"
      })
      return
    }
    this.applyState({
      savingRemark: true
    })
    this.runWorkbenchWrite({
      name: "bookingUpdateAdminRemark",
      data: {
        id,
        adminRemark,
        expectedAdminRemark: String(current && current.adminRemark || "").trim()
      },
      timeoutTitle: "备注保存超时，请重试",
      failureFallback: "内部备注保存失败",
      clearState: () => this.applyState({ savingRemark: false }),
      onResult: (result, isCurrent) => {
        if (!result || !result.ok) {
          this.applyState({
            savingRemark: false
          })
          wx.showToast({
            title: formatToastTitle(result && result.message, "备注保存失败"),
            icon: "none"
          })
          return
        }
        this.applyState({
          editingRemarkId: "",
          remarkDraft: "",
          savingRemark: false
        })
        wx.showToast({
          title: adminRemark ? "内部备注已保存" : "内部备注已清空",
          icon: "success"
        })
        if (isCurrent()) {
          this.fetchBookings()
        }
      }
    })
  },
  handleMarkContacted(event) {
    const dataset = event.currentTarget.dataset || {}
    const id = String(dataset.id || "").trim()
    const status = String(dataset.status || "")
    if (
      !id ||
      status !== "pending" ||
      this.isWorkbenchInteractionBusy()
    ) {
      return
    }
    this.applyState({
      statusUpdatingId: id
    })
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.showModal({
      title: "确认已联系客户？",
      content: "预约将更新为「已联系」；如客户已订阅，系统会发送状态提醒。",
      confirmText: "确认更新",
      confirmColor: "#528fff",
      success: (res) => {
        if (!isPageNativeActionActive(this, action)) {
          this._workbenchNativeReset = { statusUpdatingId: "" }
          return
        }
        if (res && res.confirm) {
          this.updateContactedStatus(id)
          return
        }
        this.applyState({
          statusUpdatingId: ""
        })
      },
      fail: () => {
        if (!isPageNativeActionActive(this, action)) {
          this._workbenchNativeReset = { statusUpdatingId: "" }
          return
        }
        this.applyState({
          statusUpdatingId: ""
        })
      }
    })
  },
  updateContactedStatus(id) {
    const bookingId = String(id || "").trim()
    if (
      !bookingId ||
      this.data.loading ||
      this.data.refreshing ||
      this._workbenchWriteActive ||
      this._workbenchStatusFeedbackPending ||
      this.data.updatingId ||
      this.data.savingRemark ||
      (this.data.statusUpdatingId && this.data.statusUpdatingId !== bookingId)
    ) {
      return
    }
    this.applyState({
      statusUpdatingId: bookingId
    })
    this.runWorkbenchWrite({
      name: "bookingUpdateStatus",
      data: {
        id: bookingId,
        status: "contacted"
      },
      timeoutTitle: "状态更新超时，请重试",
      failureFallback: "客户状态更新失败",
      clearState: () => this.applyState({ statusUpdatingId: "" }),
      onResult: (result, isCurrent, deliver) => {
        if (!result || !result.ok) {
          this.applyState({
            statusUpdatingId: ""
          })
          wx.showToast({
            title: formatToastTitle(result && result.message, "客户更新失败"),
            icon: "none"
          })
          return
        }
        if (result.notificationStatus === "failed") {
          this._workbenchStatusFeedbackPending = true
          let feedbackSettled = false
          const finishFeedback = () => {
            if (feedbackSettled) {
              return
            }
            feedbackSettled = true
            deliver(() => {
              this._workbenchStatusFeedbackPending = false
              this.applyState({ statusUpdatingId: "" })
              this.fetchBookings()
            })
          }
          if (typeof wx.showModal !== "function") {
            finishFeedback()
            return
          }
          try {
            wx.showModal({
              title: "状态已更新",
              content: "客户状态已更新，但提醒发送失败。可在错误日志中查看原因。",
              confirmText: "知道了",
              confirmColor: "#528fff",
              showCancel: false,
              complete: finishFeedback
            })
          } catch (error) {
            finishFeedback()
          }
          return
        }
        this.applyState({
          statusUpdatingId: ""
        })
        const title =
          result.notificationStatus === "sent"
            ? "已联系，提醒已发送"
            : result.notificationStatus === "not_subscribed"
              ? "已联系，用户未订阅"
              : "已标记为已联系"
        wx.showToast({
          title,
          icon: "none"
        })
        if (isCurrent()) {
          this.fetchBookings()
        }
      }
    })
  },
  handleQuickCoordination(event) {
    const dataset = event.currentTarget.dataset || {}
    const id = String(dataset.id || "").trim()
    const currentStatus = String(dataset.coordinationStatus || "pending")
    const schedulePriority = String(dataset.schedulePriority || "normal")
    const nextStatus =
      currentStatus === "pending"
        ? "coordinating"
        : currentStatus === "coordinating"
          ? "resolved"
          : ""
    if (
      !id ||
      !nextStatus ||
      this.isWorkbenchInteractionBusy()
    ) {
      return
    }
    const update = () => {
      this.updateCoordination({
        id,
        coordinationStatus: nextStatus,
        expectedValues: { coordinationStatus: currentStatus }
      })
    }
    if (nextStatus === "resolved") {
      this.applyState({
        updatingId: id
      })
      const action = beginPageNativeAction(this, { requireCurrent: true })
      wx.showModal({
        title: "确认完成协调？",
        content: "完成后，该预约将从待协调队列中移除。",
        confirmText: "确认完成",
        confirmColor: "#528fff",
        success: (res) => {
          if (!isPageNativeActionActive(this, action)) {
            this._workbenchNativeReset = { updatingId: "" }
            return
          }
          if (res && res.confirm) {
            update()
            return
          }
          this.applyState({
            updatingId: ""
          })
        },
        fail: () => {
          if (!isPageNativeActionActive(this, action)) {
            this._workbenchNativeReset = { updatingId: "" }
            return
          }
          this.applyState({
            updatingId: ""
          })
        }
      })
      return
    }
    update()
  },
  updateCoordination(payload, successTitle) {
    const coordinationPayload = {
      id: String((payload && payload.id) || "").trim(),
      ...(payload && payload.schedulePriority ? { schedulePriority: String(payload.schedulePriority) } : {}),
      ...(payload && payload.coordinationStatus ? { coordinationStatus: String(payload.coordinationStatus) } : {}),
      expectedValues: payload && payload.expectedValues || {}
    }
    if (!coordinationPayload.id) {
      return
    }
    if (
      this.data.loading ||
      this.data.refreshing ||
      this._workbenchWriteActive ||
      this._workbenchStatusFeedbackPending ||
      this.data.savingRemark ||
      this.data.statusUpdatingId ||
      (this.data.updatingId && this.data.updatingId !== coordinationPayload.id)
    ) {
      return
    }
    this.applyState({
      updatingId: coordinationPayload.id
    })
    this.runWorkbenchWrite({
      name: "bookingUpdateCoordination",
      data: coordinationPayload,
      timeoutTitle: "协调更新超时，请重试",
      failureFallback: "协调状态更新失败",
      clearState: () => this.applyState({ updatingId: "" }),
      onResult: (result, isCurrent) => {
        if (!result || !result.ok) {
          this.applyState({
            updatingId: ""
          })
          wx.showToast({
            title: formatToastTitle(result && result.message, "协调更新失败"),
            icon: "none"
          })
          return
        }
        this.applyState({
          updatingId: ""
        })
        wx.showToast({
          title: formatToastTitle(
            successTitle ||
              (coordinationPayload.coordinationStatus === "resolved"
                ? "已标记为已协调"
                : "已开始协调"),
            "协调状态已更新"
          ),
          icon: "success"
        })
        if (isCurrent()) {
          this.fetchBookings()
        }
      }
    })
  },
  clearWorkbenchWriteTimer() {
    if (this._workbenchWriteTimer) {
      clearTimeout(this._workbenchWriteTimer)
      this._workbenchWriteTimer = null
    }
  },
  runWorkbenchWrite(options) {
    const input = options || {}
    const clearState =
      typeof input.clearState === "function" ? input.clearState : () => {}
    if (
      this._workbenchWriteActive ||
      this._workbenchStatusFeedbackPending ||
      this.data.loading ||
      this.data.refreshing
    ) {
      clearState()
      return
    }
    if (!wx.cloud || typeof wx.cloud.callFunction !== "function") {
      clearState()
      wx.showToast({
        title: "云能力未初始化",
        icon: "none"
      })
      return
    }
    const requestId = Number(this._workbenchWriteRequestId || 0) + 1
    this._workbenchWriteRequestId = requestId
    const action = beginPageNativeAction(this, { requireCurrent: true })
    this._workbenchWriteActive = true
    this.clearWorkbenchWriteTimer()
    let settled = false
    const isCurrent = () => this._workbenchWriteRequestId === requestId
    const deliver = (callback) => {
      if (!isCurrent()) return
      if (!isPageNativeActionActive(this, action)) {
        // Keep the settled result until this page is visible; never replay the write.
        this._workbenchWriteResume = () => deliver(callback)
        return
      }
      callback()
    }
    const finish = () => {
      if (settled || !isCurrent()) {
        return false
      }
      settled = true
      this._workbenchWriteActive = false
      this.clearWorkbenchWriteTimer()
      return true
    }
    const handleFailure = (message) => {
      if (!finish()) {
        return
      }
      deliver(() => {
        clearState()
        wx.showToast({
          title: formatToastTitle(message, input.failureFallback || "操作失败"),
          icon: "none"
        })
      })
    }
    this._workbenchWriteTimer = setTimeout(() => {
      handleFailure(input.timeoutTitle || "操作超时，请重试")
    }, WORKBENCH_WRITE_TIMEOUT_MS)
    const requestOptions = {
      name: input.name,
      data: input.data,
      success: (res) => {
        if (!finish()) {
          return
        }
        const result = res && res.result ? res.result : null
        if (typeof input.onResult === "function") {
          deliver(() => input.onResult(result, isCurrent, deliver))
        }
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
  handleOpenBookingManage() {
    if (this.isWorkbenchInteractionBusy()) {
      return
    }
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.navigateTo({
      url: "/pages/booking-manage/booking-manage",
      fail: () => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        wx.showToast({
          title: "预约管理打开失败",
          icon: "none"
        })
      }
    })
  },
  handleRetry() {
    if (this.data.loading || this.data.refreshing || this.isWorkbenchWriteBusy()) {
      return
    }
    this.fetchBookings()
  },
  finishWorkbenchLoadRequestEffects() {
    if (this._workbenchLoadTimer) {
      clearTimeout(this._workbenchLoadTimer)
      this._workbenchLoadTimer = null
    }
    if (typeof this._workbenchLoadDone === "function") {
      const done = this._workbenchLoadDone
      this._workbenchLoadDone = null
      done()
    }
  },
  fetchBookings(done) {
    this.finishWorkbenchLoadRequestEffects()
    const requestId = Number(this._workbenchLoadRequestId || 0) + 1
    this._workbenchLoadRequestId = requestId
    this._workbenchLoadDone = typeof done === "function" ? done : null
    if (!wx.cloud || typeof wx.cloud.callFunction !== "function") {
      this.applyState({
        loading: false,
        refreshing: false,
        loadError: "云能力未初始化"
      })
      this.finishWorkbenchLoadRequestEffects()
      return
    }
    this.applyState({
      loading: !this.data.allBookings.length,
      refreshing: Boolean(this.data.allBookings.length),
      loadError: ""
    })
    let settled = false
    const finishRequest = () => {
      if (settled || this._workbenchLoadRequestId !== requestId) {
        return false
      }
      settled = true
      this.finishWorkbenchLoadRequestEffects()
      return true
    }
    const handleFailure = (message) => {
      if (!finishRequest()) {
        return
      }
      this.applyState({
        loading: false,
        refreshing: false,
        loadError: message || "待协调预约加载失败"
      })
    }
    this._workbenchLoadTimer = setTimeout(() => {
      handleFailure("待协调预约加载超时，请检查网络后重试")
    }, WORKBENCH_LOAD_TIMEOUT_MS)
    const requestOptions = {
      name: "bookingList",
      data: {
        status: "all",
        limit: 2000
      },
      success: (res) => {
        if (!finishRequest()) {
          return
        }
        const result = res && res.result ? res.result : null
        if (!result || !result.ok) {
          this.applyState({
            loading: false,
            refreshing: false,
            loadError: (result && result.message) || "待协调预约加载失败"
          })
          return
        }
        this.applyState({
          loading: false,
          refreshing: false,
          allBookings: Array.isArray(result.list) ? result.list : [],
          truncated: Boolean(result.truncated),
          lastSyncedText: formatSyncTime(Date.now())
        })
        this.applyWorkbench()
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
  }
}))
