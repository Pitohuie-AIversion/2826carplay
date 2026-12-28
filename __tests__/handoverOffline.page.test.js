const copy = value => value === undefined ? value : JSON.parse(JSON.stringify(value))
const input = (field, value) => ({ currentTarget: { dataset: { field } }, detail: { value } })
const tap = angle => ({ detail: { angle } })
const stage = { currentTarget: { dataset: { stage: "return" } } }
const angles = ["front", "rear", "left", "right"]
const cloudId = (name, type = "pickup") => `cloud://env/handover-images/b1/${type}/${name}.jpg`

// Each mount reloads the real page and chunk uploader from a clean JS runtime.
// Only saved files and storage survive the simulated process death.
function device() {
  const storage = new Map()
  const files = new Set()
  const fs = {
    copyFile: jest.fn(({ destPath, success }) => { files.add(destPath); success() }),
    unlink: jest.fn(({ filePath }) => files.delete(filePath)),
    stat: jest.fn(({ success }) => success({ stats: { size: 3 } })),
    readFile: jest.fn(({ success }) => success({ data: "AAAA" })),
    accessSync: path => { if (!files.has(path)) throw new Error("missing file") }
  }
  const mount = ({ id = "b1", env = "env", status = "confirmed", version = 0, authorized = true, begin } = {}) => {
    jest.resetModules()
    const completions = []
    const submits = []
    const cleanups = []
    const app = { globalData: { cloudEnvId: env } }
    let definition
    global.Page = value => { definition = value }
    global.getApp = () => app
    global.wx = {
      env: { USER_DATA_PATH: "wxfile://usr" },
      showToast: jest.fn(), showModal: jest.fn(),
      chooseMedia: jest.fn(({ success }) => success({ tempFiles: [{ tempFilePath: "wxfile://tmp/camera.jpg", size: 3 }] })),
      getFileSystemManager: () => fs,
      getStorageSync: key => copy(storage.get(key)),
      setStorageSync: (key, value) => storage.set(key, copy(value)),
      removeStorageSync: key => storage.delete(key),
      getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
      cloud: {
        callFunction: jest.fn(request => {
          const { name, data, success } = request
          if (name === "getMyPermissions") success({ result: { ok: true, canManageBookings: authorized } })
          if (name === "bookingDetail") success({ result: {
            ok: true, detail: { id, status, latestPickupHandoverVersion: version, pickupHandoverConfirmedAt: "2026-01-01" }
          } })
          if (name === "bookingHandover") (data.action === "submit" ? submits : cleanups).push(request)
          if (name !== "adminImageUpload") return
          if (data.action === "begin") {
            const session = { ok: true, uploadId: data.requestId, chunkCount: 1, chunkSize: 3 }
            success({ result: begin ? begin(session) : session })
          }
          if (data.action === "chunk") success({ result: { ok: true } })
          if (data.action === "complete") completions.push(request)
        })
      }
    }
    require("../pages-admin/booking-manage-detail/booking-manage-detail")
    const page = { ...definition, data: copy(definition.data) }
    global.getCurrentPages = () => [page]
    page.setData = jest.fn(patch => {
      for (const [key, value] of Object.entries(patch)) {
        const fields = key.replace(/\[(\d+)\]/g, ".$1").split(".")
        const last = fields.pop()
        const target = fields.reduce((current, field) => current[field], page.data)
        target[last] = value
      }
    })
    page.onLoad({ id })
    const fill = () => {
      page.handleHandoverInput(input("damageNote", "无已知损伤"))
      page.handleHandoverInput(input("mileageKm", "125"))
      page.handleHandoverInput(input("energyLevelPercent", "0"))
      page.handleHandoverEnergyType({ detail: { value: 1 } })
    }
    const finish = (index, fileID) => completions[index].success({ result: { ok: true, fileID } })
    const captureAll = () => {
      fill()
      angles.forEach((angle, index) => {
        page.handleChooseHandoverPhoto(tap(angle))
        finish(index, cloudId(angle))
      })
    }
    return { page, completions, submits, cleanups, app, fill, finish, captureAll }
  }
  return { storage, files, mount, fs, record: () => storage.get("handover:draft:v1:env:b1") }
}

