const { beginPageNativeAction, isPageNativeActionActive } = require("../../shared/core/pageNativeAction")
const { createImageUploadRequestId, uploadAdminImage } = require("../adminImageUpload")
const { chooseImageFiles } = require("../imageSelection")
const { copyPhoto, removePhoto, saveDraft } = require("./handoverDraft")

const ERRORS = {
  FORBIDDEN: "无图片上传权限",
  UPLOAD_LIMIT: "上传数量或频次已达限",
  STATUS_NOT_ALLOWED: "预约状态不允许上传",
  PICKUP_NOT_CONFIRMED: "请先核对取车记录",
  NOT_FOUND: "上传目标不存在",
  UPLOAD_BUSY: "图片处理中，请稍后",
  UPLOAD_EXPIRED: "上传已过期，请重试",
  VALIDATION_ERROR: "图片格式或大小有误",
  INTERNAL_ERROR: "上传服务暂不可用",
  IDEMPOTENCY_CONFLICT: "请重新选择图片",
  UPLOAD_INCOMPLETE: "图片未传完，请重试"
}

function resumeHandoverPhoto() {
  const resume = this._handoverPhotoDeferred
  if (resume) return resume(true)
}

function stopUpload(page, task) {
  if (!task) return
  if (task.suspend && (page.data.handoverDraftSaved || page._handoverPhotoSavedInBackground)) task.suspend()
  else if (task.abort) task.abort()
}

function disposeHandoverPhoto() {
  clearTimeout(this._handoverPhotoTimer)
  this._handoverPhotoTimer = null
  stopUpload(this, this._handoverUploadTask)
  this._handoverUploadTask = null
  this._handoverPhotoDeferred = null
  if (!this.data.handoverDraftSaved && !this._handoverPhotoSavedInBackground) {
    this.cleanupPendingHandoverUploads()
    for (const photo of this.data.handoverForm.photos) removePhoto(this.data.id, this.data.handoverStage, photo)
  }
}

