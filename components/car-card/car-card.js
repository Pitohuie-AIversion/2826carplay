const {
  CARD_IMAGE, imageVariant, resolveImage,
  getCachedPath,
  isImageLoaded,
  markImageLoaded,
  unmarkImageLoaded
} = require("../../shared/core/imageCache")
const { triggerHapticFeedback } = require("../../shared/core/hapticFeedback")
const { resolveMarketingBadges } = require("../../shared/domains/vehicleLabels")

Component({
  properties: {
    car: {
      type: Object,
      value: null
    }
  },

  data: {
    imageLoading: false,
    imageFailed: false,
    displayCover: "",
    marketingBadges: []
  },

  observers: {
    "car"(car) {
      this.setData({
        marketingBadges: resolveMarketingBadges(car)
      })
    },
    "car.cover"(cover) {
      this.cancelPendingCoverResolve()
      const currentDisplay = this.data.displayCover
      const original = cover ? getCachedPath(cover) : ""
      const request = original !== cover ? cover : imageVariant(cover, CARD_IMAGE)
      const nextDisplay = request ? getCachedPath(request) : ""
      const isSameCover = cover && cover === this._lastCover
      const isAlreadyLoaded =
        (isSameCover && Boolean(this._imageLoaded)) ||
        isImageLoaded(request) ||
        (nextDisplay && isImageLoaded(nextDisplay))

      this._lastCover = cover
      this._requestedCover = request
      this._imageLoaded = Boolean(isAlreadyLoaded)
      this.setData({
        imageLoading: Boolean(cover) && !isAlreadyLoaded,
        imageFailed: false,
        displayCover: isSameCover && isAlreadyLoaded && currentDisplay ? currentDisplay : nextDisplay
      })
      if (request && nextDisplay === request && !isAlreadyLoaded) {
        this.scheduleCoverResolve(request)
      }
    }
  },

  methods: {
    scheduleCoverResolve(cover) {
      const serial = Number(this._coverSerial || 0) + 1
      this._coverSerial = serial
      resolveImage(cover, { priority: 10 })
        .then((result) => {
          if (this._coverSerial !== serial || !result || !result.localPath) {
            return
          }
          if (result.localPath !== this.data.displayCover) {
            this.setData({ displayCover: result.localPath })
          }
        })
        .catch(() => {})
    },

    cancelPendingCoverResolve() {
      this._coverSerial = Number(this._coverSerial || 0) + 1
    },

    handleImageLoad(event) {
      const src = event && event.currentTarget && event.currentTarget.dataset && event.currentTarget.dataset.src
      if (src && src !== this.data.displayCover) return
      this._imageLoaded = true
      if (this._requestedCover) markImageLoaded(this._requestedCover)
      if (this.data.displayCover) {
        markImageLoaded(this.data.displayCover)
      }
      this.setData({
        imageLoading: false,
        imageFailed: false
      })
    },

    handleImageError(event) {
      const src = event && event.currentTarget && event.currentTarget.dataset && event.currentTarget.dataset.src
      if (src && src !== this.data.displayCover) return
      this.cancelPendingCoverResolve()
      this._imageLoaded = false
      const car = this.data.car || {}
      const originalCover = car.cover || ""
      if (this._requestedCover) unmarkImageLoaded(this._requestedCover)
      const current = this.data.displayCover
      if (current) {
        unmarkImageLoaded(current)
      }
      if (originalCover && current && current !== originalCover) {
        this._requestedCover = originalCover
        this.setData({ displayCover: originalCover })
        return
      }
      this.setData({
        imageLoading: false,
        imageFailed: true
      })
    },

    handleTap() {
      const car = this.data.car || {}

      if (!car.id) {
        return
      }

      triggerHapticFeedback("light")
      this.triggerEvent("cardtap", {
        carId: car.id
      })
    }
  },

  detached() {
    this.cancelPendingCoverResolve()
  }
})
