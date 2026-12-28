Component({
  options: { styleIsolation: "apply-shared" },
  properties: {
    cells: Array,
    priceMode: Boolean,
    selectable: Boolean
  },
  data: { weekdayLabels: ["日", "一", "二", "三", "四", "五", "六"] },
  methods: {
    selectDate(event) {
      const date = event.currentTarget.dataset.date
      if (date && (!this.data.priceMode || this.data.selectable)) this.triggerEvent("select", { date })
    }
  }
})
