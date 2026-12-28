const { beginPageNativeAction, isPageNativeActionActive, isPageCurrent } = require("../../shared/core/pageNativeAction")
const { formatToastTitle } = require("../../shared/core/uiFeedback")
const { createHandoverForm, saveDraft, clearDraft, readDraft, pruneDrafts, removePhoto } = require("./handoverDraft")
const { startHandoverPhoto, resumeHandoverPhoto, disposeHandoverPhoto } = require("./handoverPhotos")

function submission(bookingId, stage, form) {
  return {
    action: "submit", bookingId, stage, expectedVersion: Number(form.expectedVersion || 0),
    mileageKm: Number(form.mileageKm), energyType: form.energyType, energyLevelPercent: Number(form.energyLevelPercent),
    damageNote: String(form.damageNote).trim(), additionalNote: String(form.additionalNote).trim(),
    photos: form.photos.map((item) => ({ angle: item.angle, fileId: item.fileId }))
  }
}

const handoverEditor = {
  resumeHandoverPhoto,
  disposeHandoverPhoto,
  expireHandoverDraft() {
    if (!this.data.handoverDraftSaved || !isPageCurrent(this) || !pruneDrafts(this.data.id)) return false
    // A suspended upload may still deliver callbacks when WeChat wakes up.
    beginPageNativeAction(this, { exclusiveKey: "handover-photo" })
    this.disposeHandoverPhoto()
    this.resetHandoverForm("pickup")
    this.applyState({ handoverLoading: false, handoverDraftWarning: "交接草稿已超过 24 小时，请重新填写并拍照。" })
    return true
  },
  refreshPendingHandover() {
    if (!this.data.pageAuthorized || !isPageCurrent(this) || this.isBookingDetailInteractionBusy()) return
    if (this.expireHandoverDraft() || !this.data.handoverForm.photos.some(item => item.pending && item.url)) return
    this.loadDetail({ validateHandover: true })
  },
  restoreHandoverDraft(booking, skipRetry = false) {
    if (!this.data.pageAuthorized || !booking.id || booking.id !== this.data.id) return
    const action = beginPageNativeAction(this, { requireCurrent: true })
    if (!isPageNativeActionActive(this, action)) return
    this._handoverNeedsValidation = false
    if (this.expireHandoverDraft()) return
    if (!this._handoverDraftOpened) pruneDrafts()
    if (["completed", "cancelled"].includes(booking.status)) {
      clearDraft(booking.id)
      if (this.data.handoverDraftSaved) this.resetHandoverForm("pickup")
      return
    }
    if (booking.status !== "confirmed" || skipRetry) return
    // A reconnect can occur while the app is hidden. Retry pending angles only
    // after the foreground detail read has validated this booking and version.
    if (this._handoverDraftOpened || this.data.handoverForm.expectedVersion !== null) {
      this.retryPendingHandoverPhotos()
      return
    }
    this._handoverDraftOpened = true
    const draft = readDraft(booking.id)
    if (!draft) return
    const { form, stage, requestId } = draft
    if (requestId) this._handoverSubmitSnapshot = { requestId, key: JSON.stringify(submission(booking.id, stage, form)) }
    this.setData({
      handoverStage: stage, handoverForm: form, handoverDraftSaved: true, handoverDraftRestored: true,
      handoverDraftWarning: form.photos.some(item => item.pending && !item.url) ? "部分本地照片已丢失，请重拍对应角度。" : ""
    })
    this.retryPendingHandoverPhotos()
  },
  saveHandoverDraft() {
    this._handoverSubmitSnapshot = null
    this.applyState(saveDraft(this.data.id, this.data.handoverStage, this.data.handoverForm))
  },
  resetHandoverForm(stage) {
    this._handoverSubmitSnapshot = null
    if (!this.data.handoverDraftSaved) {
      for (const photo of this.data.handoverForm.photos) removePhoto(this.data.id, this.data.handoverStage, photo)
    }
    this.setData({
      handoverStage: stage, handoverForm: createHandoverForm(),
      handoverDraftSaved: false, handoverDraftRestored: false, handoverDraftWarning: ""
    })
  },
  handleChooseHandoverPhoto(event) {
    startHandoverPhoto(this, (event.detail && event.detail.angle) || event.currentTarget.dataset.angle)
  },
  handleRetryHandoverPhoto(event) {
    startHandoverPhoto(this, event.detail && event.detail.angle, true)
  },
  retryPendingHandoverPhotos() {
    const { booking, handoverStage, handoverForm, pageAuthorized, id } = this.data
    if (!pageAuthorized || !booking || booking.id !== id || booking.status !== "confirmed" || this.isBookingDetailInteractionBusy()) return
    if (this._handoverNeedsValidation) return this.refreshPendingHandover()
    const field = handoverStage === "return" ? "latestReturnHandoverVersion" : "latestPickupHandoverVersion"
    if (handoverForm.expectedVersion !== Number(booking[field] || 0)) return
    const next = handoverForm.photos.find(item => item.pending && item.url)
    if (next) startHandoverPhoto(this, next.angle, true, true)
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
      clearDraft(bookingId)
      this.resetHandoverForm(stage)
    }
    const hasDraft = [form.mileageKm, form.energyLevelPercent, form.damageNote, form.additionalNote].some((value) => String(value || "").length > 0) ||
      form.energyType !== "fuel" || form.photos.some((item) => item.fileId || item.url || item.pending)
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
    this.saveHandoverDraft()
  },
  handleHandoverEnergyType(event) {
    if (this.data.handoverLoading) return
    this.captureHandoverVersion()
    const values = ["fuel", "electric"]
    this.setData({ "handoverForm.energyType": values[Number(event.detail && event.detail.value)] || "fuel" })
    this.saveHandoverDraft()
  },
  queueHandoverUploadCleanup(fileList, stage, bookingId) {
    const files = (Array.isArray(fileList) ? fileList : []).filter(Boolean)
    if (!files.length || !wx.cloud || !wx.cloud.callFunction) return
    try {
      const request = wx.cloud.callFunction({
        name: "bookingHandover",
        data: { action: "cleanupUpload", bookingId: bookingId || this.data.id, stage: stage || this.data.handoverStage, fileList: files },
        fail: () => {}
      })
      if (request && typeof request.catch === "function") request.catch(() => {})
    } catch (error) {}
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
    if (form.photos.some(item => item.pending)) {
      wx.showToast({ title: "请先补传交接照片", icon: "none" })
      return
    }
    if (!String(form.mileageKm).trim() || !String(form.energyLevelPercent).trim() || !Number.isInteger(mileageKm) || mileageKm < 0 || !Number.isInteger(energyLevelPercent) || energyLevelPercent < 0 || energyLevelPercent > 100 || !String(form.damageNote).trim() || form.photos.some((item) => !item.fileId)) {
      wx.showToast({ title: "请完善交接信息", icon: "none" })
      return
    }
    const stage = this.data.handoverStage
    this.captureHandoverVersion()
    const payload = submission(this.data.id, stage, form)
    const snapshotKey = JSON.stringify(payload)
    if (!this._handoverSubmitSnapshot || this._handoverSubmitSnapshot.key !== snapshotKey) {
      this._handoverSubmitSnapshot = { key: snapshotKey, requestId: `handover_${Date.now()}_${Math.random().toString(36).slice(2, 10)}` }
    }
    const { requestId } = this._handoverSubmitSnapshot
    this.applyState(saveDraft(payload.bookingId, stage, form, requestId))
    this.runBookingDetailMutation({
      name: "bookingHandover",
      data: { ...payload, requestId },
      onCommitted: () => clearDraft(payload.bookingId, requestId),
      startState: { handoverLoading: true },
      endState: { handoverLoading: false },
      timeoutTitle: "交接提交超时",
      failureFallback: "提交失败，请重试",
      onResult: (result, isCurrent) => {
        this.applyState({ handoverLoading: false })
        if (!result || !result.ok) {
          if (result && result.code === "VERSION_CONFLICT") { this.promptReloadHandover(); return }
          if (result && result.code === "IMAGE_DELETION_CONFLICT") {
            const angles = result.details && result.details.retryAngles
            if (Array.isArray(angles)) {
              this.setData({ "handoverForm.photos": form.photos.map(item =>
                angles.includes(item.angle) ? { ...item, fileId: "", pending: true } : item) })
              this.saveHandoverDraft()
            }
            wx.showToast({ title: "请重新上传交接图片", icon: "none" })
            return
          }
          wx.showToast({ title: formatToastTitle(result && result.message, "提交失败"), icon: "none" })
          return
        }
        this.resetHandoverForm(stage)
        wx.showToast({ title: result.duplicate ? "记录已提交" : "交接记录已提交", icon: "none" })
        if (isCurrent()) this.loadDetail()
      }
    })
  },
  promptReloadHandover() {
    const action = beginPageNativeAction(this, { exclusiveKey: "handover-reload", requireCurrent: true })
    const { id, handoverStage } = this.data
    const snapshot = JSON.stringify(this.data.handoverForm)
    wx.showModal({
      title: "交接记录已更新",
      confirmColor: "#528fff",
      content: "请先核对最新交接记录。重新加载会清空本次未提交内容和照片。",
      confirmText: "重新加载",
      cancelText: "保留输入",
      success: (choice) => {
        if (!isPageNativeActionActive(this, action) || !choice || !choice.confirm || this.isBookingDetailInteractionBusy() ||
            this.data.id !== id || this.data.handoverStage !== handoverStage || snapshot !== JSON.stringify(this.data.handoverForm)) return
        this.cleanupPendingHandoverUploads()
        clearDraft(id)
        this.resetHandoverForm(handoverStage)
        this.loadDetail()
      }
    })
  }
}

module.exports = { createHandoverForm, handoverEditor }