function startHandoverPhoto(page, angle, retry = false, drainQueue = false) {
  if (page.data.accessRevoked || page.isBookingDetailInteractionBusy() || !wx.cloud || !wx.cloud.callFunction) return
  const { id: bookingId, handoverStage: stage, handoverForm: form } = page.data
  const original = form.photos.find(item => item.angle === angle)
  if (!original || (retry && (!original.pending || !original.url))) return
  const action = beginPageNativeAction(page, { exclusiveKey: "handover-photo", requireCurrent: true })
  if (!isPageNativeActionActive(page, action)) return
  const lifecycle = { ...action, requireCurrent: false }
  const sameEditor = () => isPageNativeActionActive(page, lifecycle) &&
    page.data.id === bookingId && page.data.handoverStage === stage
  page.captureHandoverVersion()
  page.applyState({ handoverLoading: true })
  let settled = false
  let deferredPatch = {}
  let acceptedFileId = ""
  let activeRequestId = ""

  // Persist before any rendering, including when WeChat has moved to the background.
  // Only the matching foreground page may consume the deferred view update.
  const record = photo => {
    const handoverForm = { ...form, photos: form.photos.map(item => item.angle === angle ? photo : item) }
    const state = saveDraft(bookingId, stage, handoverForm)
    page._handoverSubmitSnapshot = null
    if (isPageNativeActionActive(page, action)) page.applyState({ handoverForm, ...state })
    else {
      deferredPatch = { handoverForm, ...state }
      page._handoverPhotoSavedInBackground = state.handoverDraftSaved
    }
  }
  const finish = (message, resumeQueue = false, verifyAccess = false) => {
    if (settled) return
    settled = true
    if (!isPageNativeActionActive(page, lifecycle)) return
    clearTimeout(page._handoverPhotoTimer)
    page._handoverPhotoTimer = null
    page._handoverUploadTask = null
    const render = (resuming = false) => {
      if (!isPageNativeActionActive(page, action)) {
        page._handoverPhotoDeferred = render
        return true
      }
      page._handoverPhotoDeferred = null
      page._handoverPhotoSavedInBackground = false
      page.applyState({ ...(sameEditor() ? deferredPatch : {}), handoverLoading: false })
      if (!sameEditor()) return
      if (message) wx.showToast({ title: message, icon: "none" })
      // A denied upload can mean the session was removed. Only a confirmed
      // booking permission denial should hide the editor and its drafts.
      if (verifyAccess && page.data.pageAuthorized) {
        page.loadDetail({ validateHandover: true, skipRetry: true })
        return true
      }
      // On return, onShow must validate the booking before the next angle.
      if (resumeQueue && !resuming) page.retryPendingHandoverPhotos()
    }
    render()
  }
  const renewTimeout = (timeout = 20000) => {
    if (settled || !sameEditor()) return
    clearTimeout(page._handoverPhotoTimer)
    page._handoverPhotoTimer = setTimeout(() => {
      const task = page._handoverUploadTask
      finish("图片上传超时")
      stopUpload(page, task)
    }, timeout)
  }
  const upload = (path, resumeId) => {
    if (settled || !sameEditor()) {
      if (!retry) removePhoto(bookingId, stage, { angle, url: path })
      finish()
      return
    }
    // Persist the ID before begin. If WeChat dies after complete but before
    // receiving its reply, begin can return the file without another upload.
    const requestId = resumeId || createImageUploadRequestId()
    activeRequestId = requestId
    if (!resumeId) {
      record({ ...original, url: path, pending: true, uploadRequestId: requestId })
      if (!retry && original.url !== path) removePhoto(bookingId, stage, original)
    }
    if (!isPageNativeActionActive(page, action)) { finish("", true); return }
    renewTimeout()
    try {
      const task = uploadAdminImage({
        kind: "handover", targetId: bookingId, stage,
        requestId, resumable: page.data.handoverDraftSaved,
        extension: path.split(".").pop().toLowerCase(), filePath: path,
        onProgress: ({ phase }) => renewTimeout(phase === "verifying" ? 65000 : 20000),
        success: result => {
          const fileId = String(result && result.fileID || "")
          if (settled || !sameEditor() || (!isPageNativeActionActive(page, action) && !wx.setStorageSync)) {
            if (fileId && fileId !== acceptedFileId) page.queueHandoverUploadCleanup([fileId], stage, bookingId)
            finish()
            return
          }
          if (!fileId) { finish("图片上传失败"); return }
          acceptedFileId = fileId
          record({ ...original, url: path, fileId, pending: false, uploadRequestId: "" })
          if (original.fileId && original.fileId !== fileId) page.queueHandoverUploadCleanup([original.fileId], stage, bookingId)
          finish("", drainQueue)
        },
        fail: error => {
          if (settled || activeRequestId !== requestId) return
          if (!sameEditor()) { finish(); return }
          const match = String(error && error.errMsg || "").match(/^image upload ([A-Z][A-Z0-9_]*)$/)
          const code = error && error.code || (match && match[1])
          // An explicitly aborted or expired session cannot resume. Replace it
          // once, preserving the same local copy and the other three angles.
          if (resumeId && code === "UPLOAD_EXPIRED") { upload(path); return }
          const uploadRequestId = error && error.resumeRequestId === requestId ? requestId : ""
          record({ ...original, url: path, pending: true, uploadRequestId })
          finish(Object.prototype.hasOwnProperty.call(ERRORS, code) ? ERRORS[code] : "图片上传失败，请重试", false, code === "FORBIDDEN")
        }
      })
      if (!settled && activeRequestId === requestId) page._handoverUploadTask = task
    } catch (error) { finish("图片上传失败，请重试") }
  }
  if (retry) { upload(original.url, original.uploadRequestId); return }
  try {
    chooseImageFiles({
      count: 1, sizeType: ["compressed", "original"], sourceType: ["camera", "album"],
      success: selection => {
        if (!sameEditor() || !isPageNativeActionActive(page, action)) { finish(); return }
        const path = selection && selection.tempFilePaths && selection.tempFilePaths[0]
        const file = selection && selection.tempFiles && selection.tempFiles[0]
        const extension = String(path || "").split(".").pop().toLowerCase()
        if (!path || !["jpg", "jpeg", "png", "webp"].includes(extension) || Number(file && file.size || 0) > 10 * 1024 * 1024) {
          finish("图片格式或大小有误")
          return
        }
        renewTimeout()
        copyPhoto(bookingId, stage, angle, path, extension, upload)
      },
      fail: error => finish(String(error && error.errMsg || "").includes("cancel") ? "" : "选择图片失败，请重试")
    })
  } catch (error) { finish("选择图片失败，请重试") }
}

module.exports = { startHandoverPhoto, resumeHandoverPhoto, disposeHandoverPhoto }
