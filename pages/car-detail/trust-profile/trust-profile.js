Component({
  options: { styleIsolation: "apply-shared" },
  properties: {
    archive: Object,
    vehicleYear: String,
    brandName: String,
    servicePhone: String,
    expanded: Boolean
  },
  methods: {
    toggle() { this.triggerEvent("toggle") },
    call() { this.triggerEvent("call") }
  }
})
