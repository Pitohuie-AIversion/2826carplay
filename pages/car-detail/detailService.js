const { requestOperationConfig } = require("../../shared/services/operationConfigRequest")
const { CONFIG_KEY, onCacheInvalidation } = require("../../shared/services/cloudDataCache")
const { openCustomerService, hasWxKfConfig, cancelCustomerServiceRequest } = require("../../shared/services/customerService")
const { isPageCurrent } = require("../../shared/core/pageNativeAction")
const { triggerHapticFeedback } = require("../../shared/core/hapticFeedback")
const { isPhone } = require("../../shared/domains/serviceConfig")
const { normalizeRentalTerms, buildPricingOverview } = require("./detailView")

function canInteract(page) {
  return !page._nativeActionsUnloaded && isPageCurrent(page)
}

function chatKey(config) {
  if (!hasWxKfConfig(config) || typeof wx.openCustomerServiceChat !== "function") return ""
  return config.wxKfCorpId.trim() + "|" + config.wxKfExtInfo.trim()
}

module.exports = {
  // Terms, contact channels and the store must all describe the same revision.
  applyServiceConfig(config, { loading = false, nativeOnly = false } = {}) {
    const current = config || {}
    const phone = typeof current.servicePhone === "string" ? current.servicePhone.trim() : ""
    const rentalTerms = normalizeRentalTerms(current.rentalTerms)
    const provider = chatKey(current)
    if (config && provider !== this._failedChat) this._failedChat = ""
    this.setData({
      serviceConfigState: loading ? "loading" : config ? "ready" : "failed",
      brandName: String(current.brandName || "").trim() || this.data.brandName,
      servicePhone: isPhone(phone) ? phone : "",
      serviceHoursText: String(current.serviceHoursText || "").trim(),
      serviceHubs: Array.isArray(current.serviceHubs) ? current.serviceHubs : [],
      wxKfReady: !nativeOnly && Boolean(provider) && provider !== this._failedChat,
      rentalTerms,
      pricingOverview: buildPricingOverview(this.data.car, rentalTerms)
    })
    this.updateServiceHub()
  },

  watchServiceConfig() {
    if (this._stopServiceObserver) return
    this._stopServiceObserver = onCacheInvalidation(CONFIG_KEY, () => {
      if (this.data.serviceConfigState === "ready" && canInteract(this)) this.applyServiceConfig(null)
    })
  },

  disposeDetailService() {
    this.cancelDetailService()
    if (this._stopServiceObserver) this._stopServiceObserver()
    this._stopServiceObserver = null
  },

  cancelDetailService() {
    cancelCustomerServiceRequest(this)
    if (this._cancelOperationConfigRequest) this._cancelOperationConfigRequest()
    this._cancelOperationConfigRequest = null
  },

  loadOperationConfig() {
    this.cancelDetailService()
    // A last-session snapshot must not promise terms or authorize a call.
    this.applyServiceConfig(null, { loading: true })
    const clear = () => this.applyServiceConfig(null)
    this._cancelOperationConfigRequest = requestOperationConfig({
      force: true,
      onSuccess: config => this.applyServiceConfig(config),
      onFailure: clear,
      onInvalidated: clear
    })
  },

  handleTogglePrivilegeModal() {
    if (!canInteract(this)) return
    if (this.data.privilegeModalVisible) return this.handleClosePrivilegeModal()
    triggerHapticFeedback("light")
    if (this.data.serviceConfigState !== "loading") this.loadOperationConfig()
    this.setData({ privilegeModalVisible: true })
  },

  handleClosePrivilegeModal() {
    this.setData({ privilegeModalVisible: false })
  },

  handleRetryServiceConfig() {
    if (canInteract(this) && this.data.serviceConfigState === "failed") this.loadOperationConfig()
  },

  handleOpenCustomerService() {
    if (!canInteract(this)) return
    this.cancelDetailService()
    let attempted = ""
    openCustomerService({
      page: this,
      vehicleId: this.data.carId,
      source: "car_detail",
      force: true,
      onConfig: config => {
        attempted = chatKey(config)
        this.applyServiceConfig(config)
      },
      onLegacyFallback: config => {
        // Reopening the terms sheet must not re-enable a broken chat link.
        if (attempted) this._failedChat = attempted
        this.applyServiceConfig(config, { nativeOnly: true })
        const canCall = this.data.servicePhone && this.data.car && !this.data.privilegeModalVisible
        const title = canCall ? "请再点在线咨询，或选择电话咨询"
          : this.data.car ? "请再点一次在线咨询" : "请再点一次咨询车辆状态"
        wx.showToast({ title, icon: "none" })
      }
    })
  }
}
