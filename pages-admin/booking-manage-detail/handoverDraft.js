const { createImageUploadRequestId } = require("../adminImageUpload")

const PREFIX = "handover:draft:v1:"
const TTL = 24 * 60 * 60 * 1000
const ANGLES = { front: "车头", rear: "车尾", left: "左侧", right: "右侧" }

function createHandoverForm() {
  return {
    expectedVersion: null, mileageKm: "", energyType: "fuel", energyLevelPercent: "",
    damageNote: "", additionalNote: "",
    photos: Object.keys(ANGLES).map(angle => ({ angle, label: ANGLES[angle], fileId: "", url: "", pending: false }))
  }
}

function keyFor(bookingId) {
  const app = typeof getApp === "function" && getApp()
  return PREFIX + (app && app.globalData && app.globalData.cloudEnvId || "default") + ":" + bookingId
}

function localPrefix(bookingId, stage, angle) {
  if (!wx.env || !wx.env.USER_DATA_PATH || !/^[a-zA-Z0-9_-]{1,128}$/.test(bookingId) ||
      !["pickup", "return"].includes(stage) || !Object.prototype.hasOwnProperty.call(ANGLES, angle)) return ""
  return wx.env.USER_DATA_PATH + "/handover_" + bookingId + "_" + stage + "_" + angle + "_"
}

// Never read, upload or unlink an arbitrary path from storage, including signed URLs.
function ownedPath(bookingId, stage, photo) {
  const prefix = localPrefix(bookingId, stage, photo.angle)
  const path = String(photo.url || "")
  return prefix && path.startsWith(prefix) && /^image_[a-z0-9_]+\.(?:jpe?g|png|webp)$/.test(path.slice(prefix.length)) ? path : ""
}

function removePhoto(bookingId, stage, photo) {
  const filePath = ownedPath(bookingId, stage, photo)
  if (!filePath) return
  try { wx.getFileSystemManager().unlink({ filePath, fail: () => {} }) } catch (error) {}
}

function copyPhoto(bookingId, stage, angle, srcPath, extension, done) {
  const prefix = localPrefix(bookingId, stage, angle)
  if (!prefix || !wx.getFileSystemManager || !wx.setStorageSync) return done(srcPath)
  const destPath = prefix + createImageUploadRequestId() + "." + extension
  let settled = false
  const finish = path => {
    if (settled) return
    settled = true
    done(path)
  }
  try {
    wx.getFileSystemManager().copyFile({
      srcPath, destPath,
      success: () => finish(destPath),
      fail: () => finish(srcPath)
    })
  } catch (error) { finish(srcPath) }
}

function validatedFileId(bookingId, stage, fileId) {
  const match = /^cloud:\/\/[^/]+\/handover-images\/([^/]+)\/(pickup|return)\/[^/]+\.(?:jpe?g|png|webp)$/i.exec(String(fileId || ""))
  return match && match[1] === bookingId && match[2] === stage ? fileId : ""
}

function pendingSession(photo) {
  const id = photo.uploadRequestId
  return photo.pending && typeof id === "string" && /^image_[a-z0-9_]{6,74}$/.test(id) ? id : ""
}

function saveDraft(bookingId, stage, form, requestId = "") {
  const photos = form.photos.map(photo => ({
    angle: photo.angle, fileId: validatedFileId(bookingId, stage, photo.fileId),
    url: ownedPath(bookingId, stage, photo), pending: Boolean(photo.pending),
    uploadRequestId: pendingSession(photo)
  }))
  const { expectedVersion, mileageKm, energyType, energyLevelPercent, damageNote, additionalNote } = form
  try {
    wx.setStorageSync(keyFor(bookingId), {
      bookingId, stage, updatedAt: Date.now(), requestId,
      form: { expectedVersion, mileageKm, energyType, energyLevelPercent, damageNote, additionalNote, photos }
    })
    return {
      handoverDraftSaved: true,
      handoverDraftWarning: photos.some(photo => photo.pending && !photo.url)
        ? "部分照片无法保存到本机。请留在此页重试上传，离开后可能需要重拍。" : ""
    }
  } catch (error) {
    // Do not resurrect an older form after a quota failure. The live page
    // keeps the copies for another attempt and releases them on discard.
    try { if (wx.removeStorageSync) wx.removeStorageSync(keyFor(bookingId)) } catch (removeError) {}
    return { handoverDraftSaved: false, handoverDraftWarning: "本机草稿保存失败。请勿离开，检查可用空间后重试。" }
  }
}

