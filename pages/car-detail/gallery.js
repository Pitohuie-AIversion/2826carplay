const {
  resolveImage,
  markImageLoaded,
  unmarkImageLoaded
} = require("../../shared/core/imageCache")
const { triggerHapticFeedback } = require("../../shared/core/hapticFeedback")
const { beginPageNativeAction, isPageNativeActionActive } = require("../../shared/core/pageNativeAction")

module.exports = {
  scheduleImageResolves(imageItems, currentIndex) {
    this.cancelImageResolves()
    const serial = this._imageResolveSerial
    const items = Array.isArray(imageItems) ? imageItems : []
    if (!items.length) return

    const order = []
    order.push({ index: currentIndex, priority: 100 })
    if (items.length > 1) {
      order.push({ index: (currentIndex + 1) % items.length, priority: 70 })
    }
    if (items.length > 2) {
      order.push({ index: (currentIndex - 1 + items.length) % items.length, priority: 60 })
    }
    items.forEach((item, idx) => {
      if (!order.find((o) => o.index === idx)) {
        order.push({ index: idx, priority: Math.max(10, 40 - idx * 5) })
      }
    })

    order.forEach((entry) => {
      const item = items[entry.index]
      if (!item || !item.src) return
      const requestSrc = item.requestSrc || item.src
      if (item.displaySrc && item.displaySrc !== requestSrc) return
      resolveImage(requestSrc, { priority: entry.priority })
        .then((result) => {
          if (this._imageResolveSerial !== serial || !result || !result.localPath) return
          const car = this.data.car
          if (!car || !Array.isArray(car.imageItems)) return
          const current = car.imageItems[entry.index]
          if (!current || current.src !== item.src || current.failed || (current.requestSrc || current.src) !== requestSrc) return
          if (result.localPath === current.displaySrc) return
          this.setData({
            [`car.imageItems[${entry.index}].displaySrc`]: result.localPath,
            [`car.imageItems[${entry.index}].loaded`]: !current.previewSrc
          })
        })
        .catch(() => {
          if (this._imageResolveSerial !== serial) return
          const current = this.data.car && this.data.car.imageItems[entry.index]
          if (!current || current.src !== item.src || current.failed || current.displaySrc) return
          this.setData({
            [`car.imageItems[${entry.index}].requestSrc`]: item.src,
            [`car.imageItems[${entry.index}].displaySrc`]: item.src
          })
        })
    })
  },

  cancelImageResolves() {
    this._imageResolveSerial = Number(this._imageResolveSerial || 0) + 1
  },

  handleThumbnailError(event) {
    const { index, src } = event.currentTarget.dataset
    const item = this.data.car && this.data.car.imageItems[index]
    if (!item || item.previewSrc !== src) return
    unmarkImageLoaded(src)
    this.setData({ [`car.imageItems[${index}].previewSrc`]: "" })
  },

  handleHeroImageLoad(event) {
    const index = Number(event.currentTarget.dataset.index)
    if (!Number.isInteger(index) || index < 0) {
      return
    }

    const car = this.data.car
    const item = car && car.imageItems && car.imageItems[index]
    if (!item || (event.currentTarget.dataset.src && item.displaySrc !== event.currentTarget.dataset.src)) return
    markImageLoaded(item.displaySrc)
    if (item.requestSrc && item.displaySrc !== item.src) markImageLoaded(item.requestSrc)

    this.setData({
      [`car.imageItems[${index}].loaded`]: true,
      [`car.imageItems[${index}].failed`]: false
    })
  },

  handleHeroImageError(event) {
    const index = Number(event.currentTarget.dataset.index)
    if (!Number.isInteger(index) || index < 0) {
      return
    }

    const car = this.data.car
    const item = car && car.imageItems && car.imageItems[index]
    if (!item || (event.currentTarget.dataset.src && item.displaySrc !== event.currentTarget.dataset.src)) return
    unmarkImageLoaded(item.displaySrc)
    if (item.requestSrc) unmarkImageLoaded(item.requestSrc)

    if (item.displaySrc && item.src && item.displaySrc !== item.src) {
      this.setData({
        [`car.imageItems[${index}].requestSrc`]: item.src,
        [`car.imageItems[${index}].displaySrc`]: item.src
      })
      return
    }

    this.setData({
      [`car.imageItems[${index}].loaded`]: false,
      [`car.imageItems[${index}].failed`]: true
    })
  },

  handleRetryHeroImage(event) {
    const index = Number(event && event.currentTarget && event.currentTarget.dataset && event.currentTarget.dataset.index)
    if (!Number.isInteger(index) || index < 0) return
    triggerHapticFeedback("light")
    const car = this.data.car
    const item = car && car.imageItems && car.imageItems[index]
    if (!item || !item.src) return
    const serial = this._imageResolveSerial
    const src = item.src
    this.setData({
      [`car.imageItems[${index}].failed`]: false,
      [`car.imageItems[${index}].loaded`]: false
    })
    resolveImage(item.src, { priority: 90 })
      .then((resolved) => {
        const currentCar = this.data.car
        const currentItem = currentCar && currentCar.imageItems && currentCar.imageItems[index]
        if (this._imageResolveSerial !== serial || !currentItem || currentItem.src !== src) return
        if (resolved && resolved.localPath) {
          this.setData({ [`car.imageItems[${index}].displaySrc`]: resolved.localPath })
        }
      })
      .catch(() => {
        const currentCar = this.data.car
        const currentItem = currentCar && currentCar.imageItems && currentCar.imageItems[index]
        if (this._imageResolveSerial !== serial || !currentItem || currentItem.src !== src) return
        this.setData({ [`car.imageItems[${index}].failed`]: true })
      })
  },

  handleHeroSwiperChange(event) {
    const current = Number(event && event.detail && event.detail.current)
    const car = this.data.car
    const imageCount = car && Array.isArray(car.imageItems) ? car.imageItems.length : 0
    const nextIndex = Number.isInteger(current) && current >= 0 && current < imageCount ? current : 0
    this.setData({ currentImageIndex: nextIndex })
    if (car && Array.isArray(car.imageItems)) {
      this.scheduleImageResolves(car.imageItems, nextIndex)
    }
  },

  handleHeroImageTap(event) {
    const car = this.data.car
    if (!car || !Array.isArray(car.images) || !car.images.length) {
      return
    }
    const index = Number(event.currentTarget.dataset.index)
    const currentIndex =
      Number.isInteger(index) && index >= 0 && index < car.images.length
        ? index
        : this.data.currentImageIndex
    const current = car.images[currentIndex] || car.images[0]

    const action = beginPageNativeAction(this, { requireCurrent: true })
    wx.previewImage({
      current,
      urls: car.images,
      fail: () => {
        if (!isPageNativeActionActive(this, action)) {
          return
        }
        wx.showToast({
          title: "图片预览失败",
          icon: "none"
        })
      }
    })
  }
}
