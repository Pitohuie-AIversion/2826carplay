// 客户端公共 API。管理端独占工具由管理分包导出。按需读取，避免首页初始化海报、CSV 等模块。

// 1. 基础架构能力 (Core Infrastructure)
const core = {
  get performance() { return require("./core/performance") },
  get pageNativeAction() { return require("./core/pageNativeAction") },
  get imageCache() { return require("./core/imageCache") },
  get networkStatus() { return require("./core/networkStatus") },
  get hapticFeedback() { return require("./core/hapticFeedback") },
  get uiFeedback() { return require("./core/uiFeedback") },
  get formatTime() { return require("./core/formatTime") },
  get dateUtils() { return require("./core/dateUtils") },
  get csvFile() { return require("./core/csvFile") },
  get pageCsvFileActions() { return require("./core/pageCsvFileActions") },
  get unsavedChanges() { return require("./core/unsavedChanges") },
  get canvasPoster() { return require("./core/canvasPoster") }
}

// 2. 云端通信与数据服务 (Services)
const services = {
  get cloudReadRequest() { return require("./services/cloudReadRequest") },
  get cloudDataCache() { return require("./services/cloudDataCache") },
  get operationConfigRequest() { return require("./services/operationConfigRequest") }
}

// 3. 业务领域模型 (Domains)
const domains = {
  get vehicle() { return require("./domains/vehicle") },
  get vehicleLabels() { return require("./domains/vehicleLabels") },
  get rentalPricing() { return require("./domains/rentalPricing") },
  get vehicleChecklist() { return require("./domains/vehicleChecklist") },
  get bookingStatus() { return require("./domains/bookingStatus") },
  get handoverReport() { return require("./domains/handoverReport") },
  get serviceConfig() { return require("./domains/serviceConfig") },
  get customerService() { return require("./services/customerService") },
  get locations() { return require("./domains/locations") },
  get contentAttribution() { return require("./domains/contentAttribution") },
  get analytics() { return require("./services/analytics") },
  get auth() { return require("./services/pageAuth") },
  get migration() { return require("./core/versionMigration") },
  get privacy() { return require("./domains/privacy") }
}

// 4. 控制器与页面增强 (Controllers)
const controllers = {
  get pageController() { return require("./pageController") }
}

module.exports = {
  // 分层命名空间
  core,
  services,
  domains,
  controllers,

  // 高频核心工具一站式直接导出
  get createPerformanceHelpers() { return core.performance.createPerformanceHelpers },
  get deepMergePatch() { return core.performance.deepMergePatch },
  get activatePageNativeActions() { return core.pageNativeAction.activatePageNativeActions },
  get beginPageNativeAction() { return core.pageNativeAction.beginPageNativeAction },
  get cancelPageNativeActions() { return core.pageNativeAction.cancelPageNativeActions },
  get isPageNativeActionActive() { return core.pageNativeAction.isPageNativeActionActive },
  get formatToastTitle() { return core.uiFeedback.formatToastTitle },
  get calculateRatioSegments() { return core.uiFeedback.calculateRatioSegments },
  get buildSummaryRows() { return core.uiFeedback.buildSummaryRows },
  get normalizeStringArray() { return core.uiFeedback.normalizeStringArray },
  get triggerHapticFeedback() { return core.hapticFeedback.triggerHapticFeedback },
  get formatOptimizedImageUrl() { return core.imageCache.formatOptimizedImageUrl },
  get onNetworkReconnect() { return core.networkStatus.onNetworkReconnect },
  get offNetworkReconnect() { return core.networkStatus.offNetworkReconnect },
  get getNetworkState() { return core.networkStatus.getNetworkState },
  get formatDisplayTime() { return core.formatTime.formatDisplayTime },

  // 高频业务与服务工具一站式直接导出
  get calculateRentalDays() { return core.dateUtils.calculateRentalDays },
  get calculateRentalDiscount() { return domains.rentalPricing.calculateRentalDiscount },
  get calculateDynamicRentalPricing() { return domains.rentalPricing.calculateDynamicRentalPricing },
  get formatDateSpan() { return core.dateUtils.formatDateSpan },
  get getDateSpanText() { return core.dateUtils.getDateSpanText },
  get formatDate() { return core.dateUtils.formatDate },
  get isDateRangeValid() { return core.dateUtils.isDateRangeValid },
  get isDateOverlap() { return core.dateUtils.isDateOverlap },
  get addDays() { return core.dateUtils.addDays },
  get FIELD_LABEL_MAP() { return domains.vehicleLabels.FIELD_LABEL_MAP },
  get getFieldLabel() { return domains.vehicleLabels.getFieldLabel },
  get buildLabels() { return domains.vehicleLabels.buildLabels },
  get getVehicleTypeLabel() { return domains.vehicleLabels.getVehicleTypeLabel },
  get getVehicleStatusLabel() { return domains.vehicleLabels.getVehicleStatusLabel },
  get getVehicleStatusClass() { return domains.vehicleLabels.getVehicleStatusClass },
  get getClientVehicleStatusText() { return domains.vehicleLabels.getClientVehicleStatusText },
  get getClientVehicleStatusClass() { return domains.vehicleLabels.getClientVehicleStatusClass },
  get normalizeClientVehicleStatus() { return domains.vehicleLabels.normalizeClientVehicleStatus },
  get normalizeFavoriteVehicleStatus() { return domains.vehicleLabels.normalizeFavoriteVehicleStatus },
  get resolveMarketingBadges() { return domains.vehicleLabels.resolveMarketingBadges },
  get MARKETING_BADGE_PRESETS() { return domains.vehicleLabels.MARKETING_BADGE_PRESETS },
  get mapStatusText() { return domains.bookingStatus.mapStatusText },
  get mapStatusClass() { return domains.bookingStatus.mapStatusClass },
  get mapPriorityText() { return domains.bookingStatus.mapPriorityText },
  get mapCoordinationText() { return domains.bookingStatus.mapCoordinationText },
  get buildStatusGuidance() { return domains.bookingStatus.buildStatusGuidance },
  get buildJourneyProgress() { return domains.bookingStatus.buildJourneyProgress },
  get buildProgressSteps() { return domains.bookingStatus.buildProgressSteps },
  get buildListSummary() { return domains.bookingStatus.buildListSummary },
  get filterBookings() { return domains.bookingStatus.filterBookings },
  get showStatusUpdateFeedback() { return domains.bookingStatus.showStatusUpdateFeedback },
  get normalizePhone() { return domains.bookingStatus.normalizePhone },
  get normalizeRemark() { return domains.bookingStatus.normalizeRemark },
  get maskPhone() { return domains.bookingStatus.maskPhone },
  get formatYuan() { return domains.rentalPricing.formatYuan },
  get formatPriceDayText() { return domains.rentalPricing.formatPriceDayText },
  get getChinaToday() { return core.dateUtils.getChinaToday },
  get formatMonthDay() { return core.dateUtils.formatMonthDay },
  get SUBSCRIBE_MESSAGE_TEMPLATES() { return domains.bookingStatus.SUBSCRIBE_MESSAGE_TEMPLATES },
  get requestBookingSubscription() { return domains.bookingStatus.requestBookingSubscription },

  get getPrivacyTypeLabel() { return domains.privacy.getPrivacyTypeLabel },
  get getPrivacyStatusLabel() { return domains.privacy.getPrivacyStatusLabel },
  get getPrivacyStatusClass() { return domains.privacy.getPrivacyStatusClass },
  get createPageController() { return controllers.pageController.createPageController },
  get definePage() { return controllers.pageController.definePage }
}