function removeRecord(key, draft) {
  wx.removeStorageSync(key)
  if (!draft || !draft.form || !Array.isArray(draft.form.photos)) return
  for (const photo of draft.form.photos) {
    if (photo) removePhoto(draft.bookingId, draft.stage, photo)
  }
}

function clearDraft(bookingId, requestId) {
  try {
    const key = keyFor(bookingId)
    const draft = wx.getStorageSync(key)
    // A late successful submit must never remove a newer edit.
    if (draft && draft.bookingId === bookingId && (!requestId || draft.requestId === requestId)) removeRecord(key, draft)
  } catch (error) {}
}

function expired(draft) {
  return !draft || !Number.isFinite(draft.updatedAt) || Date.now() - draft.updatedAt >= TTL || draft.updatedAt > Date.now()
}

function pruneDrafts(bookingId) {
  // A mounted editor only needs its own record. Another page may already
  // have pruned it while this editor was lower in the navigation stack.
  if (bookingId) {
    const key = keyFor(bookingId)
    let draft
    try { draft = wx.getStorageSync(key) } catch (error) { return false }
    if (!expired(draft)) return false
    if (draft) clearDraft(bookingId)
    return true
  }
  try {
    for (const key of wx.getStorageInfoSync().keys) {
      if (!key.startsWith(PREFIX)) continue
      const draft = wx.getStorageSync(key)
      if (expired(draft)) removeRecord(key, draft)
    }
  } catch (error) {}
  return false
}

function readDraft(bookingId) {
  let draft
  try { draft = wx.getStorageSync(keyFor(bookingId)) } catch (error) { return null }
  if (!draft || draft.bookingId !== bookingId || !["pickup", "return"].includes(draft.stage)) return null
  const { stage, requestId, form: source } = draft
  if (expired(draft) || !source || !Array.isArray(source.photos) ||
      !Number.isSafeInteger(source.expectedVersion) || source.expectedVersion < 0) {
    clearDraft(bookingId)
    return null
  }
  const form = createHandoverForm()
  form.expectedVersion = source.expectedVersion
  form.energyType = source.energyType === "electric" ? "electric" : "fuel"
  for (const field of ["mileageKm", "energyLevelPercent", "damageNote", "additionalNote"]) {
    form[field] = String(source[field] || "").slice(0, field.includes("Note") ? 500 : 8)
  }
  for (const photo of form.photos) {
    const item = source.photos.find(value => value && value.angle === photo.angle)
    if (!item) continue
    photo.fileId = validatedFileId(bookingId, stage, item.fileId)
    photo.url = ownedPath(bookingId, stage, item)
    if (photo.url) {
      try {
        const fs = wx.getFileSystemManager()
        if (fs.accessSync) fs.accessSync(photo.url)
      } catch (error) { photo.url = "" }
    }
    photo.pending = item.pending === true || Boolean(!photo.fileId && (item.url || item.fileId))
    if (photo.pending && photo.url) photo.uploadRequestId = pendingSession(item)
  }
  return { form, stage, requestId: /^handover_[a-z0-9_]{8,70}$/.test(requestId) ? requestId : "" }
}

module.exports = { createHandoverForm, saveDraft, clearDraft, readDraft, pruneDrafts, removePhoto, copyPhoto }
