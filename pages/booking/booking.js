const { themedPage } = require("../../shared/appearance")
const { createPerformanceHelpers } = require('../../shared/performance');
const { trackEvent } = require("../../shared/analytics")
const { sanitizeAttribution } = require("../../shared/contentAttribution")
const { formatToastTitle } = require("../../shared/uiFeedback")
const { triggerHapticFeedback } = require("../../shared/hapticFeedback")
const { requestOperationConfig } = require("../../shared/operationConfigRequest")
const { getCityHubs, normalizeCity } = require("../../shared/locations")
const { normalizeServiceConfig } = require("../../shared/serviceConfig")
const {
  activatePageNativeActions,
  beginPageNativeAction,
  cancelPageNativeActions,
  isPageCurrent,
  isPageNativeActionActive
} = require("../../shared/pageNativeAction")
const { onNetworkReconnect } = require("../../shared/networkStatus")
const { clearUnsaved, disposeUnsavedChanges, markUnsaved, syncUnsavedChanges } = require("../../shared/unsavedChanges")
const { formatDate, addDays, getDateSpanText, formatMonthDay } = require("../../shared/dateUtils")
const { maskPhone } = require("../../shared/bookingStatus")
const { calculateDynamicRentalPricing } = require("../../shared/rentalPricing")

const LAST_BOOKING_CONTACT_KEY = "lastBookingContact"
const BOOKING_CAR_LOAD_TIMEOUT_MS = 15 * 1000
const AVAILABILITY_CHECK_TIMEOUT_MS = 12 * 1000
const BOOKING_SUBMIT_TIMEOUT_MS = 15 * 1000

function normalizedSubmission(form, vehicleId, attribution) {
  const limits = { userName: 20, phone: 20, startDate: 20, endDate: 20, city: 20, pickupLocation: 60, returnLocation: 60, note: 200 }
  const fields = Object.fromEntries(Object.entries(limits).map(([key, limit]) => [key, String(form && form[key] || "").trim().slice(0, limit)]))
  const source = sanitizeAttribution(attribution)
  return {
    vehicleId: String(vehicleId || "").trim().slice(0, 64), ...fields,
    attribution: source.contentId ? { contentId: source.contentId, channel: source.channel || "direct", scene: source.scene } : {}
  }
}



function createBookingRequestId() {
  const timestamp = Date.now().toString(36)
  const random = Math.random().toString(36).slice(2, 14)
  return `${timestamp}-${random}`
}

function buildFormProgress(form, privacyAgreed) {
  const source = form && typeof form === "object" ? form : {}
  const checks = [
    { key: "userName", label: "填写姓名", complete: Boolean(String(source.userName || "").trim()) },
    {
      key: "phone",
      label: "填写正确手机号",
      complete: /^1\d{10}$/.test(String(source.phone || "").trim())
    },
    {
      key: "startDate",
      label: "选择取车日期",
      complete: Boolean(String(source.startDate || "").trim())
    },
    {
      key: "endDate",
      label: "选择有效还车日期",
      complete: Boolean(
        source.startDate &&
          source.endDate &&
          String(source.endDate) >= String(source.startDate)
      )
    },
    { key: "city", label: "填写或选择取车城市", complete: Boolean(String(source.city || "").trim()) },
    { key: "privacy", label: "阅读并同意隐私政策", complete: Boolean(privacyAgreed) }
  ]
  const completed = checks.filter((item) => item.complete).length
  const nextCheck = checks.find((item) => !item.complete)
  const contactComplete = checks[0].complete && checks[1].complete
  const datesComplete = checks[2].complete && checks[3].complete && checks[4].complete
  const privacyComplete = checks[5].complete
  const ready = completed === checks.length

  return {
    completed,
    total: checks.length,
    percent: Math.round((completed / checks.length) * 100),
    ready,
    userNameComplete: checks[0].complete,
    phoneComplete: checks[1].complete,
    startDateComplete: checks[2].complete,
    endDateComplete: checks[3].complete,
    privacyComplete,
    nextLabel: nextCheck ? nextCheck.label : "可以提交预约",
    submitHint: ready ? "信息已完整，可以提交预约" : `还需完成：${nextCheck.label}`,
    contactStepClass: contactComplete ? "form-step-complete" : "form-step-current",
    dateStepClass: datesComplete
      ? "form-step-complete"
      : contactComplete
        ? "form-step-current"
        : "form-step-upcoming",
    privacyStepClass: privacyComplete
      ? "form-step-complete"
      : contactComplete && datesComplete
        ? "form-step-current"
        : "form-step-upcoming"
  }
}





function buildBookingSummary(form, carName) {
  const source = form && typeof form === "object" ? form : {}
  const hasDates = Boolean(source.startDate && source.endDate && source.endDate >= source.startDate)

  return {
    carName: String(carName || "").trim() || "—",
    dateText: hasDates
      ? `${formatMonthDay(source.startDate)} → ${formatMonthDay(source.endDate)}`
      : "待选择日期",
    durationText: getDateSpanText(source.startDate, source.endDate),
    contactText: String(source.userName || "").trim()
      ? `${String(source.userName).trim()} · ${maskPhone(source.phone)}`
      : maskPhone(source.phone),
    cityText: String(source.city || "").trim() || "待顾问确认"
  }
}

