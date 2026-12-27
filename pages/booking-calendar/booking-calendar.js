const { createPageController } = require("../../shared/pageController")
const { getCacheRevision, invalidateBookingData } = require("../../shared/services/cloudDataCache")
const { themedPage } = require("../../shared/core/appearance")
const { cancelPagePermissionCheck, requirePagePermission } = require("../../shared/services/pageAuth")
const { buildMonthView, normalizeMonthKey, shiftMonth } = require("./bookingCalendar")
const { clearUnsaved, disposeUnsavedChanges, markUnsaved, syncUnsavedChanges } = require("../../shared/core/unsavedChanges")
const { formatToastTitle } = require("../../shared/core/uiFeedback")
const {
  beginPageNativeAction,
  cancelPageNativeActions,
  isPageNativeActionActive
} = require("../../shared/core/pageNativeAction")
const { STATUS_TEXT_MAP, mapStatusClass } = require("../../shared/domains/bookingStatus")

const CALENDAR_SAVE_TIMEOUT_MS = 15 * 1000

function creationSnapshotKey(action, payload) {
  const fields = action === "createBlock"
    ? ["vehicleId", "kind", "startDate", "endDate", "reason"]
    : ["vehicleId", "label", "startDate", "endDate", "reason"]
  const normalized = Object.fromEntries(fields.map((field) => {
    const text = String(payload[field] || "").trim()
    return [field, field === "reason" ? text.slice(0, 200) : field === "label" ? text.slice(0, 40) : text]
  }))
  if (action === "createPriceRule") normalized.dailyPrice = String(payload.dailyPrice === undefined || payload.dailyPrice === null ? "" : payload.dailyPrice).trim() === "" ? null : Number(payload.dailyPrice)
  return JSON.stringify(normalized)
}

function createCalendarRequestId() {
  return `calendar_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}_${Math.random().toString(36).slice(2, 12)}`
}
const BLOCK_KIND_OPTIONS = [
  { value: "maintenance", label: "维修保养" },
  { value: "hold", label: "人工保留" },
  { value: "unavailable", label: "其他不可用" }
]
const BLOCK_KIND_LABELS = {
  booking: "已确认预约",
  maintenance: "维修保养",
  hold: "人工保留",
  unavailable: "其他不可用"
}

function formatBooking(item) {
  const status = String(item.status || "pending")
  return {
    ...item,
    statusLabel: STATUS_TEXT_MAP[status] || "待处理",
    statusClass: mapStatusClass(status)
  }
}

function isInDate(item, date) {
  return Boolean(date && String(item.startDate || "") <= date && String(item.endDate || item.startDate || "") >= date)
}

function formatBlock(item) {
  const kind = String(item.kind || "unavailable")
  return { ...item, kindLabel: BLOCK_KIND_LABELS[kind] || "不可用", canEdit: kind !== "booking" && !item.bookingId }
}

function vehicleSelectionState(vehicles, blockForm, priceForm) {
  const result = {}
  for (const [formKey, indexKey, form] of [["blockForm", "blockVehicleIndex", blockForm], ["priceForm", "priceVehicleIndex", priceForm]]) {
    const vehicleId = String(form && form.vehicleId || vehicles[0] && vehicles[0].id || "")
    result[formKey] = { ...form, vehicleId }
    result[indexKey] = vehicles.findIndex((vehicle) => vehicle.id === vehicleId)
  }
  return result
}

