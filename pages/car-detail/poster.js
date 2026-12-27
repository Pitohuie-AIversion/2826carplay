const { trackEvent } = require("../../shared/services/analytics")
const { resolveImage } = require("../../shared/core/imageCache")
const { beginPageNativeAction, isPageNativeActionActive } = require("../../shared/core/pageNativeAction")
const {
  drawPosterRoundedRect,
  drawPosterAspectFillImage,
  drawPosterTextEllipsis,
  savePosterImageToPhotosAlbum
} = require("../../shared/core/canvasPoster")

const POSTER_COVER_TIMEOUT_MS = 12000

module.exports = {
  handleOpenPosterModal() {
    this.cancelPosterGeneration()
    this.setData({
      posterModalVisible: true,
      posterGenerating: true,
      posterImagePath: ""
    })
    trackEvent("share", this.data.carId)
    if (this._posterTimer) {
      clearTimeout(this._posterTimer)
    }
    this._posterTimer = setTimeout(() => {
      this._posterTimer = null
      this.renderPoster()
    }, 60)
    if (this._posterTimer && typeof this._posterTimer.unref === "function") {
      this._posterTimer.unref()
    }
  },

  cancelPosterGeneration() {
    this._posterRenderSerial = Number(this._posterRenderSerial || 0) + 1
    this._posterSaveTask = null
    if (this._posterCoverTimer != null) clearTimeout(this._posterCoverTimer)
    this._posterCoverTimer = null
    if (this._posterSaveTimer) clearTimeout(this._posterSaveTimer)
    this._posterSaveTimer = null
    if (this._posterTimer) {
      clearTimeout(this._posterTimer)
      this._posterTimer = null
    }
    if (this._posterSaveLoadingAction) {
      this._posterSaveLoadingAction = null
      if (typeof wx !== "undefined" && typeof wx.hideLoading === "function") wx.hideLoading()
    }
  },

  isPosterActionActive(action, serial, vehicleId) {
    return isPageNativeActionActive(this, action) &&
      Number(this._posterRenderSerial || 0) === serial &&
      this.data.posterModalVisible &&
      String(this.data.car && this.data.car.id || this.data.carId || "") === vehicleId
  },

  handleClosePosterModal() {
    this.cancelPosterGeneration()
    this.setData({
      posterModalVisible: false,
      posterGenerating: false
    })
  },

  async resolvePosterCover(src) {
    if (!src || typeof src !== "string") return ""
    if (src.startsWith("/assets/") || src.startsWith("wxfile://") || src.startsWith("http://tmp/")) {
      return src
    }
    try {
      const res = await resolveImage(src, { priority: 100 })
      if (res && res.localPath) {
        return res.localPath
      }
    } catch (e) {}

    if (typeof wx !== "undefined" && typeof wx.getImageInfo === "function") {
      try {
        const info = await new Promise((resolve, reject) => {
          wx.getImageInfo({ src, success: resolve, fail: reject })
        })
        if (info && info.path) {
          return info.path
        }
      } catch (e) {}
    }

    return src
  },

  renderPoster() {
    const action = beginPageNativeAction(this, { requireCurrent: true })
    const serial = Number(this._posterRenderSerial || 0)
    const vehicleId = String(this.data.car && this.data.car.id || this.data.carId || "")
    const isActive = () => this.isPosterActionActive(action, serial, vehicleId)
    if (!isActive()) return
    if (typeof wx === "undefined" || !wx || typeof wx.createSelectorQuery !== "function") {
      this.fallbackRenderPoster(isActive)
      return
    }
    const query = wx.createSelectorQuery().in(this)
    query
      .select("#posterCanvas")
      .fields({ node: true, size: true })
      .exec(async (res) => {
        if (!isActive()) return
        if (!res || !res[0] || !res[0].node) {
          this.fallbackRenderPoster(isActive)
          return
        }
        const canvas = res[0].node
        const ctx = canvas.getContext ? canvas.getContext("2d") : null
        if (!ctx) {
          this.fallbackRenderPoster(isActive)
          return
        }

        const width = 600
        const height = 960
        const dpr = Math.min(2, (wx.getSystemInfoSync && wx.getSystemInfoSync().pixelRatio) || 2)
        canvas.width = width * dpr
        canvas.height = height * dpr
        if (typeof ctx.scale === "function") {
          ctx.scale(dpr, dpr)
        }

        // Draw background
        const bgGrad = ctx.createLinearGradient ? ctx.createLinearGradient(0, 0, 0, height) : null
        if (bgGrad) {
          bgGrad.addColorStop(0, "#131722")
          bgGrad.addColorStop(0.5, "#0D1016")
          bgGrad.addColorStop(1, "#080A0E")
          ctx.fillStyle = bgGrad
        } else {
          ctx.fillStyle = "#0D1016"
        }
        ctx.fillRect(0, 0, width, height)

        // Outer gold frame
        ctx.strokeStyle = "rgba(208, 158, 90, 0.22)"
        ctx.lineWidth = 1
        drawPosterRoundedRect(ctx, 16, 16, width - 32, height - 32, 12)
        ctx.stroke()

        // Brand accent pillar
        ctx.fillStyle = "#D09E5A"
        drawPosterRoundedRect(ctx, 36, 44, 5, 34, 2)
        ctx.fill()

        // Brand title
        ctx.fillStyle = "#E8C88B"
        ctx.font = "bold 22px sans-serif"
        ctx.fillText("爱迦租车 · 尊享甄选", 52, 64)

        // Subtitle
        ctx.fillStyle = "#7E8B9E"
        ctx.font = "11px sans-serif"
        ctx.fillText("AIJIA CAR RENTAL LUXURY FLEET", 52, 82)

        // A shared image cannot verify current availability or delivery services.
        ctx.fillStyle = "rgba(208, 158, 90, 0.12)"
        drawPosterRoundedRect(ctx, width - 156, 46, 120, 30, 15)
        ctx.fill()
        ctx.strokeStyle = "rgba(208, 158, 90, 0.35)"
        ctx.lineWidth = 1
        drawPosterRoundedRect(ctx, width - 156, 46, 120, 30, 15)
        ctx.stroke()
        ctx.fillStyle = "#E8C88B"
        ctx.font = "bold 12px sans-serif"
        ctx.fillText("车辆信息卡", width - 126, 66)

        // Car Title
        const car = this.data.car || {}
        const carFullName = [car.brand, car.name].filter(Boolean).join(" ") || "爱迦座驾"
        ctx.fillStyle = "#FFFFFF"
        ctx.font = "bold 30px sans-serif"
        drawPosterTextEllipsis(ctx, carFullName, 36, 136, width - 72)

        // Car Nickname / Subtitle
        ctx.fillStyle = "#94A3B8"
        ctx.font = "14px sans-serif"
        const subText = car.nickname || car.location || "具体配置以车辆详情为准"
        drawPosterTextEllipsis(ctx, subText, 36, 166, width - 72)

        // Photo viewport specs
        const photoX = 36
        const photoY = 190
        const photoW = width - 72 // 528
        const photoH = 340
        const photoRadius = 16

        const drawPlaceholder = () => {
          ctx.save()
          drawPosterRoundedRect(ctx, photoX, photoY, photoW, photoH, photoRadius)
          ctx.clip()
          ctx.fillStyle = "#151924"
          ctx.fillRect(photoX, photoY, photoW, photoH)
          ctx.fillStyle = "#8D98AA"
          ctx.font = "16px sans-serif"
          const placeText = "车辆图片暂不可用"
          const tw = ctx.measureText ? ctx.measureText(placeText).width : 96
          ctx.fillText(placeText, photoX + (photoW - tw) / 2, photoY + photoH / 2 + 6)
          ctx.restore()
        }

        const drawFooterAndExport = () => {
          // Performance specs badges (3 badges)
          const perf = car.performance || {}
          const known = value => value && value !== "—"
          const spec1 = known(perf.acceleration) ? `${perf.acceleration} 零百` : (car.fuelTypeText || "—")
          const spec2 = known(perf.horsepower) ? `${perf.horsepower} 马力` : (car.transmissionText || "—")
          const spec3 = known(perf.drivetrain) ? perf.drivetrain : (car.seatsText || "—")
          const specs = [spec1, spec2, spec3]

          const badgeY = 554
          const badgeH = 56
          const badgeW = (photoW - 24) / 3 // 168
          const badgeGap = 12

          specs.forEach((text, i) => {
            const bx = photoX + i * (badgeW + badgeGap)
            ctx.fillStyle = "rgba(255, 255, 255, 0.04)"
            drawPosterRoundedRect(ctx, bx, badgeY, badgeW, badgeH, 10)
            ctx.fill()
            ctx.strokeStyle = "rgba(255, 255, 255, 0.08)"
            ctx.lineWidth = 1
            drawPosterRoundedRect(ctx, bx, badgeY, badgeW, badgeH, 10)
            ctx.stroke()

            ctx.fillStyle = "#D09E5A"
            ctx.beginPath()
            ctx.arc(bx + 14, badgeY + badgeH / 2, 3, 0, Math.PI * 2)
            ctx.fill()

            ctx.fillStyle = "#CBD5E1"
            ctx.font = "bold 13px sans-serif"
            drawPosterTextEllipsis(ctx, text, bx + 24, badgeY + badgeH / 2 + 5, badgeW - 30)
          })

          // Base rate and booking notes
          const priceCardY = 630
          const priceCardH = 112
          ctx.fillStyle = "rgba(208, 158, 90, 0.09)"
          drawPosterRoundedRect(ctx, photoX, priceCardY, photoW, priceCardH, 14)
          ctx.fill()

          ctx.strokeStyle = "rgba(208, 158, 90, 0.32)"
          ctx.lineWidth = 1
          drawPosterRoundedRect(ctx, photoX, priceCardY, photoW, priceCardH, 14)
          ctx.stroke()

          ctx.fillStyle = "#94A3B8"
          ctx.font = "12px sans-serif"
          ctx.fillText("基础日租参考", photoX + 22, priceCardY + 36)

          ctx.fillStyle = "#E8C88B"
          ctx.font = "bold 28px sans-serif"
          const priceStr = this.data.detailVerified && !this.data.statusUnconfirmed && car.priceText
            ? car.priceText : "待顾问确认"
          drawPosterTextEllipsis(ctx, priceStr, photoX + 20, priceCardY + 78, photoW - 210)

          ctx.fillStyle = "#CBD5E1"
          ctx.font = "12px sans-serif"
          const rText1 = "取还方式请咨询顾问"
          const rText1W = ctx.measureText ? ctx.measureText(rText1).width : 110
          ctx.fillText(rText1, photoX + photoW - 22 - rText1W, priceCardY + 44)

          ctx.fillStyle = "#7E8B9E"
          ctx.font = "11px sans-serif"
          const rText2 = "档期与报价需另行确认"
          const rText2W = ctx.measureText ? ctx.measureText(rText2).width : 140
          ctx.fillText(rText2, photoX + photoW - 22 - rText2W, priceCardY + 76)

          // Tags row
          const tagStr = (car.tags || []).slice(0, 4).join("   ·   ")
          if (tagStr) {
            ctx.fillStyle = "#7E8B9E"
            ctx.font = "12px sans-serif"
            drawPosterTextEllipsis(ctx, tagStr, photoX, 772, photoW)
          }

          // Divider Line
          ctx.strokeStyle = "rgba(255, 255, 255, 0.08)"
          ctx.lineWidth = 1
          ctx.beginPath()
          ctx.moveTo(photoX, 804)
          ctx.lineTo(photoX + photoW, 804)
          ctx.stroke()

          // Footer Left Text
          ctx.fillStyle = "#8D98AA"
          ctx.font = "13px sans-serif"
          ctx.fillText("选好用车日期，再核对档期与租金", photoX, 842)

          ctx.fillStyle = "#D09E5A"
          ctx.font = "bold 13px sans-serif"
          ctx.fillText("微信搜索【爱迦租车】小程序，查看车辆详情", photoX, 874)

          // Footer Right Emblem Badge
          const qrSize = 58
          const qrX = photoX + photoW - qrSize
          const qrY = 824
          ctx.fillStyle = "rgba(208, 158, 90, 0.12)"
          drawPosterRoundedRect(ctx, qrX, qrY, qrSize, qrSize, 10)
          ctx.fill()
          ctx.strokeStyle = "rgba(208, 158, 90, 0.35)"
          ctx.lineWidth = 1
          drawPosterRoundedRect(ctx, qrX, qrY, qrSize, qrSize, 10)
          ctx.stroke()

          ctx.fillStyle = "#E8C88B"
          ctx.font = "bold 12px sans-serif"
          const qr1W = ctx.measureText ? ctx.measureText("爱迦").width : 24
          const qr2W = ctx.measureText ? ctx.measureText("租车").width : 24
          ctx.fillText("爱迦", qrX + (qrSize - qr1W) / 2, qrY + 25)
          ctx.fillText("租车", qrX + (qrSize - qr2W) / 2, qrY + 45)

          if (!isActive()) return
          let exported = false
          const finishExport = result => {
            if (exported || !isActive()) return
            exported = true
            if (!result || !result.tempFilePath) return this.fallbackRenderPoster(isActive)
            this.setData({ posterImagePath: result.tempFilePath, posterGenerating: false })
          }
          if (typeof wx.canvasToTempFilePath !== "function") return finishExport()
          try {
            wx.canvasToTempFilePath({
              canvas,
              fileType: "png",
              quality: 1,
              success: finishExport,
              fail: () => finishExport()
            })
          } catch (error) {
            finishExport()
          }
        }

        const rawCover = (car.imageItems && car.imageItems[0] && (car.imageItems[0].displaySrc || car.imageItems[0].src)) || car.cover || (car.images && car.images[0]) || ""
        // Resolve and decode share one deadline. A late image must not overwrite
        // the exported placeholder, or clear a newer poster's timer.
        let settled = false
        const finishCover = img => {
          if (settled || !isActive()) return
          settled = true
          if (this._posterCoverTimer != null) clearTimeout(this._posterCoverTimer)
          this._posterCoverTimer = null
          if (img) {
            try {
              drawPosterAspectFillImage(ctx, img, photoX, photoY, photoW, photoH, photoRadius)
              ctx.strokeStyle = "rgba(255, 255, 255, 0.08)"
              ctx.lineWidth = 1
              drawPosterRoundedRect(ctx, photoX, photoY, photoW, photoH, photoRadius)
              ctx.stroke()
            } catch (e) {
              drawPlaceholder()
            }
          } else drawPlaceholder()
          drawFooterAndExport()
        }
        if (!rawCover || typeof canvas.createImage !== "function") return finishCover()
        this._posterCoverTimer = setTimeout(() => finishCover(), POSTER_COVER_TIMEOUT_MS)
        try {
          const resolvedCover = await this.resolvePosterCover(rawCover)
          if (settled || !isActive()) return
          if (!resolvedCover) return finishCover()
          const img = canvas.createImage()
          img.onload = () => finishCover(img)
          img.onerror = () => finishCover()
          img.src = resolvedCover
        } catch (error) {
          finishCover()
        }
      })
  },

  fallbackRenderPoster(isActive) {
    if (typeof isActive !== "function" || !isActive()) return
    this.handleClosePosterModal()
    if (typeof wx !== "undefined" && typeof wx.showToast === "function") {
      wx.showToast({ title: "海报生成失败，请重试", icon: "none" })
    }
  },

  async handleSavePoster() {
    const serial = Number(this._posterRenderSerial || 0)
    const vehicleId = String(this.data.car && this.data.car.id || this.data.carId || "")
    await savePosterImageToPhotosAlbum(this, {
      filePath: this.data.posterImagePath,
      exclusiveKey: "poster-save",
      isActive: (action) => this.isPosterActionActive(action, serial, vehicleId),
      taskField: "_posterSaveTask",
      timerField: "_posterSaveTimer",
      loadingActionField: "_posterSaveLoadingAction",
      resolveCover: (path) => this.resolvePosterCover(path),
      onCloseModal: () => this.handleClosePosterModal()
    })
  }
}
