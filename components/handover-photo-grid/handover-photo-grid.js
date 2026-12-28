const LABELS = { front: "车头", rear: "车尾", left: "左侧", right: "右侧" }

Component({
  options: { styleIsolation: "apply-shared" },
  properties: {
    editable: Boolean,
    disabled: Boolean,
    photos: {
      type: Array,
      value: [],
      observer(photos) {
        this.setData({
          tiles: (photos || []).filter(photo => photo && Object.prototype.hasOwnProperty.call(LABELS, photo.angle))
            .map(({ angle, url, fileId, pending }) => ({
              angle, label: LABELS[angle], url: url || "", uploaded: Boolean(fileId && !pending), pending: Boolean(pending)
            }))
        })
      }
    }
  },
  data: { tiles: [] },
  methods: {
    handleTap(event) {
      const photo = this.data.tiles[event.currentTarget.dataset.index]
      if (!photo || this.data.disabled) return
      if (this.data.editable) {
        this.triggerEvent("choose", { angle: photo.angle })
      } else if (photo.url) {
        this.triggerEvent("preview", { url: photo.url, urls: this.data.tiles.map(item => item.url).filter(Boolean) })
      }
    },
    handleRetry(event) {
      const photo = this.data.tiles[event.currentTarget.dataset.index]
      if (!this.data.disabled && this.data.editable && photo && photo.pending && photo.url) {
        this.triggerEvent("retry", { angle: photo.angle })
      }
    },
    handleImageError(event) {
      const { index, url } = event.currentTarget.dataset
      const tile = this.data.tiles[index]
      if (tile && tile.url === url) this.setData({ [`tiles[${index}].failed`]: true })
    }
  }
})