Page(themedPage({
  data: {
    pageAuthorized: false,
    loading: true,
    loadError: "",
    monthKey: "",
    currentMonthKey: "",
    isCurrentMonth: true,
    monthTitle: "",
    selectedDate: "",
    calendarCells: [],
    selectedBookings: [],
    allBookings: [],
    allBlocks: [],
    allPriceRules: [],
    selectedBlocks: [],
    selectedPriceRules: [],
    vehicles: [],
    vehicleOptions: [],
    blockKindOptions: BLOCK_KIND_OPTIONS,
    blockKindLabels: BLOCK_KIND_OPTIONS.map((item) => item.label),
    blockKindIndex: 0,
    blockVehicleIndex: 0,
    priceVehicleIndex: 0,
    editingBlockId: "",
    editingRuleId: "",
    editingBlockVersion: null,
    editingRuleVersion: null,
    calendarSaveError: "",
    isSavingCalendar: false,
    blockForm: { vehicleId: "", kind: "maintenance", startDate: "", endDate: "", reason: "" },
    priceForm: { vehicleId: "", label: "", startDate: "", endDate: "", dailyPrice: "", reason: "" },
    summary: {
      bookingCount: 0,
      pendingCount: 0,
      vehicleCount: 0,
      conflictDayCount: 0
    },
    selectedConflictCount: 0,
    truncated: false
  },

  getController() {
    if (!this.controller) {
      this.controller = createPageController(this, {
        onNetworkReconnect() {
          if (this.data.pageAuthorized && this.data.loadError) this.fetchBookings({ month: this.data.monthKey })
        }
      })
    }
    return this.controller
  },

  onLoad(options) {
    this.getController()
    this._calendarHasShown = false
    this._calendarRefreshPending = false
    const monthKey = normalizeMonthKey("")
    this.setData({ monthKey, currentMonthKey: monthKey, isCurrentMonth: true })
    const initVehicleId = String((options && options.vehicleId) || "").trim()
    const initKind = String((options && options.kind) || "").trim()
    if (initVehicleId) {
      this.setData({
        blockForm: {
          ...this.data.blockForm,
          vehicleId: initVehicleId,
          kind: initKind === "maintenance" ? "maintenance" : this.data.blockForm.kind,
          reason: initKind === "maintenance" ? "定期车辆常规保养与安全体检" : this.data.blockForm.reason
        }
      })
    }
    requirePagePermission(this, {
      required: "canManageBookings",
      noPermissionMessage: "无权查看预约日历",
      onAuthorized: () => this.fetchBookings()
    })
  },

  // Booking and block details stay in this authorized page instance only.
  // A write in any page retires every previously loaded month.
  rememberCalendarSnapshot(month, result) {
    if (!this.data.pageAuthorized) return
    const snapshots = this._calendarMonths || (this._calendarMonths = new Map())
    snapshots.set(month, { revision: getCacheRevision("calendar:"), savedAt: Date.now(), result })
    if (snapshots.size > 3) snapshots.delete(snapshots.keys().next().value)
  },

  restoreCalendarSnapshot(month) {
    const snapshot = this._calendarMonths && this._calendarMonths.get(month)
    if (!this.data.pageAuthorized || !snapshot || snapshot.revision !== getCacheRevision("calendar:") ||
        Date.now() - snapshot.savedAt > 60000) return false
    this.applyCalendarSnapshot(snapshot.result)
    this._hasCalendarSnapshot = true
    return true
  },

  applyCalendarSnapshot(result) {
    const vehicles = Array.isArray(result.vehicles) ? result.vehicles : []
    this.setData({
      loading: false,
      loadError: "",
      allBookings: Array.isArray(result.list) ? result.list : [],
      allBlocks: Array.isArray(result.blocks) ? result.blocks : [],
      allPriceRules: Array.isArray(result.priceRules) ? result.priceRules : [],
      vehicles,
      vehicleOptions: vehicles.map((item) => item.name + " · 日租" + (item.priceDay ? "￥" + item.priceDay : "待定")),
      ...vehicleSelectionState(vehicles, this.data.blockForm, this.data.priceForm),
      truncated: Boolean(result.truncated)
    })
    this.applyCalendar()
  },

  onPullDownRefresh() {
    if (!this.data.pageAuthorized) {
      wx.stopPullDownRefresh()
      return
    }
    this.fetchBookings(() => wx.stopPullDownRefresh())
  },

  onShow() {
    syncUnsavedChanges(this)
    const currentMonthKey = normalizeMonthKey("")
    this.setData({ currentMonthKey, isCurrentMonth: this.data.monthKey === currentMonthKey })
    if (this.data.monthKey) this.applyCalendar()
    const returning = this._calendarHasShown
    this._calendarHasShown = true
    if (!returning || !this.data.pageAuthorized) return
    if (this.data.isSavingCalendar) {
      this._calendarRefreshPending = true
      return
    }
    this.fetchBookings({ month: this.data.monthKey })
  },
  onHide() {
    this._calendarReleaseAction = null
  },
  onUnload() {
    this._calendarReleaseAction = null
    this._calendarRefreshPending = false
    disposeUnsavedChanges(this)
    cancelPagePermissionCheck(this)
    if (this.controller) this.controller.dispose()
    else cancelPageNativeActions(this)
    this._calendarMonths = null
    this._calendarSaveRequestId = Number(this._calendarSaveRequestId || 0) + 1
    this.finishBookingCalendarRequestEffects()
    if (this._calendarSaveTimer) {
      clearTimeout(this._calendarSaveTimer)
      this._calendarSaveTimer = null
    }
  },

  handlePreviousMonth() {
    this.changeMonth(-1)
  },

  handleNextMonth() {
    this.changeMonth(1)
  },

  handleCurrentMonth() {
    const monthKey = normalizeMonthKey("")
    this.setData({ currentMonthKey: monthKey })
    if (this.data.monthKey === monthKey) {
      return
    }
    this.setData({
      monthKey,
      selectedDate: "",
      isCurrentMonth: true
    })
    this.restoreCalendarSnapshot(monthKey)
    this.fetchBookings({ month: monthKey })
  },

  changeMonth(offset) {
    const monthKey = shiftMonth(this.data.monthKey, offset)
    const currentMonthKey = normalizeMonthKey("")
    this.setData({
      monthKey,
      selectedDate: "",
      currentMonthKey,
      isCurrentMonth: monthKey === currentMonthKey
    })
    this.restoreCalendarSnapshot(monthKey)
    this.fetchBookings({ month: monthKey })
  },

  handleDateTap(event) {
    if (this.data.isSavingCalendar) return
    const date = String((event.detail && event.detail.date) || event.currentTarget.dataset.date || "")
    if (!date) {
      return
    }
    const blockForm = this.data.blockForm || {}
    const priceForm = this.data.priceForm || {}
    this.setData({
      selectedDate: date,
      blockForm: { ...blockForm, startDate: blockForm.startDate || date, endDate: blockForm.endDate || date },
      priceForm: { ...priceForm, startDate: priceForm.startDate || date, endDate: priceForm.endDate || date }
    })
    this.applyCalendar()
  },

  handleBookingTap(event) {
    const id = String(event.currentTarget.dataset.id || "")
    if (!id) {
      return
    }
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.navigateTo({
      url: `/pages-admin/booking-manage-detail/booking-manage-detail?id=${id}`,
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

  handleSyncBookingOccupancy(event) {
    const id = String(event.currentTarget.dataset.id || "")
    if (id) this.saveCalendarChange("syncBookingOccupancy", { id })
  },

  handleRetry() {
    this.fetchBookings()
  },

  applyCalendar() {
    const view = buildMonthView(
      this.data.monthKey,
      this.data.allBookings,
      this.data.selectedDate
    )
    const blocks = Array.isArray(this.data.allBlocks) ? this.data.allBlocks : []
    const priceRules = Array.isArray(this.data.allPriceRules) ? this.data.allPriceRules : []
    const cells = view.cells.map((cell) => {
      if (cell.empty) return cell
      const blockCount = blocks.filter((item) => isInDate(item, cell.date)).length
      return { ...cell, blockCount, hasBlocked: blockCount > 0, ariaLabel: `${cell.ariaLabel}${blockCount ? `，${blockCount} 条不可用占用` : ""}` }
    })
    this.setData({
      monthKey: view.monthKey,
      isCurrentMonth: view.monthKey === this.data.currentMonthKey,
      monthTitle: view.monthTitle,
      selectedDate: view.selectedDate,
      calendarCells: cells,
      selectedBookings: view.selectedBookings.map((item) => formatBooking({
        ...item,
        occupancyMissing: item.status === "confirmed" && !blocks.some((block) => block.kind === "booking" && block.bookingId === item.id)
      })),
      selectedBlocks: blocks.filter((item) => isInDate(item, view.selectedDate)).map(formatBlock),
      selectedPriceRules: priceRules.filter((item) => isInDate(item, view.selectedDate)),
      selectedConflictCount: view.selectedConflictCount,
      summary: view.summary
    })
  },

  fetchBookings(input, done) {
    if (typeof input === "function") {
      done = input
      input = null
    }
    this.finishBookingCalendarRequestEffects()
    this._bookingCalendarRequestDone =
      typeof done === "function" ? done : null

    if (this.data.isSavingCalendar) {
      this._calendarRefreshPending = true
      this.setData({ loading: !this._hasCalendarSnapshot, loadError: "" })
      this._hasCalendarSnapshot = false
      this.finishBookingCalendarRequestEffects()
      return
    }
    this._calendarRefreshPending = false

    const month = String(input && input.month || this.data.monthKey || "")
    const revision = getCacheRevision("calendar:")
    this.setData({ loading: !this._hasCalendarSnapshot, loadError: "" })
    this._hasCalendarSnapshot = false
    this.getController().read("month", {
      name: "bookingCalendarList",
      data: { month },
      onSuccess: result => {
        this.finishBookingCalendarRequestEffects()
        if (revision !== getCacheRevision("calendar:")) {
          this.fetchBookings({ month: this.data.monthKey })
          return
        }
        this.rememberCalendarSnapshot(month, result)
        this.applyCalendarSnapshot(result)
      },
      onFailure: error => {
        this.finishBookingCalendarRequestEffects()
        const code = error && error.code
        const message = error && (error.errMsg || error.message)
        const loadError = code === "TIMEOUT" ? "日历加载超时，请重试"
          : code === "CLOUD_UNAVAILABLE" ? "云能力未初始化" : message || "预约日历加载失败"
        this.setData({ loading: false, loadError })
      }
    })
  },

  finishBookingCalendarRequestEffects() {
    if (this.controller) this.controller.cancelRead("month")
    if (typeof this._bookingCalendarRequestDone === "function") {
      const done = this._bookingCalendarRequestDone
      this._bookingCalendarRequestDone = null
      done()
    }
  },

  handleBlockVehicleChange(event) {
    if (this.data.isSavingCalendar) return
    const index = Number(event.detail && event.detail.value)
    const vehicle = this.data.vehicles[index]
    if (vehicle) {
      this.setData({ blockVehicleIndex: index, blockForm: { ...this.data.blockForm, vehicleId: vehicle.id } })
      this.markCalendarFormDirty("blockForm")
    }
  },

  handlePriceVehicleChange(event) {
    if (this.data.isSavingCalendar) return
    const index = Number(event.detail && event.detail.value)
    const vehicle = this.data.vehicles[index]
    if (vehicle) {
      this.setData({ priceVehicleIndex: index, priceForm: { ...this.data.priceForm, vehicleId: vehicle.id } })
      this.markCalendarFormDirty("priceForm")
    }
  },

  handleBlockKindChange(event) {
    if (this.data.isSavingCalendar || this.data.editingBlockId) return
    const index = Number(event.detail && event.detail.value)
    const option = BLOCK_KIND_OPTIONS[index]
    if (option) {
      this.setData({ blockKindIndex: index, blockForm: { ...this.data.blockForm, kind: option.value } })
      this.markCalendarFormDirty("blockForm")
    }
  },

  handleCalendarFormInput(event) {
    if (this.data.isSavingCalendar) return
    const form = String(event.currentTarget.dataset.form || "")
    const field = String(event.currentTarget.dataset.field || "")
    if (!["blockForm", "priceForm"].includes(form) || !field) return
    const value = event.detail && event.detail.value !== undefined ? String(event.detail.value) : ""
    this.setData({ [form]: { ...this.data[form], [field]: value } })
    this.markCalendarFormDirty(form)
  },

  markCalendarFormDirty(form, dirty = true) {
    this._calendarDirtyForms = { ...this._calendarDirtyForms, [form]: dirty }
    if (Object.values(this._calendarDirtyForms).some(Boolean)) markUnsaved(this)
    else clearUnsaved(this)
  },

  handleEditBlock(event) {
    const id = String(event.currentTarget.dataset.id || "")
    const item = this.data.allBlocks.find((block) => block.id === id)
    if (!item || this.data.isSavingCalendar || item.kind === "booking" || item.bookingId) return
    const vehicleIndex = this.data.vehicles.findIndex((vehicle) => vehicle.id === item.vehicleId)
    const kindIndex = Math.max(0, BLOCK_KIND_OPTIONS.findIndex((option) => option.value === item.kind))
    this.setData({
      editingBlockId: id,
      editingBlockVersion: Number(item.version || 1),
      blockVehicleIndex: vehicleIndex,
      blockKindIndex: kindIndex,
      blockForm: { vehicleId: item.vehicleId, kind: item.kind, startDate: item.startDate, endDate: item.endDate, reason: "" }
    })
  },

  handleEditPriceRule(event) {
    if (this.data.isSavingCalendar) return
    const id = String(event.currentTarget.dataset.id || "")
    const item = this.data.allPriceRules.find((rule) => rule.id === id)
    if (!item) return
    const vehicleIndex = this.data.vehicles.findIndex((vehicle) => vehicle.id === item.vehicleId)
    this.setData({
      editingRuleId: id,
      editingRuleVersion: Number(item.version || 1),
      priceVehicleIndex: vehicleIndex,
      priceForm: { vehicleId: item.vehicleId, label: item.label, startDate: item.startDate, endDate: item.endDate, dailyPrice: String(item.dailyPrice), reason: "" }
    })
  },

  handleResetBlockForm() {
    if (this.data.isSavingCalendar) return
    if (this._calendarCreateSnapshots) delete this._calendarCreateSnapshots.createBlock
    this.markCalendarFormDirty("blockForm", false)
    const vehicle = this.data.vehicles[this.data.blockVehicleIndex]
    this.setData({ editingBlockId: "", editingBlockVersion: null, blockKindIndex: 0, blockForm: { vehicleId: vehicle ? vehicle.id : "", kind: "maintenance", startDate: this.data.selectedDate, endDate: this.data.selectedDate, reason: "" } })
  },

  handleResetPriceForm() {
    if (this.data.isSavingCalendar) return
    if (this._calendarCreateSnapshots) delete this._calendarCreateSnapshots.createPriceRule
    this.markCalendarFormDirty("priceForm", false)
    const vehicle = this.data.vehicles[this.data.priceVehicleIndex]
    this.setData({ editingRuleId: "", editingRuleVersion: null, priceForm: { vehicleId: vehicle ? vehicle.id : "", label: "", startDate: this.data.selectedDate, endDate: this.data.selectedDate, dailyPrice: "", reason: "" } })
  },

  handleSaveBlock() {
    if (!this.validateSelectedVehicle(this.data.blockForm)) return
    this.saveCalendarChange(this.data.editingBlockId ? "updateBlock" : "createBlock", { ...this.data.blockForm, id: this.data.editingBlockId, ...(this.data.editingBlockId ? { expectedVersion: this.data.editingBlockVersion } : {}) })
  },

  handleSavePriceRule() {
    if (!this.validateSelectedVehicle(this.data.priceForm)) return
    this.saveCalendarChange(this.data.editingRuleId ? "updatePriceRule" : "createPriceRule", { ...this.data.priceForm, id: this.data.editingRuleId, ...(this.data.editingRuleId ? { expectedVersion: this.data.editingRuleVersion } : {}) })
  },

  validateSelectedVehicle(form) {
    if (form.vehicleId && !this.data.vehicles.some((vehicle) => vehicle.id === form.vehicleId)) {
      this.setData({ calendarSaveError: "原车辆不在当前列表中，请重新选择车辆后保存。" })
      return false
    }
    return true
  },

  handleReleaseBlock(event) {
    const id = String(event.currentTarget.dataset.id || "")
    const item = this.data.allBlocks.find((block) => block.id === id)
    if (!item || item.kind === "booking" || item.bookingId) return
    this.confirmRelease("releaseBlock", id, "释放档期占用")
  },

  handleReleasePriceRule(event) {
    this.confirmRelease("releasePriceRule", String(event.currentTarget.dataset.id || ""), "停用价格规则")
  },

  confirmRelease(action, id, title) {
    if (!id || this.data.isSavingCalendar) return
    if (this._calendarReleaseAction && isPageNativeActionActive(this, this._calendarReleaseAction)) return
    const records = action === "releaseBlock" ? this.data.allBlocks : this.data.allPriceRules
    const record = records.find((item) => item.id === id)
    if (!record) return
    const expectedVersion = Number(record.version || 1)
    const nativeAction = beginPageNativeAction(this, { requireCurrent: true, exclusiveKey: "calendar-release" })
    if (!isPageNativeActionActive(this, nativeAction)) return
    this._calendarReleaseAction = nativeAction
    const finish = () => {
      if (this._calendarReleaseAction !== nativeAction) return false
      this._calendarReleaseAction = null
      return true
    }
    const handleFailure = (error) => {
      if (!finish() || !isPageNativeActionActive(this, nativeAction)) return
      if (/cancel/i.test(String(error && (error.errMsg || error.message) || ""))) return
      wx.showToast({ title: "确认框打开失败", icon: "none" })
    }
    try {
      wx.showModal({
        title,
        content: "请填写本次操作原因",
        editable: true,
        placeholderText: "必填，最多 200 字",
        confirmText: action === "releaseBlock" ? "释放" : "停用",
        confirmColor: "#d46868",
        success: (res) => {
          if (!finish() || !isPageNativeActionActive(this, nativeAction) || !res || !res.confirm) return
          const reason = String(res.content || "").trim()
          if (!reason) {
            wx.showToast({ title: "请填写操作原因", icon: "none" })
            return
          }
          this.saveCalendarChange(action, { id, reason, expectedVersion })
        },
        fail: handleFailure
      })
    } catch (error) {
      handleFailure(error)
    }
  },

  saveCalendarChange(action, payload) {
    if (this.data.isSavingCalendar || !wx.cloud || typeof wx.cloud.callFunction !== "function") return
    let requestPayload = { ...payload }
    if (["createBlock", "createPriceRule"].includes(action)) {
      const key = creationSnapshotKey(action, payload)
      this._calendarCreateSnapshots = this._calendarCreateSnapshots || {}
      let snapshot = this._calendarCreateSnapshots[action]
      if (!snapshot || snapshot.key !== key) {
        snapshot = { key, requestId: createCalendarRequestId(), payload: { ...payload } }
        this._calendarCreateSnapshots[action] = snapshot
      }
      requestPayload = { ...snapshot.payload, requestId: snapshot.requestId }
    }
    const requestId = Number(this._calendarSaveRequestId || 0) + 1
    this._calendarSaveRequestId = requestId
    const nativeAction = beginPageNativeAction(this, { requireCurrent: true })
    const showToast = (options) => {
      if (isPageNativeActionActive(this, nativeAction)) wx.showToast(options)
    }
    this.finishBookingCalendarRequestEffects()
    this.setData({ isSavingCalendar: true, calendarSaveError: "" })
    let settled = false
    const finish = () => {
      if (settled || this._calendarSaveRequestId !== requestId) return false
      settled = true
      if (this._calendarSaveTimer) clearTimeout(this._calendarSaveTimer)
      this._calendarSaveTimer = null
      this.setData({ isSavingCalendar: false })
      return true
    }
    const refreshAfterSave = (always = false) => {
      if (always || this._calendarRefreshPending) {
        this._calendarRefreshPending = false
        this.fetchBookings({ month: this.data.monthKey })
      }
    }
    this._calendarSaveTimer = setTimeout(() => {
      if (finish()) {
        invalidateBookingData()
        showToast({ title: "保存超时，请重试", icon: "none" })
        refreshAfterSave()
      }
    }, CALENDAR_SAVE_TIMEOUT_MS)
    const options = {
      name: "vehicleCalendarManage",
      data: { action, ...requestPayload },
      success: (res) => {
        const result = res && res.result
        // The cloud write can finish after the editor is closed or has timed out.
        if (result && (result.ok || result.code === "CALENDAR_VERSION_CONFLICT")) invalidateBookingData()
        if (!finish()) return
        if (!result || !result.ok) {
          this.setData({ calendarSaveError: result && result.message || "保存失败，请重试" })
          showToast({ title: formatToastTitle(result && result.message, "保存失败"), icon: "none" })
          refreshAfterSave(Boolean(result && result.code === "CALENDAR_VERSION_CONFLICT"))
          return
        }
        showToast({ title: result.duplicate ? "已确认保存结果" : "车辆日历已更新", icon: "success" })
        if (["createBlock", "updateBlock"].includes(action) || (action === "releaseBlock" && this.data.editingBlockId === payload.id)) this.handleResetBlockForm()
        if (["createPriceRule", "updatePriceRule"].includes(action) || (action === "releasePriceRule" && this.data.editingRuleId === payload.id)) this.handleResetPriceForm()
        refreshAfterSave(true)
      },
      fail: () => {
        if (finish()) {
          invalidateBookingData()
          showToast({ title: "保存失败，请重试", icon: "none" })
          refreshAfterSave()
        }
      }
    }
    try {
      wx.cloud.callFunction(options)
    } catch (error) {
      options.fail(error)
    }
  }
}))
