describe("攻略编辑页", () => {
  let page, requests, modal
  const existing = { _id: "g1", title: "原文", slug: "guide", body: "正文", summary: "摘要", status: "published", revision: 7, tags: ["周末"], vehicleIds: ["car-1"] }
  const field = (key, value) => ({ currentTarget: { dataset: { field: key } }, detail: { value } })
  beforeEach(() => {
    jest.resetModules()
    requests = []
    modal = undefined
    global.wx = { showToast: jest.fn(), showModal: opts => { modal = opts }, cloud: { callFunction: opts => requests.push(opts) } }
    global.Page = def => { page = { ...def, data: { ...def.data, pageAuthorized: true }, setData(patch) { Object.assign(this.data, patch) } } }
    global.getCurrentPages = () => [page]
    require("../pages-admin/guide-manage/guide-manage")
  })
  afterEach(() => { page.onUnload(); delete global.Page; delete global.wx; delete global.getCurrentPages })

  test("预览保留本地编辑，取消线上覆盖不发送请求，确认携带读时版本", async () => {
    page.edit(existing)
    page.handleField(field("title", "改稿"))
    page.handlePreview()
    expect(page.data.mode).toBe("preview")
    page.handleBack()
    page.handleStatus({ currentTarget: { dataset: { action: "archive" } } })
    expect(modal).toBeUndefined()
    page.handleSave()
    modal.success({ confirm: false })
    expect(requests).toHaveLength(0)
    page.handleSave()
    modal.success({ confirm: true })
    expect(requests[0].data).toMatchObject({ action: "update", expectedRevision: 7, expectedStatus: "published", guide: { title: "改稿", tags: ["周末"], vehicleIds: ["car-1"] } })
    requests[0].success({ result: { ok: false, code: "CONFLICT", message: "版本已改变" } })
    await Promise.resolve()
    expect(page.data).toMatchObject({ dirty: true, error: "版本已改变", form: { title: "改稿" } })
  })

  test.each(["throw", "fail"])("确认框 %s 后保留改稿，旧回调不能解锁重试弹窗", failure => {
    page.edit(existing)
    page.handleField(field("title", "待保存"))
    const showModal = wx.showModal = jest.fn(wx.showModal)
    let first
    showModal.mockImplementationOnce(opts => {
      first = opts
      if (failure === "throw") throw new Error("原生弹窗不可用")
    })
    page.handleSave()
    if (failure === "fail") first.fail()
    expect(page.data).toMatchObject({ mode: "edit", dirty: true, busy: false, error: "确认框未打开，请重试", form: { title: "待保存" } })
    page.handleSave()
    expect(showModal).toHaveBeenCalledTimes(2)
    const setData = jest.spyOn(page, "setData")
    first.fail()
    first.success({ confirm: true })
    page.handleSave()
    expect(setData).not.toHaveBeenCalled()
    expect(showModal).toHaveBeenCalledTimes(2)
    expect(requests).toHaveLength(0)
    modal.success({ confirm: true })
    expect(requests).toHaveLength(1)
    expect(requests[0].data).toMatchObject({ action: "update", expectedRevision: 7, guide: { title: "待保存" } })
  })

  test("栈顶变化时确认失败只解锁，不改写后台草稿或报错", () => {
    page.edit(existing)
    page.handleField(field("title", "待保存"))
    page.handleBack()
    global.getCurrentPages = () => [page, {}]
    modal.fail()
    expect(page.data).toMatchObject({ mode: "edit", dirty: true, error: "", form: { title: "待保存" } })
    global.getCurrentPages = () => [page]
    page.handleBack()
    modal.success({ confirm: true })
    expect(page.data.mode).toBe("list")
  })

  test("切后台后的确认不写入；隐藏期间的读稿回执只在返回后展示", async () => {
    page.edit(existing)
    page.handleStatus({ currentTarget: { dataset: { action: "archive" } } })
    page.onHide()
    modal.success({ confirm: true })
    expect(requests).toHaveLength(0)
    page.onShow()
    page.setData({ mode: "list" })
    const read = page.handleOpen({ currentTarget: { dataset: { id: "g1" } } })
    page.onHide()
    requests[0].success({ result: { ok: true, guide: existing } })
    await read
    expect(page.data.mode).toBe("list")
    page.onShow()
    expect(page.data).toMatchObject({ mode: "edit", busy: false, revision: 7 })
  })
})