describe("交接本机草稿、后台切回和补传", () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => {
    jest.clearAllTimers()
    jest.useRealTimers()
    delete global.Page
    delete global.wx
    delete global.getCurrentPages
    delete global.getApp
  })

  test("还车断网重启后保留第一张和文字，仅补传失败的一张", () => {
    const d = device()
    const first = d.mount()
    first.page.handleHandoverStageChange(stage)
    first.fill()
    first.page.handleChooseHandoverPhoto(tap("front"))
    first.finish(0, cloudId("front", "return"))
    expect(d.record().form.photos[0].fileId).toBe(cloudId("front", "return"))
    first.page.handleChooseHandoverPhoto(tap("rear"))
    expect(d.record().form.photos[1].pending).toBe(true)
    first.completions[1].fail({ errMsg: "offline" })
    first.page.onUnload()
    expect(first.cleanups).toHaveLength(0)
    expect(require("../shared/core/networkStatus").getNetworkState().listenerCount).toBe(0)
    expect(jest.getTimerCount()).toBe(0)
    const next = d.mount()
    expect(next.page.data.handoverStage).toBe("return")
    expect(next.page.data.handoverForm).toMatchObject({ mileageKm: "125", energyType: "electric", energyLevelPercent: "0", damageNote: "无已知损伤" })
    expect(wx.chooseMedia).not.toHaveBeenCalled()
    expect(next.completions).toHaveLength(1)
    expect(d.fs.stat.mock.calls.at(-1)[0].path).toBe(d.record().form.photos[1].url)
    next.finish(0, cloudId("rear", "return"))
    expect(d.record().form.photos.map(item => item.fileId)).toEqual([cloudId("front", "return"), cloudId("rear", "return"), "", ""])
    next.page.onUnload()
  })

  test("后台上传完成先持久化，回到栈顶才更新视图", () => {
    const d = device()
    const editor = d.mount()
    editor.page.handleChooseHandoverPhoto(tap("left"))
    editor.page.flushStateNow()
    editor.app.globalData.nativeActionAppVisible = false
    editor.page.onHide()
    editor.page.setData.mockClear()
    editor.finish(0, cloudId("left"))
    expect(editor.page.setData).not.toHaveBeenCalled()
    expect(wx.showToast).not.toHaveBeenCalled()
    expect(editor.cleanups).toHaveLength(0)
    expect(d.record().form.photos[2].fileId).toBe(cloudId("left"))
    expect(editor.page.data.handoverForm.photos[2].fileId).toBe("")
    editor.app.globalData.nativeActionAppVisible = true
    editor.page.onShow()
    expect(editor.page.data.handoverForm.photos[2].fileId).toBe(cloudId("left"))
    expect(editor.completions).toHaveLength(1)
    editor.page.onUnload()
  })

  test("云端已完成但收到回执前进程被杀，重启使用原请求号直接取得文件，不重复发送照片", () => {
    const d = device()
    const first = d.mount()
    first.page.handleChooseHandoverPhoto(tap("front"))
    const requestId = first.completions[0].data.uploadId
    expect(d.record().form.photos[0].uploadRequestId).toBe(requestId)
    // A process kill does not deliver onUnload or the original complete reply.
    jest.clearAllTimers()
    d.fs.readFile.mockClear()
    const begin = jest.fn(session => session.uploadId === requestId ? { ...session, fileID: cloudId("front") } : session)
    const next = d.mount({ begin })
    expect(begin).toHaveBeenCalledTimes(1)
    expect(d.fs.readFile).not.toHaveBeenCalled()
    expect(next.completions).toHaveLength(0)
    expect(wx.chooseMedia).not.toHaveBeenCalled()
    expect(d.record().form.photos[0]).toMatchObject({ pending: false, fileId: cloudId("front"), uploadRequestId: "" })
    next.page.onUnload()
  })

  test("重启发现会话已中止时仅重建一次，仍失败则保留同一张照片待重试", () => {
    const d = device()
    const first = d.mount()
    first.page.handleChooseHandoverPhoto(tap("rear"))
    const { uploadRequestId, url } = d.record().form.photos[1]
    first.page.onUnload()
    const begin = jest.fn(() => ({ ok: false, code: "UPLOAD_EXPIRED" }))
    const next = d.mount({ begin })
    expect(begin).toHaveBeenCalledTimes(2)
    expect(begin.mock.calls[0][0].uploadId).toBe(uploadRequestId)
    expect(begin.mock.calls[1][0].uploadId).not.toBe(uploadRequestId)
    expect(d.record().form.photos[1]).toMatchObject({ url, pending: true, uploadRequestId: "" })
    expect(next.page.data.handoverLoading).toBe(false)
    expect(wx.chooseMedia).not.toHaveBeenCalled()
    next.page.onUnload()
    expect(jest.getTimerCount()).toBe(0)
  })

  test.each(["断网", "超时", "离页"])("complete 回执因%s丢失，复用请求号取回文件，不再次发送照片", reason => {
    const d = device()
    const first = d.mount()
    first.page.handleChooseHandoverPhoto(tap("front"))
    const requestId = first.completions[0].data.uploadId
    if (reason === "断网") first.completions[0].fail({ errMsg: "offline" })
    if (reason === "超时") jest.advanceTimersByTime(65000)
    first.page.onUnload()
    first.finish(0, cloudId("front"))
    expect(first.cleanups).toHaveLength(0)
    expect(wx.cloud.callFunction.mock.calls.some(([rpc]) => rpc.data && rpc.data.action === "abort")).toBe(false)
    expect(d.record().form.photos[0]).toMatchObject({ pending: true, uploadRequestId: requestId })
    expect(jest.getTimerCount()).toBe(0)
    d.fs.readFile.mockClear()
    const next = d.mount({ begin: session => session.uploadId === requestId ? { ...session, fileID: cloudId("front") } : session })
    expect(next.completions).toHaveLength(0)
    expect(d.fs.readFile).not.toHaveBeenCalled()
    expect(wx.cloud.callFunction.mock.calls.some(([rpc]) => rpc.data && rpc.data.action === "chunk")).toBe(false)
    expect(d.record().form.photos[0]).toMatchObject({ pending: false, fileId: cloudId("front"), uploadRequestId: "" })
    next.page.onUnload()
  })

  test.each(["后台", "返回后"])("补传第一张在%s完成时，必须等待最新详情才可发送下一张", timing => {
    const d = device()
    const editor = d.mount()
    const { page, app } = editor
    for (const [index, angle] of ["front", "rear"].entries()) {
      page.handleChooseHandoverPhoto(tap(angle))
      editor.completions[index].fail({ errMsg: "offline" })
    }
    require("../shared/core/networkStatus").notifyNetworkReconnectForTest()
    expect(editor.completions).toHaveLength(3)
    app.globalData.nativeActionAppVisible = false
    page.onHide()
    let check
    wx.cloud.callFunction.mockImplementationOnce(request => { check = request })
    if (timing === "后台") editor.finish(2, cloudId("front"))
    app.globalData.nativeActionAppVisible = true
    page.onShow()
    if (timing === "返回后") editor.finish(2, cloudId("front"))
    expect(check.name).toBe("bookingDetail")
    expect(editor.completions).toHaveLength(3)
    check.success({ result: { ok: true, detail: { id: "b1", status: "confirmed", latestPickupHandoverVersion: 1 } } })
    expect(editor.completions).toHaveLength(3)
    expect(d.record().form.photos[0].fileId).toBe(cloudId("front"))
    expect(d.record().form.photos[1].pending).toBe(true)
    page.onUnload()
  })

  test("返回后权限已撤销，清除敏感展示、停止重试，晚到的旧回执不能复原页面", () => {
    const d = device()
    const editor = d.mount()
    const { page } = editor
    editor.captureAll()
    page.handleRemarkInput({ detail: { value: "未保存备注" } })
    page.handleChooseHandoverPhoto(tap("front"))
    editor.completions[4].fail({ errMsg: "offline" })
    page.onHide()
    const requests = []
    wx.cloud.callFunction.mockImplementation(request => requests.push(request))
    page.onShow()
    page.onHide()
    page.onShow()
    expect(requests.map(item => item.name)).toEqual(["bookingDetail", "bookingDetail"])
    requests[1].success({ result: { ok: false, code: "FORBIDDEN" } })
    requests[0].success({ result: { ok: true, detail: { id: "b1", status: "confirmed" } } })
    expect(page.data).toMatchObject({ accessRevoked: true, pageAuthorized: false, id: "", handoverHistory: [], conflicts: [], quoteHistory: [] })
    expect(page.data.booking).toEqual({})
    expect(page.data.handoverForm.photos.every(photo => !photo.url && !photo.fileId)).toBe(true)
    expect(d.record().form.photos[1].fileId).toBe(cloudId("rear"))
    page.onShow()
    require("../shared/core/networkStatus").notifyNetworkReconnectForTest()
    page.handleRetryHandoverPhoto(tap("front"))
    expect(requests).toHaveLength(2)
    page.onUnload()
    expect(jest.getTimerCount()).toBe(0)
  })

  test.each([false, true])("未保存报价和备注不阻止前台校验且保留写入基线，草稿过期=%s", stale => {
    const d = device()
    const editor = d.mount()
    const { page } = editor
    page.handleChooseHandoverPhoto(tap("left"))
    editor.completions[0].fail({ errMsg: "offline" })
    page.handleRemarkInput({ detail: { value: "新的备注" } })
    page.handleQuoteInput(input("customerNote", "新报价"))
    page.onHide()
    if (stale) jest.advanceTimersByTime(86400000)
    wx.cloud.callFunction.mockImplementationOnce(({ success }) => success({ result: {
      ok: true, detail: { id: "b1", status: "confirmed", adminRemark: "他人修改", latestQuoteVersion: 3 },
      quoteDraft: { id: "another", revision: 4 }
    } }))
    page.onShow()
    require("../shared/core/networkStatus").notifyNetworkReconnectForTest()
    expect(page.data.booking.adminRemarkDraft).toBe("新的备注")
    expect(page.data.booking.adminRemark).toBe("")
    expect(page.data.remarkDirty).toBe(true)
    expect(page.data.quoteDirty).toBe(true)
    expect(page.buildQuotePayload("saveDraft")).toMatchObject({ expectedQuoteVersion: 0, expectedDraftRevision: 0, customerNote: "新报价" })
    expect(editor.completions).toHaveLength(stale ? 1 : 2)
    if (stale) {
      expect(d.record()).toBeUndefined()
      expect(d.files.size).toBe(0)
      expect(page.data.handoverDraftWarning).toContain("24 小时")
    } else {
      editor.finish(1, cloudId("left"))
      expect(d.record().form.photos[2].fileId).toBe(cloudId("left"))
    }
    page.onUnload()
  })

  test.each([false, true])("上传被拒后重新核对权限且不循环重试，权限仍有效=%s", allowed => {
    const d = device()
    const editor = d.mount()
    editor.fill()
    editor.page.handleChooseHandoverPhoto(tap("front"))
    editor.finish(0, cloudId("front"))
    editor.page.handleChooseHandoverPhoto(tap("rear"))
    editor.app.globalData.nativeActionAppVisible = false
    editor.page.onHide()
    wx.cloud.callFunction.mockClear()
    editor.completions[1].success({ result: { ok: false, code: "FORBIDDEN" } })
    expect(wx.cloud.callFunction.mock.calls.filter(([rpc]) => rpc.name === "bookingDetail")).toHaveLength(0)
    if (!allowed) wx.cloud.callFunction.mockImplementationOnce(({ success }) => success({ result: { ok: false, code: "FORBIDDEN" } }))
    editor.app.globalData.nativeActionAppVisible = true
    editor.page.onShow()
    expect(wx.cloud.callFunction.mock.calls.filter(([rpc]) => rpc.name === "bookingDetail")).toHaveLength(1)
    expect(editor.page.data.pageAuthorized).toBe(allowed)
    expect(editor.page.data.handoverForm.mileageKm).toBe(allowed ? "125" : "")
    expect(d.record().form.photos[0].fileId).toBe(cloudId("front"))
    expect(d.record().form.photos[1].pending).toBe(true)
    expect(editor.completions).toHaveLength(2)
    editor.page.onUnload()
  })

  test("权限撤销立即停止正在上传的任务，迟到成功不可回填或删除可恢复的文件", () => {
    const d = device()
    const editor = d.mount()
    editor.fill()
    editor.page.handleChooseHandoverPhoto(tap("rear"))
    const requestId = editor.completions[0].data.uploadId
    editor.page.revokeBookingAccess()
    expect(editor.page._handoverUploadTask).toBeNull()
    expect(jest.getTimerCount()).toBe(0)
    editor.page.setData.mockClear()
    editor.finish(0, cloudId("rear"))
    expect(editor.page.setData).not.toHaveBeenCalled()
    expect(editor.cleanups).toHaveLength(0)
    expect(d.record().form.photos[1]).toMatchObject({ pending: true, uploadRequestId: requestId })
    expect(editor.page.data.handoverForm.photos[1].url).toBe("")
    editor.page.onUnload()
  })

  test("别的页面已清理过期副本，旧编辑器回到前台不会复活或上传失效草稿", () => {
    const d = device()
    const editor = d.mount()
    editor.page.handleChooseHandoverPhoto(tap("left"))
    editor.completions[0].fail({ errMsg: "offline" })
    editor.page.onHide()
    jest.advanceTimersByTime(86400000)
    require("../pages-admin/booking-manage-detail/handoverDraft").pruneDrafts()
    expect(d.files.size).toBe(0)
    editor.page.onShow()
    expect(editor.completions).toHaveLength(1)
    expect(editor.page.data.handoverDraftSaved).toBe(false)
    expect(d.record()).toBeUndefined()
    editor.page.onUnload()
  })

  test("后台恢复网络时不上传，返回后重新读取详情才补传未完成的角度", () => {
    const d = device()
    const editor = d.mount()
    editor.page.handleChooseHandoverPhoto(tap("left"))
    editor.finish(0, cloudId("left"))
    editor.page.handleChooseHandoverPhoto(tap("right"))
    editor.completions[1].fail({ errMsg: "offline" })
    editor.app.globalData.nativeActionAppVisible = false
    editor.page.onHide()
    require("../shared/core/networkStatus").notifyNetworkReconnectForTest()
    expect(editor.completions).toHaveLength(2)
    editor.app.globalData.nativeActionAppVisible = true
    editor.page.onShow()
    expect(editor.completions).toHaveLength(3)
    editor.finish(2, cloudId("right"))
    expect(d.record().form.photos.map(photo => photo.fileId)).toEqual(["", "", cloudId("left"), cloudId("right")])
    expect(wx.chooseMedia).toHaveBeenCalledTimes(2)
    editor.page.onUnload()
  })

  test("未退出页面的草稿满 24 小时后回前台，没有补传或残留表单和照片", () => {
    const d = device()
    const editor = d.mount()
    editor.fill()
    editor.page.handleChooseHandoverPhoto(tap("rear"))
    editor.completions[0].fail({ errMsg: "offline" })
    editor.page.onHide()
    jest.advanceTimersByTime(86400000)
    editor.page.onShow()
    expect(editor.completions).toHaveLength(1)
    expect(d.record()).toBeUndefined()
    expect(d.files.size).toBe(0)
    expect(editor.page.data.handoverForm.mileageKm).toBe("")
    expect(editor.page.data.handoverDraftSaved).toBe(false)
    expect(editor.page.data.handoverDraftWarning).toContain("24 小时")
    editor.page.onUnload()
  })

  test("本机文件空间不足时只保存云文件标识，失败后本次仍可用临时图重试", () => {
    const d = device()
    d.fs.copyFile.mockImplementation(({ fail }) => fail())
    const editor = d.mount()
    editor.page.handleChooseHandoverPhoto(tap("left"))
    editor.completions[0].fail({ errMsg: "offline" })
    expect(editor.page.data.handoverDraftWarning).toContain("无法保存到本机")
    expect(JSON.stringify(d.record())).not.toContain("wxfile://tmp")
    editor.page.handleRetryHandoverPhoto(tap("left"))
    editor.finish(1, cloudId("left"))
    expect(d.record().form.photos[2]).toMatchObject({ fileId: cloudId("left"), url: "", pending: false })
    expect(wx.chooseMedia).toHaveBeenCalledTimes(1)
    editor.page.onUnload()
  })

  test("离页后旧提交的成功回执不能清理新草稿", () => {
    const d = device()
    const first = d.mount()
    first.captureAll()
    first.page.handleSubmitHandover()
    first.page.onUnload()
    const next = d.mount()
    next.page.handleHandoverInput(input("additionalNote", "更新后重新核对"))
    first.submits[0].success({ result: { ok: true } })
    expect(d.record().form.additionalNote).toBe("更新后重新核对")
    expect(d.files.size).toBe(4)
    next.page.onUnload()
  })

  test("存储配额不足时不恢复旧版本，放弃时清理已复制的图片", () => {
    const d = device()
    const editor = d.mount()
    editor.captureAll()
    wx.setStorageSync = () => { throw new Error("quota") }
    editor.page.handleHandoverInput(input("mileageKm", "126"))
    expect(editor.page.data.handoverDraftSaved).toBe(false)
    expect(editor.page.data.handoverDraftWarning).toContain("本机草稿保存失败")
    expect(d.record()).toBeUndefined()
    editor.page.handleHandoverStageChange(stage)
    wx.showModal.mock.calls[0][0].success({ confirm: true })
    expect(d.files.size).toBe(0)
    editor.page.onUnload()
  })

  test("重连串行补传，重复通知不重入，已完成的角度不可重传", () => {
    const d = device()
    const editor = d.mount()
    for (const [index, angle] of ["right", "left"].entries()) {
      editor.page.handleChooseHandoverPhoto(tap(angle))
      editor.completions[index].fail({ errMsg: "offline" })
    }
    const { notifyNetworkReconnectForTest } = require("../shared/core/networkStatus")
    notifyNetworkReconnectForTest()
    notifyNetworkReconnectForTest()
    expect(editor.completions).toHaveLength(3)
    editor.finish(2, cloudId("left"))
    editor.finish(3, cloudId("right"))
    editor.page.handleRetryHandoverPhoto(tap("left"))
    expect(editor.completions).toHaveLength(4)
    expect(wx.chooseMedia).toHaveBeenCalledTimes(2)
    editor.page.onUnload()
  })

  test("重启保留提交请求号和旧版本，幂等成功只清除本机副本", () => {
    const d = device()
    const first = d.mount({ version: 3 })
    first.captureAll()
    first.page.handleSubmitHandover()
    first.page.onUnload()
    const next = d.mount({ version: 4 })
    next.page.handleSubmitHandover()
    expect(next.submits[0].data.expectedVersion).toBe(3)
    expect(next.submits[0].data).toEqual(first.submits[0].data)
    expect(JSON.stringify(next.submits[0].data)).not.toContain("wxfile:")
    next.submits[0].success({ result: { ok: true, duplicate: true } })
    expect(d.record()).toBeUndefined()
    expect(d.files.size).toBe(0)
    expect(next.cleanups).toHaveLength(0)
    next.page.onUnload()
  })

  test("云端孤儿清理冲突仅重传已删除的一张，重试前禁止提交", () => {
    const d = device()
    const editor = d.mount()
    editor.captureAll()
    editor.page.handleSubmitHandover()
    editor.submits[0].success({ result: { ok: false, code: "IMAGE_DELETION_CONFLICT", details: { retryAngles: ["rear"] } } })
    expect(d.record().form.photos[1].pending).toBe(true)
    editor.page.handleSubmitHandover()
    expect(editor.submits).toHaveLength(1)
    editor.page.handleRetryHandoverPhoto(tap("rear"))
    editor.finish(4, cloudId("newrear"))
    expect(wx.chooseMedia).toHaveBeenCalledTimes(4)
    editor.page.handleSubmitHandover()
    expect(editor.submits[1].data.photos.map(photo => photo.fileId)).toEqual(["front", "newrear", "left", "right"].map(name => cloudId(name)))
    editor.page.onUnload()
  })

  test("未授权、不同预约、不同环境均不能恢复，超期移除本机草稿及副本", () => {
    const d = device()
    const first = d.mount()
    first.captureAll()
    first.page.onUnload()
    for (const options of [{ authorized: false }, { id: "other" }, { env: "other" }]) {
      const { page } = d.mount(options)
      expect(page.data.handoverDraftRestored).toBe(false)
      page.onUnload()
    }
    expect(d.files.size).toBe(4)
    jest.advanceTimersByTime(86400001)
    const { page } = d.mount()
    expect(page.data.handoverDraftRestored).toBe(false)
    expect(d.files.size).toBe(0)
    expect(d.record()).toBeUndefined()
    page.onUnload()
  })

  test("放弃切换会清理本地照片和云端未挂载文件，忽略伪造的跨预约路径", () => {
    const d = device()
    const first = d.mount()
    first.captureAll()
    first.page.onUnload()
    Object.assign(d.record().form.photos[0], { fileId: "cloud://env/handover-images/other/pickup/front.jpg", url: "wxfile://usr/other.jpg", pending: true })
    const next = d.mount()
    expect(next.completions).toHaveLength(0)
    expect(next.page.data.handoverForm.photos[0]).toMatchObject({ url: "", fileId: "", pending: true })
    next.page.handleHandoverStageChange(stage)
    wx.showModal.mock.calls[0][0].success({ confirm: true })
    expect(next.cleanups[0].data.fileList).toEqual(["rear", "left", "right"].map(name => cloudId(name)))
    expect(d.fs.unlink.mock.calls.every(([item]) => item.filePath.startsWith("wxfile://usr/handover_b1_pickup_"))).toBe(true)
    expect(d.record()).toBeUndefined()
    next.page.onUnload()
  })
})

