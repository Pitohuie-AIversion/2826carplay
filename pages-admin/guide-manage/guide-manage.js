const { themedPage } = require("../../shared/core/appearance")
const { requirePagePermission, cancelPagePermissionCheck } = require("../../shared/services/pageAuth")
const { activatePageNativeActions, beginPageNativeAction, cancelPageNativeActions, isPageNativeActionActive, isPageCurrent } = require("../../shared/core/pageNativeAction")
const { setUnsavedChanges, syncUnsavedChanges, disposeUnsavedChanges } = require("../../shared/core/unsavedChanges")
const { callCloud } = require("../index")

const types = { route: "自驾路线", guide: "用车攻略", vehicle_advice: "选车建议", handover_guide: "交接指南", vehicle_tip: "用车贴士" }
const scenarios = { weekend_trip: "周末出游", business_reception: "商务接待", group_travel: "多人出行", ev_experience: "新能源体验", handover_tips: "交接须知" }
const statuses = { draft: "草稿", published: "已发布", archived: "已下架" }
const fields = [
  { key: "title", label: "标题", max: 100 }, { key: "slug", label: "链接标识（英文、数字、下划线或短横线）", max: 64 },
  { key: "summary", label: "摘要", max: 300 }, { key: "body", label: "正文", max: 20000 },
  { key: "shareTitle", label: "分享标题（选填）", max: 100 }, { key: "tags", label: "标签（每行一个，选填）", max: 619 },
  { key: "vehicleIds", label: "关联车辆 ID（每行一个，选填）", max: 1299 }
]
function formFrom(guide = {}) {
  const form = { contentType: guide.contentType || "guide", scenario: guide.scenario || "weekend_trip" }
  for (const { key } of fields) form[key] = Array.isArray(guide[key]) ? guide[key].join("\n") : guide[key] || ""
  return form
}
function lines(value) { return value.split(/\r?\n/).map(x => x.trim()).filter(Boolean) }