function calculateRentalEstimate(startDate, endDate, priceDay, options) {
  const hasDates = Boolean(startDate && endDate && endDate >= startDate)
  if (!hasDates) {
    return { rentalDays: 0, estimateTotal: 0, estimateText: "", hasDiscount: false, savingsAmount: 0 }
  }
  const start = new Date(`${startDate}T00:00:00`)
  const end = new Date(`${endDate}T00:00:00`)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return { rentalDays: 0, estimateTotal: 0, estimateText: "", hasDiscount: false, savingsAmount: 0 }
  }
  const diffDays = Math.round((end.getTime() - start.getTime()) / 86400000)
  // Fallback only: match vehicleAvailabilityCheck, which prices each selected date (inclusive).
  const rentalDays = diffDays + 1
  const dailyRate = Number(priceDay) || 0
  if (dailyRate <= 0) {
    return { rentalDays, estimateTotal: 0, estimateText: "", hasDiscount: false, savingsAmount: 0 }
  }

  const tiers = Array.isArray(options && options.tiers) ? options.tiers : []
  if (tiers.length > 0) {
    const dynamic = calculateDynamicRentalPricing(dailyRate, startDate, endDate, { tiers })
    if (dynamic && dynamic.hasDiscount && dynamic.savingsAmount > 0) {
      const discountText = dynamic.discountLabel ? dynamic.discountLabel.replace(/^连租满\d+天\s*/, "") : ""
      return {
        rentalDays,
        estimateTotal: dynamic.discountedTotal,
        originalTotal: dynamic.originalTotal,
        hasDiscount: true,
        savingsAmount: dynamic.savingsAmount,
        discountLabel: dynamic.discountLabel,
        estimateText: `预估参考 ￥${dynamic.discountedTotal}（已享${discountText}，省 ￥${dynamic.savingsAmount}）`
      }
    }
  }

  const estimateTotal = rentalDays * dailyRate
  const estimateText = `预估参考 ￥${estimateTotal}`
  return { rentalDays, estimateTotal, estimateText, hasDiscount: false, savingsAmount: 0 }
}

const { reportDiagnostic } = require("../../shared/diagnostics")