test("交接网格仅在编辑模式允许拍摄和单张重试，历史只允许预览", () => {
  let component
  global.Component = definition => { component = definition }
  try { require("../components/handover-photo-grid/handover-photo-grid") } finally { delete global.Component }
  expect(component.options.styleIsolation).toBe("apply-shared")
  const grid = {
    ...component.methods, data: { editable: true }, triggerEvent: jest.fn(),
    setData(patch) { Object.assign(this.data, patch) }
  }
  component.properties.photos.observer.call(grid, [
    { angle: "left", pending: true, url: "/photo" },
    { angle: "front", fileId: "private", url: "/uploaded" },
    { angle: "invalid" }
  ])
  expect(grid.data.tiles).toHaveLength(2)
  const event = index => ({ currentTarget: { dataset: { index } } })
  grid.handleRetry(event(1))
  grid.handleRetry(event(0))
  grid.handleTap(event(1))
  grid.data.editable = false
  grid.handleRetry(event(0))
  grid.handleTap(event(1))
  grid.data.disabled = true
  grid.handleTap(event(1))
  expect(grid.triggerEvent.mock.calls).toEqual([
    ["retry", { angle: "left" }], ["choose", { angle: "front" }],
    ["preview", { url: "/uploaded", urls: ["/photo", "/uploaded"] }]
  ])
})