Page(themedPage({
  data: { pageAuthorized: false, mode: "list", list: [], nextCursor: "", busy: false, error: "", form: formFrom(), fields,
    id: "", status: "draft", revision: 0, dirty: false, statuses, types, scenarios, typeLabels: Object.values(types), scenarioLabels: Object.values(scenarios) },

  onLoad() {
    activatePageNativeActions(this)
    requirePagePermission(this, { required: "canManageRoles", onAuthorized: () => this.fetchList() })
  },
  onHide() { this._hidden = true; this._confirmation = null },
  onShow() {
    this._hidden = false
    syncUnsavedChanges(this)
    const finish = this._resume
    this._resume = null
    if (finish) finish()
  },
  onUnload() {
    cancelPagePermissionCheck(this)
    cancelPageNativeActions(this)
    disposeUnsavedChanges(this)
    this._resume = this._confirmation = null
  },
  ready() { return this.data.pageAuthorized && !this.data.busy && !this._confirmation && !this._hidden && !this._nativeActionsUnloaded },
  async request(input, accept) {
    if (!this.ready()) return
    const token = beginPageNativeAction(this)
    this.setData({ busy: true, error: "" })
    const reply = await callCloud("contentGuideManage", input, { pageContext: this, action: token })
    if (!isPageNativeActionActive(this, token)) return
    const finish = () => {
      this.setData({ busy: false })
      if (!reply.ok || !reply.data || reply.data.ok !== true) {
        const invalid = reply.raw && reply.raw.result && reply.raw.result.details
        this.setData({ error: (reply.message || "内容请求失败，请重试") + (invalid && Array.isArray(invalid.fields) ? `：${invalid.fields.join('、')}` : "") })
        return
      }
      accept(reply.data)
    }
    if (this._hidden || !isPageCurrent(this)) this._resume = finish
    else finish()
  },
  fetchList(append = false) {
    const cursor = append === true ? this.data.nextCursor : ""
    return this.request({ action: "list", cursor }, result => {
      if (!Array.isArray(result.list) || typeof result.nextCursor !== "string") return this.setData({ error: "攻略列表返回格式异常，请重试" })
      this.setData({ list: (cursor ? this.data.list : []).concat(result.list), nextCursor: result.nextCursor })
    })
  },
  handleMore() { if (this.data.nextCursor) return this.fetchList(true) },
  edit(guide = {}) {
    const form = formFrom(guide)
    this.setData({ mode: "edit", id: guide._id || "", revision: guide.revision || 0, status: guide.status || "draft", form,
      typeIndex: Object.keys(types).indexOf(form.contentType), scenarioIndex: Object.keys(scenarios).indexOf(form.scenario), dirty: false, error: "" })
    setUnsavedChanges(this, false)
  },
  handleNew() { if (this.ready() && this.data.mode === "list") this.edit() },
  handleOpen(e) {
    const id = e.currentTarget.dataset.id
    return this.request({ action: "get", id }, result => {
      if (!result.guide || result.guide._id !== id || !Number.isInteger(result.guide.revision)) return this.setData({ error: "攻略返回格式异常，请重试" })
      this.edit(result.guide)
    })
  },
  change(field, value) {
    if (!this.ready() || this.data.mode !== "edit" || value === this.data.form[field]) return
    this.setData({ form: { ...this.data.form, [field]: value }, dirty: true,
      ...(field === "contentType" ? { typeIndex: Object.keys(types).indexOf(value) } : {}),
      ...(field === "scenario" ? { scenarioIndex: Object.keys(scenarios).indexOf(value) } : {}) })
    setUnsavedChanges(this, true)
  },
  handleField(e) {
    const field = e.currentTarget.dataset.field
    if (fields.some(item => item.key === field)) this.change(field, e.detail.value)
  },
  handleSelect(e) {
    const field = e.currentTarget.dataset.field
    const choices = field === "contentType" ? types : field === "scenario" ? scenarios : null
    const value = choices && Object.keys(choices)[Number(e.detail.value)]
    if (value) this.change(field, value)
  },
  confirm(content, confirmText, accept) {
    if (!this.ready()) return
    const token = beginPageNativeAction(this, { requireCurrent: true })
    this._confirmation = token
    const release = () => {
      if (this._confirmation !== token) return false
      this._confirmation = null
      return true
    }
    const fail = () => {
      if (release() && isPageNativeActionActive(this, token)) this.setData({ error: "确认框未打开，请重试" })
    }
    try {
      wx.showModal({
        title: "请确认", content,
        confirmText: confirmText,
        confirmColor: confirmText === "发布" ? "#528fff" : "#d46868",
        success: res => { if (release() && res.confirm && isPageNativeActionActive(this, token)) accept() },
        fail
      })
    } catch {
      fail()
    }
  },
  returnToList() {
    setUnsavedChanges(this, false)
    this.setData({ mode: "list", dirty: false, list: [], nextCursor: "", error: "" })
    return this.fetchList()
  },
  handleBack() {
    if (!this.ready()) return
    if (this.data.mode === "preview") return this.setData({ mode: "edit" })
    if (this.data.dirty) return this.confirm("放弃尚未保存的修改？", "放弃修改", () => this.returnToList())
    return this.returnToList()
  },
  handlePreview() { if (this.ready() && this.data.mode === "edit") this.setData({ mode: "preview" }) },
  write(action, guide) {
    const { id, revision, status } = this.data
    return this.request({ action, ...(id ? { id, expectedRevision: revision, expectedStatus: status } : {}), ...(guide ? { guide } : {}) }, result => {
      if (!result.id || (id && result.id !== id)) return this.setData({ error: "未取得写入回执，请返回列表核对" })
      wx.showToast({ title: "内容已更新", icon: "success" })
      this.returnToList()
    })
  },
  handleSave() {
    if (!this.ready() || this.data.mode !== "edit") return
    const { form, id, status } = this.data
    const guide = { ...form, tags: lines(form.tags), vehicleIds: lines(form.vehicleIds) }
    if (!guide.title.trim() || !guide.body.trim() || !guide.summary.trim() || !/^[A-Za-z0-9_-]{1,64}$/.test(guide.slug)) return this.setData({ error: "请填写标题、摘要、正文及有效链接标识" })
    if ([guide.tags, guide.vehicleIds].some(x => x.length > 20) || guide.tags.some(x => x.length > 30) || guide.vehicleIds.some(x => !/^[A-Za-z0-9_-]{1,64}$/.test(x))) return this.setData({ error: "标签和车辆各限20项；标签限30字，车辆 ID 格式须有效" })
    const save = () => this.write(id ? "update" : "create", guide)
    return status === "published" ? this.confirm("保存后立即替换访客看到的已发布攻略。确认覆盖线上内容？", "覆盖保存", save) : save()
  },
  handleStatus(e) {
    const action = e.currentTarget.dataset.action
    if (!this.ready() || this.data.mode !== "edit" || !this.data.id || this.data.dirty || !["publish", "archive"].includes(action)) return
    this.confirm(action === "publish" ? "发布已保存的攻略？访客将可以阅读。" : "下架后访客将无法阅读此攻略。确认下架？", action === "publish" ? "发布" : "下架", () => this.write(action))
  }
}))