Page(themedPage({
  data: {
    contractExpanded: false,
    contractBlocks: [],
    carId: "",
    attribution: { channel: "", scene: "", contentId: "", vehicleId: "" },
    carName: "",
    loadingCar: true,
    loadError: false,
    loadErrorText: "车辆信息加载失败，请稍后重试",
    today: formatDate(new Date()),
    endMinDate: formatDate(new Date()),
    notFoundText: "未找到该车辆，请返回车库重新选择",
    submitText: "预约信息已提交，客服将尽快联系您",
    submitButtonText: "提交预约",
    isSubmitting: false,
    submitSuccess: false,
    submittedBookingId: "",
    submittedSummary: null,
    submitRequestId: "",
    submitErrorText: "",
    privacyAgreed: false,
    formProgress: buildFormProgress(null, false),
    noteExpanded: false,
    bookingSummary: buildBookingSummary(null, ""),
    rentalEstimate: calculateRentalEstimate("", "", 0),
    priceDay: 0,
    cityOptions: [],
    cityIndex: -1,
    pickerCityIndex: 0,
    pickupHubs: [],
    serviceHubs: [],
    servicePhone: "",
    serviceHoursText: "",
    operationConfigLoading: false,
    operationConfigFailed: false,
    pickupHubIndex: 0,
    bookingStatusTemplateId: "",
    subscriptionEnabled: false,
    savedContactAvailable: false,
    availabilityState: "idle",
    availabilityText: "选好取还车日期后，将自动查看真实档期与每日参考价",
    availabilityConflictCount: 0,
    availabilityInquiryCount: 0,
    priceCalendarSummary: null,
    privacyTip:
      "提交预约即表示您同意我们仅将所填信息用于本次车辆预约沟通与联系确认。您可在【我的预约】查看、修改联系信息与取消；如需查询、更正或删除其他个人信息，请前往【个人信息申请】。车辆档期、价格、押金及取还车规则以客服最终确认为准。",
    form: {
      userName: "",
      phone: "",
      startDate: "",
      endDate: "",
      city: "",
      pickupLocation: "",
      returnLocation: "",
      note: ""
    }
  },

  applyState(patch) { this.setData(patch) },

  onLoad(options) {
    const perf = createPerformanceHelpers(this); this._perf = perf; this.applyState = perf.applyState; this.flushStateNow = perf.flushStateNow;
    activatePageNativeActions(this)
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
    this._initialCity = String((options && options.city) || "").trim()
    const requestedDays = Math.max(1, Math.min(90, Number(options && options.days) || 0))
    const initialData = {
      carId,
      attribution: sanitizeAttribution({ ...attribution, vehicleId: carId })
    }
    if (requestedDays > 1 && !this.data.form.startDate && !this.data.form.endDate) {
      const today = formatDate(new Date())
      const end = addDays(today, requestedDays - 1)
      const nextForm = { ...this.data.form, startDate: today, endDate: end }
      initialData.form = nextForm
      initialData.endMinDate = today
      initialData.formProgress = buildFormProgress(nextForm, this.data.privacyAgreed)
      initialData.bookingSummary = buildBookingSummary(nextForm, this.data.carName)
    }
    this.setData(initialData)

    this.loadSavedContact()
    this.loadOperationConfig()
    this.loadBookingCar(carId)
    if (requestedDays > 1) {
      this.checkVehicleAvailability()
    }
    trackEvent("booking_start", carId)
    if (attribution.contentId) trackEvent("content_booking_start", carId, this.data.attribution)

    this._unsubscribeNetwork = onNetworkReconnect(() => {
      if (this.data.operationConfigFailed) this.handleRetryServiceConfig()
      if (this.data.loadError && this.data.carId) {
        this.loadBookingCar(this.data.carId)
      }
    })
  },

  onShow() {
    syncUnsavedChanges(this)
    if (this._bookingSubmissionInterrupted) {
      this._bookingSubmissionInterrupted = false
      this.applyState({ isSubmitting: false, submitButtonText: "提交预约" })
    }
    this.updateBookingNavigationTitle()
    const refreshConfig = this._operationConfigSeenOnShow || this.data.operationConfigFailed
    this._operationConfigSeenOnShow = true
    if (refreshConfig && !this.data.isSubmitting && !this.data.submitSuccess) this.loadOperationConfig({ force: this.data.operationConfigFailed })
  },

  updateBookingNavigationTitle() {
    if (this._nativeActionsUnloaded || !isPageCurrent(this) || typeof wx.setNavigationBarTitle !== "function") {
      return
    }
    wx.setNavigationBarTitle({
      title: this.data.submitSuccess ? "预约已提交" : this.data.carName ? `${this.data.carName} 预约` : "预约咨询"
    })
  },

  loadSavedContact() {
    if (typeof wx.getStorageSync !== "function") {
      return
    }
    try {
      const saved = wx.getStorageSync(LAST_BOOKING_CONTACT_KEY)
      this._savedContact = saved && typeof saved === "object" ? saved : null
      this.setData({
        savedContactAvailable: Boolean(
          this._savedContact &&
          String(this._savedContact.userName || "").trim() &&
          /^1\d{10}$/.test(String(this._savedContact.phone || "").trim())
        )
      })
    } catch (error) {}
  },

  handleUseSavedContact() {
    if (this.data.isSubmitting) {
      return
    }
    const saved = this._savedContact
    if (!saved) {
      return
    }
    const nextForm = {
      ...this.data.form,
      userName: String(saved.userName || "").trim().slice(0, 20),
      phone: String(saved.phone || "").replace(/\D/g, "").slice(0, 11)
    }
    this.setData({
      "form.userName": nextForm.userName,
      "form.phone": nextForm.phone,
      formProgress: buildFormProgress(nextForm, this.data.privacyAgreed),
      bookingSummary: buildBookingSummary(nextForm, this.data.carName),
      submitRequestId: ""
    })
    markUnsaved(this)
    wx.showToast({ title: "已填入上次联系人", icon: "none" })
  },

  handleClearSavedContact() {
    if (this.data.isSubmitting || this.data.submitSuccess) return
    const action = beginPageNativeAction(this, { requireCurrent: true })
    if (!isPageNativeActionActive(this, action)) return
    try {
      if (typeof wx.removeStorageSync !== "function") throw new Error("storage unavailable")
      wx.removeStorageSync(LAST_BOOKING_CONTACT_KEY)
    } catch (error) {
      wx.showToast({ title: "清除失败，请重试", icon: "none" })
      return
    }
    this._savedContact = null
    this.setData({ savedContactAvailable: false })
    wx.showToast({ title: "已清除本机联系人", icon: "none" })
  },

  loadOperationConfig(options) {
    this.cancelOperationConfigRequest()
    this.applyState({ operationConfigLoading: true, operationConfigFailed: false })
    const handleUnavailable = () => {
      const form = this.data.form || {}
      const selectedHub = getCityHubs(form.city, this.data.serviceHubs).find((hub) => hub.name === form.pickupLocation)
      if (selectedHub) this._pendingPickupSelection = { city: normalizeCity(form.city), id: selectedHub.id }
      this.setData({ operationConfigLoading: false, operationConfigFailed: true, cityOptions: [], serviceHubs: [], servicePhone: "", serviceHoursText: "", bookingStatusTemplateId: "", subscriptionEnabled: false })
      this.syncCitySelection()
    }
    this._cancelOperationConfigRequest = requestOperationConfig({
      force: Boolean(options && options.force),
      onSuccess: (config) => {
        // Resolve the current selection before replacing names; the user may have changed it while loading.
        const form = this.data.form || {}
        const selectedHub = getCityHubs(form.city, this.data.serviceHubs).find((hub) => hub.name === form.pickupLocation)
        const pending = selectedHub
          ? { city: normalizeCity(form.city), id: selectedHub.id }
          : this._pendingPickupSelection
        this.setData({
          operationConfigLoading: false,
          operationConfigFailed: false,
          privacyTip: config.bookingPrivacyTip || this.data.privacyTip,
          cityOptions: Array.isArray(config.cityOptions) ? config.cityOptions : [],
          serviceHubs: normalizeServiceConfig(config).serviceHubs,
          servicePhone: String(config.servicePhone || "").trim(),
          serviceHoursText: String(config.serviceHoursText || "").trim(),
          bookingStatusTemplateId: String(config.bookingStatusTemplateId || "").trim(),
          subscriptionEnabled: Boolean(String(config.bookingStatusTemplateId || "").trim())
        })
        const restored = pending && pending.city === normalizeCity(this.data.form.city)
          ? getCityHubs(this.data.form.city, this.data.serviceHubs).find((hub) => hub.id === pending.id)
          : null
        if (restored) this.setData({ "form.pickupLocation": restored.name })
        this._pendingPickupSelection = null
        this.syncCitySelection()
      },
      onFailure: handleUnavailable,
      onInvalidated: handleUnavailable
    })
  },

  handleRetryServiceConfig() {
    if (this.data.operationConfigLoading || this.data.isSubmitting || this.data.submitSuccess) return
    this.loadOperationConfig({ force: true })
  },

  loadBookingCar(carId) {
    const requestId = Number(this._bookingCarRequestId || 0) + 1
    this._bookingCarRequestId = requestId
    if (this._bookingCarLoadTimer) {
      clearTimeout(this._bookingCarLoadTimer)
      this._bookingCarLoadTimer = null
    }

    if (!carId) {
      this.applyCar(null)
      return
    }

    if (!wx.cloud || typeof wx.cloud.callFunction !== "function") {
      this.setLoadError("云能力未初始化，请稍后重试")
      return
    }

    this.applyState({
      loadingCar: true,
      loadError: false
    })

    let settled = false
    const finishRequest = () => {
      if (settled || requestId !== this._bookingCarRequestId) {
        return false
      }
      settled = true
      if (this._bookingCarLoadTimer) {
        clearTimeout(this._bookingCarLoadTimer)
        this._bookingCarLoadTimer = null
      }
      return true
    }
    const handleFailure = (message) => {
      if (!finishRequest()) {
        return
      }
      this.setLoadError(message)
    }

    this._bookingCarLoadTimer = setTimeout(() => {
      handleFailure("车辆信息加载超时，请检查网络后重试")
    }, BOOKING_CAR_LOAD_TIMEOUT_MS)

    const requestOptions = {
      name: "vehiclePublicDetail",
      data: {
        id: carId
      },
      success: (res) => {
        if (!finishRequest()) {
          return
        }
        const result = res && res.result ? res.result : null
        const car = result && result.ok ? result.car : null
        if (car) {
          this.applyCar(car)
          return
        }

        if (result && result.code === "NOT_FOUND") {
          this.applyCar(null)
          return
        }

        this.setLoadError((result && result.message) || "车辆信息加载失败，请稍后重试")
      },
      fail: (error) => {
        handleFailure((error && (error.errMsg || error.message)) || "车辆信息加载失败，请稍后重试")
      }
    }

    try {
      wx.cloud.callFunction(requestOptions)
    } catch (error) {
      handleFailure((error && (error.errMsg || error.message)) || "车辆信息加载失败，请稍后重试")
    }
  },

  onUnload() {
    disposeUnsavedChanges(this)
    cancelPageNativeActions(this)
    if (typeof this._unsubscribeNetwork === "function") {
      this._unsubscribeNetwork()
      this._unsubscribeNetwork = null
    }
    this._bookingCarRequestId = Number(this._bookingCarRequestId || 0) + 1
    this.availabilityRequestSerial = Number(this.availabilityRequestSerial || 0) + 1
    this._bookingSubmitSerial = Number(this._bookingSubmitSerial || 0) + 1
    this.cancelOperationConfigRequest()
    if (this._bookingCarLoadTimer) {
      clearTimeout(this._bookingCarLoadTimer)
      this._bookingCarLoadTimer = null
    }
    this.clearAvailabilityCheckTimer()
    this.clearBookingSubmitTimer()
    if (this._perf && typeof this._perf.dispose === 'function') {
      try {
        this._perf.dispose();
      } catch (e) {
        reportDiagnostic("[booking] perf dispose failed")
      }
    }
  },

  cancelOperationConfigRequest() {
    if (typeof this._cancelOperationConfigRequest === "function") {
      this._cancelOperationConfigRequest()
      this._cancelOperationConfigRequest = null
    }
  },

  setLoadError(message) {
    this.applyState({
      loadingCar: false,
      loadError: true,
      loadErrorText: String(message || "车辆信息加载失败，请稍后重试"),
      carName: ""
    })

    this.updateBookingNavigationTitle()
  },

  applyCar(car) {
    const carName = car ? car.name || "" : ""
    const priceDay = car ? Number(car.priceDay) || 0 : 0
    this._carPriceDay = priceDay
    this._rentalDiscountTiers = car && Array.isArray(car.rentalDiscountTiers) ? car.rentalDiscountTiers : []
    const city = this._cityEdited ? this.data.form.city : this._initialCity || (car ? car.location || "" : "")
    const nextForm = {
      ...this.data.form,
      city
    }
    this.applyState({
      loadingCar: false,
      loadError: false,
      carName,
      priceDay,
      "form.city": nextForm.city,
      formProgress: buildFormProgress(nextForm, this.data.privacyAgreed),
      bookingSummary: buildBookingSummary(nextForm, carName),
      rentalEstimate: calculateRentalEstimate(nextForm.startDate, nextForm.endDate, priceDay, { tiers: this._rentalDiscountTiers })
    })

    this.syncCitySelection()

    this.updateBookingNavigationTitle()
  },

  syncCitySelection() {
    const cityOptions = Array.isArray(this.data.cityOptions) ? this.data.cityOptions : []
    const currentCity = String((this.data.form && this.data.form.city) || "").trim()
    let cityIndex = cityOptions.indexOf(currentCity)
    if (cityIndex < 0 && currentCity) {
      cityIndex = cityOptions.findIndex((opt) => normalizeCity(opt) === normalizeCity(currentCity))
    }
    const hubs = getCityHubs(currentCity, this.data.serviceHubs)
    const existingPickup = (this.data.form && this.data.form.pickupLocation) || ""
    const pickupLocation = hubs.some((hub) => hub.name === existingPickup) ? existingPickup : (hubs[0] ? hubs[0].name : "")
    let pickupHubIndex = hubs.findIndex((h) => h.name === pickupLocation)
    if (pickupHubIndex < 0) pickupHubIndex = 0

    this.setData({
      cityIndex,
      pickerCityIndex: cityIndex >= 0 ? cityIndex : 0,
      pickupHubs: hubs,
      pickupHubIndex,
      "form.pickupLocation": pickupLocation
    })
  },

  handleToggleNote() {
    if (!this.data.isSubmitting) this.setData({ noteExpanded: !this.data.noteExpanded })
  },

  handleInput(event) {
    if (this.data.isSubmitting) {
      return
    }
    const { field } = event.currentTarget.dataset
    let value = event.detail.value

    if (!field) {
      return
    }

    if (field === "phone") {
      value = String(value || "").replace(/\D/g, "").slice(0, 11)
    }

    const nextForm = {
      ...this.data.form,
      [field]: value
    }
    this.setData({
      [`form.${field}`]: value,
      submitRequestId: "",
      formProgress: buildFormProgress(nextForm, this.data.privacyAgreed),
      bookingSummary: buildBookingSummary(nextForm, this.data.carName)
    })
    if (field === "city") {
      this._cityEdited = true
      this._pendingPickupSelection = null
      this.syncCitySelection()
    }
    markUnsaved(this)
  },

  handleDateChange(event) {
    if (this.data.isSubmitting) {
      return
    }
    const { field } = event.currentTarget.dataset
    const value = event.detail.value

    if (!field || !value) {
      return
    }

    if (field === "startDate") {
      const nextForm = {
        ...this.data.form,
        startDate: value
      }
      const nextData = {
        "form.startDate": value,
        endMinDate: value,
        submitRequestId: ""
      }

      if (this.data.form.endDate && this.data.form.endDate < value) {
        nextData["form.endDate"] = ""
        nextForm.endDate = ""
      }

      nextData.formProgress = buildFormProgress(nextForm, this.data.privacyAgreed)
      nextData.bookingSummary = buildBookingSummary(nextForm, this.data.carName)
      nextData.rentalEstimate = calculateRentalEstimate(nextForm.startDate, nextForm.endDate, this.data.priceDay || this._carPriceDay, { tiers: this._rentalDiscountTiers })
      this.setData(nextData)
      this.checkVehicleAvailability()
      return
    }

    const nextForm = {
      ...this.data.form,
      [field]: value
    }
    this.setData({
      [`form.${field}`]: value,
      submitRequestId: "",
      formProgress: buildFormProgress(nextForm, this.data.privacyAgreed),
      bookingSummary: buildBookingSummary(nextForm, this.data.carName),
      rentalEstimate: calculateRentalEstimate(nextForm.startDate, nextForm.endDate, this.data.priceDay || this._carPriceDay, { tiers: this._rentalDiscountTiers })
    })
    markUnsaved(this)
    this.checkVehicleAvailability()
  },

  handleDateShortcut(event) {
    if (this.data.isSubmitting) {
      return
    }
    const action = String(event.currentTarget.dataset.action || "")
    const today = this.data.today
    const nextForm = { ...this.data.form }
    if (action === "today" || action === "tomorrow") {
      nextForm.startDate = action === "today" ? today : addDays(today, 1)
      if (nextForm.endDate && nextForm.endDate < nextForm.startDate) {
        nextForm.endDate = ""
      }
    } else if (action === "three-days") {
      nextForm.startDate = nextForm.startDate || today
      nextForm.endDate = addDays(nextForm.startDate, 2)
    } else {
      return
    }

    this.setData({
      "form.startDate": nextForm.startDate,
      "form.endDate": nextForm.endDate,
      endMinDate: nextForm.startDate || today,
      submitRequestId: "",
      formProgress: buildFormProgress(nextForm, this.data.privacyAgreed),
      bookingSummary: buildBookingSummary(nextForm, this.data.carName),
      rentalEstimate: calculateRentalEstimate(nextForm.startDate, nextForm.endDate, this.data.priceDay || this._carPriceDay, { tiers: this._rentalDiscountTiers })
    }, () => this.checkVehicleAvailability())
    markUnsaved(this)
  },

  resetAvailability() {
    this.availabilityRequestSerial = Number(this.availabilityRequestSerial || 0) + 1
    this.clearAvailabilityCheckTimer()
    this.setData({
      availabilityState: "idle",
      availabilityText: "选好取还车日期后，将自动查看真实档期与每日参考价",
      availabilityConflictCount: 0,
      availabilityInquiryCount: 0,
      priceCalendarSummary: null
    })
  },

  clearAvailabilityCheckTimer() {
    if (!this._availabilityCheckTimer) {
      return
    }
    clearTimeout(this._availabilityCheckTimer)
    this._availabilityCheckTimer = null
  },

  clearBookingSubmitTimer() {
    if (!this._bookingSubmitTimer) {
      return
    }
    clearTimeout(this._bookingSubmitTimer)
    this._bookingSubmitTimer = null
  },

  checkVehicleAvailability() {
    if (this.data.isSubmitting) {
      return
    }
    const form = this.data.form || {}
    const vehicleId = String(this.data.carId || "").trim()
    const startDate = String(form.startDate || "").trim()
    const endDate = String(form.endDate || "").trim()

    if (!vehicleId || !startDate || !endDate || endDate < startDate) {
      this.resetAvailability()
      return
    }

    const requestSerial = Number(this.availabilityRequestSerial || 0) + 1
    this.availabilityRequestSerial = requestSerial
    this.clearAvailabilityCheckTimer()

    if (!wx.cloud || typeof wx.cloud.callFunction !== "function") {
      this.applyState({
        availabilityState: "unknown",
        availabilityText: "暂时无法查看档期，仍可提交并由顾问确认",
        availabilityConflictCount: 0,
        availabilityInquiryCount: 0,
        priceCalendarSummary: null
      })
      trackEvent("availability_unknown", vehicleId)
      return
    }

    this.applyState({
      availabilityState: "checking",
      availabilityText: "正在查看真实档期与每日参考价…",
      availabilityConflictCount: 0,
      availabilityInquiryCount: 0,
      priceCalendarSummary: null
    })

    let settled = false
    const finishRequest = () => {
      if (settled || requestSerial !== this.availabilityRequestSerial) {
        return false
      }
      settled = true
      this.clearAvailabilityCheckTimer()
      return true
    }
    const handleFailure = (message) => {
      if (!finishRequest()) {
        return
      }
      this.applyState({
        availabilityState: "unknown",
        availabilityText: message || "档期查询暂时失败，仍可提交并由顾问确认",
        availabilityConflictCount: 0,
        availabilityInquiryCount: 0,
        priceCalendarSummary: null
      })
      trackEvent("availability_unknown", vehicleId)
    }

    this._availabilityCheckTimer = setTimeout(() => {
      handleFailure("档期查询超时，仍可提交并由顾问确认")
    }, AVAILABILITY_CHECK_TIMEOUT_MS)

    const requestOptions = {
      name: "vehicleAvailabilityCheck",
      data: {
        vehicleId,
        startDate,
        endDate
      },
      success: (res) => {
        if (!finishRequest()) {
          return
        }

        const result = res && res.result ? res.result : null
        if (!result || !result.ok) {
          this.applyState({
            availabilityState: "unknown",
            availabilityText: (result && result.message) || "暂时无法查看档期，仍可提交并由顾问确认",
            availabilityConflictCount: 0,
            availabilityInquiryCount: 0,
            priceCalendarSummary: null
          })
          trackEvent("availability_unknown", vehicleId)
          return
        }

        const conflictCount = Math.max(0, Number(result.conflictCount || 0))
        const inquiryCount = Math.max(0, Number(result.inquiryCount || 0))
        const priceSummary = result.priceSummary && typeof result.priceSummary === "object"
          ? {
              ...result.priceSummary,
              dailyPreview: Array.isArray(result.priceSummary.daily)
                ? result.priceSummary.daily.filter((item) => item.label !== "基础日租").slice(0, 4)
                : []
            }
          : null
        const availabilityState =
          result.available === true
            ? "clear"
            : conflictCount > 0
              ? "conflict"
              : "unknown"
        this.applyState({
          availabilityState,
          availabilityText: result.message || "档期请以顾问最终确认为准",
          availabilityConflictCount: conflictCount,
          availabilityInquiryCount: inquiryCount,
          priceCalendarSummary: priceSummary
        })
        trackEvent(
          availabilityState === "clear"
            ? "availability_available"
            : availabilityState === "conflict"
              ? "availability_shortage"
              : "availability_unknown",
          vehicleId
        )
        if (priceSummary && Number(priceSummary.specialDayCount || 0) > 0) {
          trackEvent("price_change_view", vehicleId)
        }
      },
      fail: () => {
        handleFailure()
      }
    }

    try {
      wx.cloud.callFunction(requestOptions)
    } catch (error) {
      handleFailure()
    }
  },

  handleCityChange(event) {
    if (this.data.isSubmitting) {
      return
    }
    const index = Number(event.detail && event.detail.value)
    const cityOptions = Array.isArray(this.data.cityOptions) ? this.data.cityOptions : []
    if (!Number.isInteger(index) || index < 0 || index >= cityOptions.length) {
      return
    }

    const selectedCity = cityOptions[index]
    this._cityEdited = true
    this._pendingPickupSelection = null
    const hubs = getCityHubs(selectedCity, this.data.serviceHubs)
    const pickupLocation = hubs[0] ? hubs[0].name : ""
    const nextForm = {
      ...this.data.form,
      city: selectedCity,
      pickupLocation
    }
    this.setData({
      cityIndex: index,
      pickerCityIndex: index,
      pickupHubs: hubs,
      pickupHubIndex: 0,
      "form.city": selectedCity,
      "form.pickupLocation": pickupLocation,
      submitRequestId: "",
      formProgress: buildFormProgress(nextForm, this.data.privacyAgreed),
      bookingSummary: buildBookingSummary(nextForm, this.data.carName)
    })
    markUnsaved(this)
  },

  handlePickupHubChange(event) {
    if (this.data.isSubmitting) {
      return
    }
    const index = Number(event.detail && event.detail.value)
    const hubs = this.data.pickupHubs || []
    if (!Number.isInteger(index) || index < 0 || index >= hubs.length) {
      return
    }
    const hub = hubs[index]
    const nextForm = {
      ...this.data.form,
      pickupLocation: hub.name
    }
    this.setData({
      pickupHubIndex: index,
      "form.pickupLocation": hub.name,
      submitRequestId: "",
      bookingSummary: buildBookingSummary(nextForm, this.data.carName)
    })
    markUnsaved(this)
  },

  validateForm() {
    const form = this.data.form

    if (!this.data.carId || !this.data.carName) {
      return "未找到该车辆，请返回车库重新选择"
    }

    if (!form.userName.trim()) {
      return "请输入姓名"
    }

    if (!form.phone.trim()) {
      return "请输入手机号"
    }

    if (!/^1\d{10}$/.test(form.phone.trim())) {
      return "请输入正确的 11 位手机号"
    }

    if (!form.startDate) {
      return "请选择取车日期"
    }

    if (!form.endDate) {
      return "请选择还车日期"
    }

    if (form.endDate < form.startDate) {
      return "还车日期不能早于取车日期"
    }

    if (!String(form.city || "").trim()) {
      return "请输入或选择取车城市"
    }

    if (!this.data.privacyAgreed) {
      return "请先阅读并同意隐私政策"
    }

    return ""
  },

  handlePrivacyAgreementChange(event) {
    if (this.data.isSubmitting) {
      return
    }
    const values = event && event.detail && Array.isArray(event.detail.value) ? event.detail.value : []
    const privacyAgreed = values.includes("agreed")
    this.setData({
      privacyAgreed,
      formProgress: buildFormProgress(this.data.form, privacyAgreed)
    })
  },

  handlePreviewContract() {
    if (this.data.contractExpanded) beginPageNativeAction(this, { exclusiveKey: "rentalContract" })
    this.setData({ contractExpanded: !this.data.contractExpanded, contractBlocks: this.data.contractExpanded ? [] : require("./contractContent") })
  },

  handleOpenContractOriginal() {
    const action = beginPageNativeAction(this, { requireCurrent: true, exclusiveKey: "rentalContract" })
    const filePath = `${wx.env.USER_DATA_PATH}/汽车租赁合同.docx`
    const fail = (stage) => {
      if (isPageNativeActionActive(this, action)) {
        wx.showToast({ title: `${stage}失败，可阅读正文`, icon: "none" })
      }
    }
    wx.getFileSystemManager().writeFile({
      filePath,
      data: require("./contractOriginal"),
      encoding: "base64",
      success: () => {
        if (isPageNativeActionActive(this, action) && this.data.contractExpanded) {
          wx.openDocument({ filePath, fileType: "docx", fail: () => fail("打开原件") })
        }
      },
      fail: () => fail("保存原件")
    })
  },

  handleOpenPrivacyPolicy() {
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.navigateTo({
      url: "/pages/content-page/content-page?type=privacy",
      fail: () => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        wx.showToast({
          title: "隐私政策打开失败",
          icon: "none"
        })
      }
    })
  },

  requestStatusSubscription(done) {
    const next = typeof done === "function" ? done : () => {}
    const templateId = String(this.data.bookingStatusTemplateId || "").trim()
    if (!templateId || typeof wx.requestSubscribeMessage !== "function") {
      next()
      return
    }

    let continued = false
    const continueSubmit = () => {
      if (continued) {
        return
      }
      continued = true
      next()
    }

    try {
      wx.requestSubscribeMessage({
        tmplIds: [templateId],
        complete: continueSubmit
      })
    } catch (error) {
      continueSubmit()
    }
  },

  handleSubmit() {
    if (this.data.isSubmitting || this.data.submitSuccess) {
      return
    }

    const errorMessage = this.validateForm()

    if (errorMessage) {
      wx.showToast({
        title: formatToastTitle(errorMessage, "预约信息有误"),
        icon: "none"
      })
      return
    }

    const candidate = normalizedSubmission(this.data.form, this.data.carId, this.data.attribution)
    const { attribution, ...businessContent } = candidate
    const key = JSON.stringify(businessContent)
    if (!this._bookingSubmitSnapshot || this._bookingSubmitSnapshot.key !== key) {
      this._bookingSubmitSnapshot = { key, requestId: createBookingRequestId(), submission: candidate }
    }
    const submission = this._bookingSubmitSnapshot.submission
    const requestId = this._bookingSubmitSnapshot.requestId
    const submittedVehicleId = submission.vehicleId
    const submittedForm = submission
    const submittedSummary = {
      ...this.data.bookingSummary
    }
    const submitSerial = Number(this._bookingSubmitSerial || 0) + 1
    this._bookingSubmitSerial = submitSerial

    this.applyState({
      isSubmitting: true,
      submitErrorText: "",
      submitButtonText: "正在提交",
      submitRequestId: requestId
    })

    if (!wx.cloud || typeof wx.cloud.callFunction !== "function") {
      wx.showToast({
        title: "云能力未初始化",
        icon: "none"
      })

      this.applyState({
        isSubmitting: false,
        submitButtonText: "提交预约"
      })
      return
    }

    const subscriptionAction = beginPageNativeAction(this, { requireCurrent: true })
    const stopBeforeSubmit = () => {
      if (submitSerial !== this._bookingSubmitSerial) return
      this._bookingSubmitSerial = submitSerial + 1
      this.clearBookingSubmitTimer()
      if (!isPageNativeActionActive(this, subscriptionAction)) {
        this._bookingSubmissionInterrupted = true
        return
      }
      this.applyState({ isSubmitting: false, submitButtonText: "提交预约" })
      wx.showToast({ title: "订阅未完成，请重试", icon: "none" })
    }
    this.clearBookingSubmitTimer()
    this._bookingSubmitTimer = setTimeout(stopBeforeSubmit, BOOKING_SUBMIT_TIMEOUT_MS)
    this.requestStatusSubscription(() => {
      if (submitSerial !== this._bookingSubmitSerial) {
        return
      }
      if (!isPageNativeActionActive(this, subscriptionAction)) {
        stopBeforeSubmit()
        return
      }
      this.clearBookingSubmitTimer()

      let settled = false
      const finishRequest = () => {
        if (settled || submitSerial !== this._bookingSubmitSerial) {
          return false
        }
        settled = true
        this.clearBookingSubmitTimer()
        return true
      }
      const handleFailure = (message) => {
        if (!finishRequest()) {
          return
        }
        if (isPageCurrent(this)) wx.showToast({
          title: formatToastTitle(message, "预约提交失败"),
          icon: "none"
        })
        this.applyState({
          isSubmitting: false,
          submitButtonText: "提交预约"
        })
      }

      this._bookingSubmitTimer = setTimeout(() => {
        handleFailure("提交超时，请重试")
      }, BOOKING_SUBMIT_TIMEOUT_MS)

      const requestOptions = {
        name: "bookingCreate",
        data: {
          vehicleId: submittedVehicleId,
          userName: submittedForm.userName,
          phone: submittedForm.phone,
          startDate: submittedForm.startDate,
          endDate: submittedForm.endDate,
          city: submittedForm.city,
          pickupLocation: submittedForm.pickupLocation || "",
          returnLocation: submittedForm.returnLocation || "",
          note: submittedForm.note,
          attribution: submission.attribution,
          requestId
        },
        success: (res) => {
          if (!finishRequest()) {
            return
          }
          const result = res && res.result ? res.result : null
          if (!result || !result.ok) {
            const duplicate = result && result.code === "DUPLICATE_BOOKING"
            if (isPageCurrent(this)) wx.showToast({
              title: duplicate ? "已有同日期预约" : formatToastTitle(result && result.message, "预约提交失败"),
              icon: "none"
            })
            this.applyState({
              isSubmitting: false,
              submitErrorText: duplicate ? "该车辆和日期已有预约，请到“我的预约”查看；本次修改尚未保存。" : String(result && result.message || "预约提交失败，请重试"),
              submitButtonText: "提交预约"
            })
            return
          }

          trackEvent("booking_submit", submittedVehicleId)
          if (submission.attribution.contentId) {
            trackEvent("content_booking_submit", submittedVehicleId, submission.attribution)
          }
          if (typeof wx.setStorageSync === "function") {
            try {
              wx.setStorageSync(LAST_BOOKING_CONTACT_KEY, {
                userName: String(submittedForm.userName || "").trim(),
                phone: String(submittedForm.phone || "").trim()
              })
            } catch (error) {}
          }
          this.applyState({
            isSubmitting: false,
            submitButtonText: "提交预约",
            submitSuccess: true,
            submittedBookingId: String(result.id || "").trim(),
            submittedSummary
          })
          clearUnsaved(this)
          this.updateBookingNavigationTitle()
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
    })
  },

  handleViewSubmittedBooking() {
    const id = String(this.data.submittedBookingId || "").trim()
    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.navigateTo({
      url: id
        ? `/pages/booking-detail/booking-detail?id=${id}`
        : "/pages/bookings/bookings",
      fail: () => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        wx.showToast({
          title: "预约记录打开失败",
          icon: "none"
        })
      }
    })
  },

  handleContinueBrowse() {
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
    if (this.data.loadingCar || this.data.isSubmitting) {
      return
    }
    this.loadBookingCar(this.data.carId)
  },

  handleCallServicePhone() {
    const phone = String(this.data.servicePhone || "").trim()
    if (!phone) {
      wx.showToast({
        title: "专属管家电话暂未提供",
        icon: "none"
      })
      return
    }
    triggerHapticFeedback("light")
    trackEvent("booking_consult_call", this.data.carId)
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
          content: `请联系专属管家：${phone}`,
          confirmText: "知道了",
          confirmColor: "#528fff",
          showCancel: false
        })
      }
    })
  }
}))
