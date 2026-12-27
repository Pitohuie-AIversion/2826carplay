const fs = require("fs")
const path = require("path")

function loadPageDefinition(path) {
  jest.resetModules()
  let definition = null
  global.Page = jest.fn((input) => {
    definition = input
  })
  require(path)
  return definition
}

function createPage(definition) {
  const page = {
    ...definition,
    data: {
      ...definition.data
    }
  }
  page.setData = jest.fn((patch) => {
    page.data = {
      ...page.data,
      ...patch
    }
  })
  return page
}

describe("我的预约旅程状态", () => {
  test("预约合同离线可读，原件按原字节写入，失败可重试，收起或离页不弹窗", () => {
    const writeFile = jest.fn()
    global.wx = { env: { USER_DATA_PATH: "wxfile://usr" }, getFileSystemManager: () => ({ writeFile }), openDocument: jest.fn(), showToast: jest.fn() }
    const page = createPage(loadPageDefinition("../pages/booking/booking"))
    page.handlePreviewContract()
    expect(page.data.contractBlocks.some(block => block.text && block.text.includes("承租"))).toBe(true)
    const image = page.data.contractBlocks.find(block => block.image)
    expect(fs.existsSync(path.join(__dirname, "..", image.image))).toBe(true)
    expect(writeFile).not.toHaveBeenCalled()
    page.handleOpenContractOriginal()
    const asset = fs.readFileSync(path.join(__dirname, "../pages/booking/rental-contract.docx"))
    const write = writeFile.mock.calls[0][0]
    expect(write.encoding).toBe("base64")
    expect(Buffer.from(write.data, write.encoding).equals(asset)).toBe(true)
    write.fail()
    page.handleOpenContractOriginal()
    writeFile.mock.calls[1][0].success()
    expect(wx.openDocument).toHaveBeenCalledWith(expect.objectContaining({ filePath: write.filePath, fileType: "docx" }))
    wx.openDocument.mock.calls[0][0].fail()
    expect(wx.showToast).toHaveBeenCalledTimes(2)
    page.handleOpenContractOriginal()
    page.handlePreviewContract()
    page.handlePreviewContract()
    writeFile.mock.calls[2][0].success()
    page.handleOpenContractOriginal()
    page._nativeActionsUnloaded = true
    writeFile.mock.calls[3][0].success()
    writeFile.mock.calls[3][0].fail()
    expect(wx.openDocument).toHaveBeenCalledTimes(1)
    expect(wx.showToast).toHaveBeenCalledTimes(2)
  })

  test("详情返回后在缓存新鲜期内也刷新列表状态", () => {
    global.wx = { navigateTo: jest.fn() }
    const page = createPage(loadPageDefinition("../pages/bookings/bookings"))
    page.data.list = [{ id: "b1", status: "pending" }]
    page._lastBookingsLoadedAt = Date.now()
    page.loadList = jest.fn()
    page.handleViewDetail({ currentTarget: { dataset: { id: "b1" } } })
    page.onShow()
    expect(page.loadList).toHaveBeenCalledTimes(1)
  })

  test("列表预览事件不能清掉已加载详情的报价和真实网点", () => {
    let accept
    global.wx = { cloud: { callFunction: jest.fn() } }
    const page = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    page.getOpenerEventChannel = () => ({ on: (name, callback) => { accept = callback }, off: jest.fn() })
    page.onLoad({ id: "b1" })
    page.applyBooking({ id: "b1", status: "quoted", pickupLocation: "已核对取车点" }, { id: "q1", status: "sent" })
    accept({ booking: { id: "b1", status: "pending" } })
    expect(page.data.booking.status).toBe("quoted")
    expect(page.data.booking.pickupLocation).toBe("已核对取车点")
    expect(page.data.latestQuote.id).toBe("q1")
    page.onUnload()
  })
  afterEach(() => {
    jest.useRealTimers()
    delete global.Page
    delete global.wx
  })

  test.each([
    ["pending", "提交"], ["contacted", "联系"], ["quoted", "报价"],
    ["adjustment_requested", "调整中"], ["confirmed", "确认"],
    ["completed", "完成"], ["cancelled", "已取消"]
  ])("预约列表和详情对 %s 显示同一节点", (status, expected) => {
    const booking = { id: "b1", status, vehicleName: "演示车辆" }
    global.wx = { cloud: { callFunction: jest.fn(({ success }) => success({ result: { ok: true, list: [booking] } })) } }
    const page = createPage(loadPageDefinition("../pages/bookings/bookings"))
    page.loadList()
    const detail = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    detail.applyBooking(booking)
    const row = page.data.visibleList[0]
    expect(row.progressSteps).toEqual(detail.data.progressSteps)
    expect(row.progressSteps.filter(step => ["progress-current", "progress-cancelled"].includes(step.stateClass))
      .map(step => step.shortLabel)).toEqual([expected])
    expect(row.detailAction).toBe(status === "quoted" ? "核对报价" : "查看预约单")
    if (status === "confirmed") expect(row.progressSteps[4].stateClass).toBe("progress-upcoming")
    if (status === "cancelled") expect(row.progressSteps.some(step => step.stateClass === "progress-upcoming")).toBe(false)
  })

  test.each([
    ["2099-01-03", "2099-01-03", "1 天"],
    ["2099-12-30", "2100-01-01", "3 天"],
    ["2096-02-28", "2096-03-01", "3 天"],
    ["2099-02-29", "2099-03-01", ""],
    ["2099-04-02", "2099-04-01", ""],
    ["", "", ""]
  ])("预约列表、详情与出行凭证使用含首尾的租期 %s 到 %s", (startDate, endDate, expected) => {
    const booking = { id: "b1", status: "confirmed", startDate, endDate }
    global.wx = { cloud: { callFunction: jest.fn(({ success }) => success({ result: { ok: true, list: [booking] } })) } }
    const page = createPage(loadPageDefinition("../pages/bookings/bookings"))
    page.loadList()
    const detail = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    detail.applyBooking(booking)
    expect(page.data.visibleList[0].journeySpanText).toBe(expected || "待确认")
    expect(detail.data.journeySpanText).toBe(expected || "日期待确认")
    const wxml = fs.readFileSync(path.join(__dirname, "../pages/booking-detail/booking-detail.wxml"), "utf8")
    expect(wxml.match(/{{journeySpanText}}/g)).toHaveLength(2)
  })

  test("取消对话框指明具体行程，关闭不发请求，成功后立即移除旧报价操作", () => {
    const list = [
      { id: "a", vehicleName: "丰田", status: "confirmed", startDate: "2099-10-20", endDate: "2099-10-21" },
      { id: "b", vehicleName: "宝马", status: "quoted" }
    ]
    const callFunction = jest.fn().mockImplementationOnce(({ success }) => success({ result: { ok: true, list } }))
      .mockImplementationOnce(({ success }) => success({ result: { ok: true } }))
      .mockImplementationOnce(({ fail }) => fail({ errMsg: "offline" }))
    global.wx = { cloud: { callFunction }, showModal: jest.fn(), showToast: jest.fn() }
    const page = createPage(loadPageDefinition("../pages/bookings/bookings"))
    page.loadList()
    page.handleCancel({ currentTarget: { dataset: { id: "a" } } })
    const prompt = wx.showModal.mock.calls[0][0]
    expect(prompt.content).toContain("丰田")
    expect(prompt.content).toContain("2099-10-20 至 2099-10-21")
    expect(prompt.content).toContain("释放")
    expect(prompt.cancelText).toBe("保留预约")
    prompt.success({ confirm: false })
    expect(callFunction).toHaveBeenCalledTimes(1)
    page.handleCancel({ currentTarget: { dataset: { id: "b" } } })
    const quotePrompt = wx.showModal.mock.calls[1][0]
    expect(quotePrompt.content).not.toContain("释放")
    quotePrompt.success({ confirm: true })
    expect(page.data.loadFailed).toBe(true)
    expect(page.data.visibleList[1]).toMatchObject({ status: "cancelled", canCancel: false, detailAction: "查看预约单" })
    expect(page.data.visibleList[1].progressSteps.map(step => step.shortLabel)).toEqual(["已提交", "已取消"])
    expect(page.data.listSummary).toEqual({ ongoing: 1, cancelled: 1, completed: 0 })
    page.onUnload()
  })

  test("列表汇总进行中与已结束预约并生成下一步指引", () => {
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ success }) => {
          success({
            result: {
              ok: true,
              page: 0,
              hasMore: false,
              list: [
                { id: "pending-1", status: "pending", vehicleName: "粤A12345" },
                { id: "contacted-1", status: "contacted" },
                { id: "completed-1", status: "completed" },
                { id: "cancelled-1", status: "cancelled" }
              ]
            }
          })
        })
      }
    }
    const page = createPage(loadPageDefinition("../pages/bookings/bookings"))

    page.loadList()

    expect(page.data.listSummary).toEqual({
      ongoing: 2,
      completed: 1,
      cancelled: 1
    })
    expect(page.data.list.find((item) => item.id === "pending-1").statusGuidance).toMatchObject({
      title: "等待顾问联系",
      tone: "pending"
    })
    expect(page.data.list.find((item) => item.id === "pending-1")).toMatchObject({
      vehicleName: "预约车辆",
      vehicleReference: "车牌尾号 45"
    })
    expect(page.data.list.find((item) => item.id === "contacted-1").statusGuidance).toMatchObject({
      title: "正在确认行程",
      tone: "contacted"
    })
    expect(page.data.list.find((item) => item.id === "pending-1").journeyProgress).toMatchObject({
      stageText: "第 1 阶段 · 等待联系",
      width: "4%",
      stepOneClass: "journey-step-current"
    })
    expect(page.data.list.find((item) => item.id === "contacted-1").journeyProgress).toMatchObject({
      stageText: "第 2 阶段 · 行程确认",
      width: "50%",
      stepTwoClass: "journey-step-current"
    })
    expect(page.data.list.find((item) => item.id === "completed-1").journeyProgress).toMatchObject({
      stageText: "第 3 阶段 · 行程完成",
      width: "100%",
      stepThreeClass: "journey-step-current"
    })
    expect(page.data.list.find((item) => item.id === "cancelled-1").journeyProgress).toMatchObject({
      stageText: "流程已结束",
      stepTwoClass: "journey-step-upcoming",
      stepThreeClass: "journey-step-cancelled"
    })

    page.handleFilterTap({
      currentTarget: {
        dataset: {
          filter: "ongoing"
        }
      }
    })
    expect(page.data.visibleList.map((item) => item.id)).toEqual(["pending-1", "contacted-1"])
    expect(page.data.currentFilterLabel).toBe("进行中")

    page.handleFilterTap({
      currentTarget: {
        dataset: {
          filter: "cancelled"
        }
      }
    })
    expect(page.data.visibleList.map((item) => item.id)).toEqual(["cancelled-1"])
  })

  test("预约列表无响应时退出骨架屏并忽略迟到结果", () => {
    jest.useFakeTimers()
    let lateSuccess
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ success }) => {
          lateSuccess = success
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/bookings/bookings"))

    page.loadList()
    expect(page.data.loading).toBe(true)

    jest.advanceTimersByTime(15 * 1000)
    expect(page.data.initialLoading).toBe(false)
    expect(page.data.loading).toBe(false)
    expect(page.data.loadFailed).toBe(true)
    expect(page.data.loadErrorText).toBe("预约列表加载超时，请检查网络后重试")

    lateSuccess({ result: { ok: true, list: [{ id: "late-booking" }], hasMore: false } })
    expect(page.data.list).toEqual([])
  })

  test("预约列表刷新后忽略旧分页请求的迟到结果", () => {
    const requests = []
    global.wx = {
      cloud: {
        callFunction: jest.fn((options) => {
          requests.push(options)
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/bookings/bookings"))
    page.data.list = [{ id: "existing-booking", status: "pending" }]
    page.data.visibleList = page.data.list.slice()
    page.data.page = 0
    page.data.hasMore = true

    page.loadList({ append: true })
    page.loadList()
    requests[1].success({
      result: { ok: true, page: 0, hasMore: false, list: [{ id: "fresh-booking", status: "pending" }] }
    })
    requests[0].success({
      result: { ok: true, page: 1, hasMore: false, list: [{ id: "stale-booking", status: "pending" }] }
    })

    expect(page.data.list.map((item) => item.id)).toEqual(["fresh-booking"])
    expect(page.data.loading).toBe(false)
  })

  test("预约列表调用同步异常时安全进入重试状态", () => {
    global.wx = {
      cloud: {
        callFunction: jest.fn(() => {
          throw new Error("cloud sdk crashed")
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/bookings/bookings"))

    expect(() => page.loadList()).not.toThrow()
    expect(page.data.initialLoading).toBe(false)
    expect(page.data.loading).toBe(false)
    expect(page.data.loadFailed).toBe(true)
    expect(page.data.loadErrorText).toBe("cloud sdk crashed")
  })

  test("预约追加加载失败时保留当前分页以便重试", () => {
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ success }) => {
          success({ result: { ok: false, message: "暂时不可用" } })
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/bookings/bookings"))
    page.data.list = [{ id: "existing-booking", status: "pending" }]
    page.data.visibleList = page.data.list.slice()
    page.data.page = 2
    page.data.hasMore = true

    page.loadList({ append: true })

    expect(page.data.list.map((item) => item.id)).toEqual(["existing-booking"])
    expect(page.data.page).toBe(2)
    expect(page.data.hasMore).toBe(true)
    expect(page.data.loading).toBe(false)
  })

  test("取消预约无响应时恢复页面并忽略迟到成功", () => {
    jest.useFakeTimers()
    let lateSuccess
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ success }) => {
          lateSuccess = success
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/bookings/bookings"))
    page.loadList = jest.fn()

    page.cancelBooking("booking-timeout")
    expect(page.data.loading).toBe(true)

    jest.advanceTimersByTime(12 * 1000)
    expect(page.data.loading).toBe(false)
    expect(wx.showToast).toHaveBeenCalledWith({ title: "取消预约超时，请重试", icon: "none" })

    lateSuccess({ result: { ok: true } })
    expect(page.loadList).not.toHaveBeenCalled()
  })

  test("预约列表下拉刷新成功与失败时均能关闭刷新动画，且忙碌时互斥", () => {
    let pullDownSuccess
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ success }) => {
          pullDownSuccess = success
        })
      },
      showToast: jest.fn(),
      stopPullDownRefresh: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/bookings/bookings"))

    page.onPullDownRefresh()
    expect(page.data.loading).toBe(true)
    expect(global.wx.stopPullDownRefresh).not.toHaveBeenCalled()

    // 忙碌中再次触发下拉应立即中止刷新
    page.onPullDownRefresh()
    expect(global.wx.stopPullDownRefresh).toHaveBeenCalledTimes(1)

    // 数据加载完毕后应关闭下拉刷新
    pullDownSuccess({
      result: {
        ok: true,
        list: [{ id: "booking-refreshed", status: "confirmed" }],
        hasMore: false
      }
    })
    expect(global.wx.stopPullDownRefresh).toHaveBeenCalledTimes(2)
    expect(page.data.list.map((item) => item.id)).toEqual(["booking-refreshed"])
  })

  test("取消预约同步异常时安全恢复可重试状态", () => {
    global.wx = {
      cloud: {
        callFunction: jest.fn(() => {
          throw new Error("cloud sdk crashed")
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/bookings/bookings"))

    expect(() => page.cancelBooking("booking-error")).not.toThrow()
    expect(page.data.loading).toBe(false)
    expect(wx.showToast).toHaveBeenCalledWith({ title: "取消失败", icon: "none" })
  })

  test("预约详情无响应时退出骨架屏并忽略迟到结果", () => {
    jest.useFakeTimers()
    let lateSuccess
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ success }) => {
          lateSuccess = success
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    page.data.id = "detail-timeout"

    page.loadDetail()
    expect(page.data.loading).toBe(true)

    jest.advanceTimersByTime(15 * 1000)
    expect(page.data.initialLoading).toBe(false)
    expect(page.data.loading).toBe(false)
    expect(page.data.loadFailed).toBe(true)
    expect(page.data.loadErrorText).toBe("预约详情加载超时，请检查网络后重试")

    lateSuccess({ result: { ok: true, detail: { id: "detail-timeout", status: "pending" } } })
    expect(page.data.booking).toEqual({})
  })

  test("预约详情下拉刷新成功时关闭动画，编辑或忙碌态时互斥", () => {
    let detailSuccess
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ success }) => {
          detailSuccess = success
        })
      },
      showToast: jest.fn(),
      stopPullDownRefresh: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    page.data.id = "detail-refresh-1"

    page.onPullDownRefresh()
    expect(page.data.loading).toBe(true)
    expect(global.wx.stopPullDownRefresh).not.toHaveBeenCalled()

    // 处于编辑态时触发下拉应立即中止刷新
    page.data.editing = true
    page.onPullDownRefresh()
    expect(global.wx.stopPullDownRefresh).toHaveBeenCalledTimes(1)
    page.data.editing = false

    // 数据加载完毕后应关闭下拉刷新
    detailSuccess({
      result: {
        ok: true,
        detail: { id: "detail-refresh-1", status: "confirmed", vehicleName: "测试保时捷 911" }
      }
    })
    expect(global.wx.stopPullDownRefresh).toHaveBeenCalledTimes(2)
    expect(page.data.booking.id).toBe("detail-refresh-1")
    page.onUnload()
  })

  test("预约详情调用同步异常时安全进入重试状态", () => {
    global.wx = {
      cloud: {
        callFunction: jest.fn(() => {
          throw new Error("cloud sdk crashed")
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    page.data.id = "detail-error"

    expect(() => page.loadDetail()).not.toThrow()
    expect(page.data.loading).toBe(false)
    expect(page.data.loadFailed).toBe(true)
    expect(page.data.loadErrorText).toBe("cloud sdk crashed")
  })

  test("保存联系信息无响应时恢复按钮并忽略迟到成功", () => {
    jest.useFakeTimers()
    let lateSuccess
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ success }) => {
          lateSuccess = success
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    page.data.id = "save-timeout"
    page.data.editing = true
    page.data.editForm = {
      userName: "张先生",
      phone: "13800138000",
      city: "杭州",
      note: "原始备注"
    }
    page.loadDetail = jest.fn()

    page.handleSaveEdit()
    expect(page.data.saving).toBe(true)

    jest.advanceTimersByTime(12 * 1000)
    expect(page.data.saving).toBe(false)
    expect(page.data.editing).toBe(true)
    expect(wx.showToast).toHaveBeenCalledWith({ title: "保存超时，请重试", icon: "none" })

    lateSuccess({ result: { ok: true, updated: true } })
    expect(page.data.editing).toBe(true)
    expect(page.loadDetail).not.toHaveBeenCalled()
  })

  test("保存联系信息同步异常时安全恢复可重试状态", () => {
    global.wx = {
      cloud: {
        callFunction: jest.fn(() => {
          throw new Error("cloud sdk crashed")
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    page.data.id = "save-error"
    page.data.editing = true
    page.data.editForm = {
      userName: "张先生",
      phone: "13800138000",
      city: "杭州",
      note: ""
    }

    expect(() => page.handleSaveEdit()).not.toThrow()
    expect(page.data.saving).toBe(false)
    expect(page.data.editing).toBe(true)
    expect(wx.showToast).toHaveBeenCalledWith({ title: "保存失败", icon: "none" })
  })

  test("详情页取消预约无响应时恢复按钮并忽略迟到成功", () => {
    jest.useFakeTimers()
    let lateSuccess
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ success }) => {
          lateSuccess = success
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    page.data.id = "cancel-detail-timeout"
    page.data.canCancel = true
    page.loadDetail = jest.fn()

    page.cancelBooking()
    expect(page.data.loading).toBe(true)

    jest.advanceTimersByTime(12 * 1000)
    expect(page.data.loading).toBe(false)
    expect(wx.showToast).toHaveBeenCalledWith({ title: "取消预约超时，请重试", icon: "none" })

    lateSuccess({ result: { ok: true } })
    expect(page.loadDetail).not.toHaveBeenCalled()
  })

  test("详情页取消预约同步异常时安全恢复可重试状态", () => {
    global.wx = {
      cloud: {
        callFunction: jest.fn(() => {
          throw new Error("cloud sdk crashed")
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    page.data.id = "cancel-detail-error"
    page.data.canCancel = true

    expect(() => page.cancelBooking()).not.toThrow()
    expect(page.data.loading).toBe(false)
    expect(wx.showToast).toHaveBeenCalledWith({ title: "取消失败", icon: "none" })
  })

  test("详情编辑草稿期间拒绝刷新、订阅和取消入口覆盖当前输入", () => {
    global.wx = {
      cloud: {
        callFunction: jest.fn()
      },
      requestSubscribeMessage: jest.fn(),
      showModal: jest.fn(),
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    page.data.id = "booking-editing"
    page.data.canEdit = true
    page.data.canCancel = true
    page.data.editing = true
    page.data.bookingStatusTemplateId = "template_1234567890"
    page.data.editForm = {
      userName: "草稿联系人",
      phone: "13800138000",
      city: "杭州",
      note: "尚未保存的草稿"
    }

    page.loadDetail()
    page.handleRequestStatusSubscription()
    page.handleCancel()
    page.cancelBooking()

    expect(wx.cloud.callFunction).not.toHaveBeenCalled()
    expect(wx.requestSubscribeMessage).not.toHaveBeenCalled()
    expect(wx.showModal).not.toHaveBeenCalled()
    expect(page.data.editForm.note).toBe("尚未保存的草稿")
    expect(page.data.editing).toBe(true)
  })

  test("取消确认期间锁定编辑与订阅并在放弃取消后恢复", () => {
    let modalOptions = null
    global.wx = {
      showModal: jest.fn((options) => {
        modalOptions = options
      }),
      requestSubscribeMessage: jest.fn(),
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    page.data.id = "booking-confirm"
    page.data.canEdit = true
    page.data.canCancel = true
    page.data.bookingStatusTemplateId = "template_1234567890"
    page.data.booking = {
      userName: "张先生",
      phone: "13800138000",
      city: "杭州",
      note: ""
    }

    page.handleCancel()
    page.handleCancel()
    page.handleStartEdit()
    page.handleRequestStatusSubscription()

    expect(page.data.cancelling).toBe(true)
    expect(wx.showModal).toHaveBeenCalledTimes(1)
    expect(page.data.editing).toBe(false)
    expect(wx.requestSubscribeMessage).not.toHaveBeenCalled()

    modalOptions.success({ confirm: false })
    expect(page.data.cancelling).toBe(false)

    page.handleStartEdit()
    expect(page.data.editing).toBe(true)
  })

  test("确认取消后保持独占状态并在成功时刷新详情", () => {
    let modalOptions = null
    let cancelOptions = null
    global.wx = {
      showModal: jest.fn((options) => {
        modalOptions = options
      }),
      cloud: {
        callFunction: jest.fn((options) => {
          cancelOptions = options
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    page.data.id = "booking-confirmed"
    page.data.canCancel = true
    page.loadDetail = jest.fn()

    page.handleCancel()
    modalOptions.success({ confirm: true })

    expect(wx.cloud.callFunction).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "bookingCancel",
        data: { id: "booking-confirmed" }
      })
    )
    expect(page.data.loading).toBe(true)
    expect(page.data.cancelling).toBe(true)

    cancelOptions.success({ result: { ok: true } })
    expect(page.data.cancelling).toBe(false)
    expect(page.loadDetail).toHaveBeenCalledTimes(1)
  })

  test("只有待核对的明细才提供首屏入口，点击定位而不提交", () => {
    global.wx = { pageScrollTo: jest.fn(), cloud: { callFunction: jest.fn() } }
    const page = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    const booking = { id: "b1", status: "quoted" }
    page.applyBooking(booking, { id: "q1", status: "sent" })
    page.handleViewNextStep()
    expect(wx.pageScrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ selector: "#booking-quote" }))
    page.applyBooking(booking, { id: "q1", status: "expired" })
    expect(page.data.statusGuidance.title).toContain("失效")
    const records = { pickup: { id: "p", stage: "pickup", status: "confirmed" }, return: { id: "r", stage: "return", status: "submitted" } }
    page.applyBooking({ ...booking, status: "completed" }, null, records)
    page.handleViewNextStep()
    expect(wx.pageScrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ selector: "#handover-return" }))
    page.applyBooking({ ...booking, status: "cancelled" }, null, records)
    expect(page.data.statusGuidance.action).toBeUndefined()
    page.handleViewNextStep()
    expect(wx.pageScrollTo).toHaveBeenCalledTimes(2)
    expect(wx.cloud.callFunction).not.toHaveBeenCalled()
  })

  test("详情页状态变化时同步更新进度与下一步说明", () => {
    const page = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))

    page.applyBooking({
      id: "booking-1",
      status: "completed",
      userName: "张先生",
      phone: "13800138000",
      city: "杭州",
      note: ""
    })

    expect(page.data.statusText).toBe("已完成")
    expect(page.data.canEdit).toBe(false)
    expect(page.data.statusGuidance).toMatchObject({
      title: "本次行程已完成",
      tone: "completed"
    })
    expect(page.data.progressSteps[4]).toMatchObject({
      label: "行程完成",
      stateClass: "progress-current"
    })
  })

  test("详情页生成短预约编号、首尾均计的租期并支持复制和查看车辆", () => {
    global.wx = {
      setClipboardData: jest.fn(({ success }) => success()),
      navigateTo: jest.fn(),
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    page.applyBooking({
      id: "booking-2026-success-12345678",
      vehicleId: "vehicle-1",
      vehicleName: "Porsche 911",
      status: "pending",
      startDate: "2099-08-10",
      endDate: "2099-08-12",
      userName: "张先生",
      phone: "13800138000",
      city: "杭州",
      note: ""
    })

    expect(page.data.bookingReference).toBe("#12345678")
    expect(page.data.journeySpanText).toBe("3 天")

    page.handleCopyBookingId()
    page.handleViewVehicle()

    expect(wx.setClipboardData).toHaveBeenCalledWith(
      expect.objectContaining({
        data: "booking-2026-success-12345678"
      })
    )
    expect(wx.navigateTo).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/pages/car-detail/car-detail?carId=vehicle-1"
      })
    )
  })

  test("列表展示带数量的筛选与共用进度，核对报价只打开预约详情", () => {
    const wxml = fs.readFileSync(path.join(__dirname, "../pages/bookings/bookings.wxml"), "utf8")
    const wxss = fs.readFileSync(path.join(__dirname, "../pages/bookings/bookings.wxss"), "utf8")

    expect(wxml).toContain('wx:for="{{item.progressSteps}}"')
    expect(wxml).toContain("{{step.shortLabel}}")
    expect(wxml).not.toContain("已结束")
    expect(wxml).toContain("{{item.journeySpanText}}")
    expect(wxml).toContain("{{item.detailAction}}")
    expect(wxml).toContain('bindtap="handleViewDetail"')
    expect(wxml).toContain("booking-progress-fill")
    expect(wxml).toContain("progress-check")
    expect(wxml).toContain("booking-vehicle-reference")
    expect(wxml).toContain("native-action-icon-document")
    expect(wxml).toContain('loading="{{loading}}" disabled="{{loading}}"')
    expect(wxml).toContain("{{loading ? '正在加载' : '加载更多预约'}}")
    expect(wxml).toContain('aria-pressed="{{currentFilter === \'all\'}}"')
    expect(wxml).toContain('aria-pressed="{{currentFilter === \'ongoing\'}}"')
    expect(wxml).toContain('hover-class="booking-filter-pressed"')
    expect(wxml).toContain("journey-summary-with-filter")
    expect(wxml).toContain('aria-role="group"')
    expect(wxml).toContain("booking-accent-{{item.journeyProgress.tone}}")
    expect(wxml).toContain('class="filter-count">{{listSummary.ongoing}}</text>')
    expect(wxml).toContain('aria-label="查看进行中的 {{listSummary.ongoing}} 条预约"')
    expect(wxml).not.toContain(">进行中 {{listSummary.ongoing}}</button>")
    expect(wxml).not.toContain(">✓<")
    expect(wxml).not.toContain(">›<")
    expect(wxss).toContain(".booking-progress-node")
    expect(wxss).toContain(".progress-cancelled")
    expect(wxss).toContain(".progress-current")
    expect(wxss).toContain(".native-action-icon-garage")
    expect(wxss).toContain(".booking-filter-pressed")
    expect(wxss).toContain(".booking-accent-contacted")
    expect(wxss).toContain(".booking-accent-completed")
    expect(wxss).toContain(".booking-accent-cancelled")
  })

  test("预约详情使用原生状态与操作图标", () => {
    const js = fs.readFileSync(path.join(__dirname, "../pages/booking-detail/booking-detail.js"), "utf8")
    const wxml = fs.readFileSync(path.join(__dirname, "../pages/booking-detail/booking-detail.wxml"), "utf8")
    const wxss = fs.readFileSync(path.join(__dirname, "../pages/booking-detail/booking-detail.wxss"), "utf8")

    expect(wxml).toContain("progress-node-check")
    expect(wxml).toContain("progress-node-cancel")
    expect(wxml).toContain("{{saving ? '正在保存' : '保存修改'}}")
    expect(wxml).toContain("{{subscriptionRequesting ? '正在订阅' : '立即订阅'}}")
    expect(wxml).toContain("{{cancelling ? '正在取消' : '取消本次预约'}}")
    expect(wxml).toContain('loading="{{cancelling}}" disabled="{{loading || editing || saving || subscriptionRequesting || cancelling || quoteResponding || handoverResponding}}"')
    expect(wxml).toContain("copy-native-icon")
    expect(wxml).toContain('aria-label="复制预约编号 {{bookingReference}}"')
    expect(wxml).toContain('class="brand-emblem" src="/assets/icons/jijing-garage-emblem.png" mode="aspectFill" aria-hidden="true"')
    expect(wxml).toContain("edit-native-icon")
    expect(wxml).toContain("save-native-icon")
    expect(wxml).toContain("status-guidance-native-icon")
    expect(wxml).toContain("subscription-native-icon")
    expect(wxml).toContain("vehicle-native-icon")
    expect(wxml).toContain("booking-list-native-icon")
    expect(wxml).toContain("cancel-booking-native-icon")
    expect(wxml).toContain("retry-native-icon")
    expect(wxml).toContain("back-native-icon")
    expect(wxml).not.toContain(">✓<")
    expect(js).not.toContain('marker: index < activeIndex ? "✓"')
    expect(wxss).toContain(".progress-node-check")
    expect(wxss).toContain(".action-with-icon")
    expect(wxml).toContain('hover-class="copy-code-btn-pressed"')
    expect(wxss).toContain(".copy-code-btn-pressed")
    expect(wxss).toContain("calc(24rpx + env(safe-area-inset-right))")
    expect(wxss).toContain("calc(24rpx + env(safe-area-inset-left))")
    expect(wxss).toContain("calc(70rpx + env(safe-area-inset-bottom))")
    expect(wxss).toMatch(/\.code-row\s*\{[^}]*border-radius:\s*999rpx/s)
  })

  test("预约详情支持添加系统日历日程与交付中心地图导航", () => {
    global.wx = {
      addPhoneCalendar: jest.fn(({ success }) => success && success()),
      openLocation: jest.fn(),
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    page.data.serviceHubs = [{ id: "sh-store", city: "上海", name: "已配置上海门店", type: "store", address: "已保存的门店地址", latitude: 31.23, longitude: 121.47 }]
    page.applyBooking({
      id: "booking-cal-12345",
      vehicleId: "car-911",
      vehicleName: "保时捷 911 Carrera",
      status: "confirmed",
      startDate: "2026-10-01",
      endDate: "2026-10-05",
      city: "上海",
      pickupLocation: "已配置上海门店"
    })

    page.handleAddToCalendar()
    expect(global.wx.addPhoneCalendar).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "爱迦租车用车 · 保时捷 911 Carrera",
        location: "已保存的门店地址",
        alarm: true
      })
    )
    expect(global.wx.showToast).toHaveBeenCalledWith({
      title: "日程已添加",
      icon: "success"
    })

    page.handleOpenLocation()
    expect(global.wx.openLocation).toHaveBeenCalledWith(
      expect.objectContaining({
        latitude: 31.23,
        longitude: 121.47,
        name: "已配置上海门店"
      })
    )

    const wxml = fs.readFileSync(path.join(__dirname, "../pages/booking-detail/booking-detail.wxml"), "utf8")
    const wxss = fs.readFileSync(path.join(__dirname, "../pages/booking-detail/booking-detail.wxss"), "utf8")
    expect(wxml).toContain('bindtap="handleAddToCalendar"')
    expect(wxml).toContain('bindtap="handleOpenLocation"')
    expect(wxss).toContain(".calendar-native-icon")
    expect(wxss).toContain(".location-native-icon")
  })

  test("pages/bookings 支持 onReachBottom 触底翻页并从 storage 恢复快照", () => {
    const json = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../pages/bookings/bookings.json"), "utf8"))
    expect(json.onReachBottomDistance).toBe(200)

    const page = createPage(loadPageDefinition("../pages/bookings/bookings"))
    page.handleLoadMore = jest.fn()
    page.onReachBottom()
    expect(page.handleLoadMore).toHaveBeenCalledTimes(1)

    const mockSnapshot = [
      { id: "b1", vehicleName: "保时捷 911", status: "confirmed" }
    ]
    global.wx = {
      getStorageSync: jest.fn((key) => {
        if (key === "bookings_last_snapshot") return mockSnapshot
        return null
      }),
      cloud: { callFunction: jest.fn() }
    }
    const page2 = createPage(loadPageDefinition("../pages/bookings/bookings"))
    require("../shared/services/cloudDataCache").setCache("booking:myList", mockSnapshot)
    page2.applyBookingList = jest.fn()
    page2.onLoad()
    expect(page2.applyBookingList).toHaveBeenCalledWith(mockSnapshot, expect.objectContaining({ initialLoading: false }))
  })

  test("pages/booking-detail 支持重开从内存 快照提取 SWR 数据秒开", () => {
    const cachedDetail = {
      booking: { id: "b-swr-1", vehicleName: "法拉利 F8", status: "confirmed" },
      latestQuote: { status: "confirmed" },
      handovers: { pickup: {}, return: {} }
    }
    global.wx = {
      getStorageSync: jest.fn((key) => {
        if (key === "booking_detail_b-swr-1") return cachedDetail
        return null
      }),
      cloud: { callFunction: jest.fn() }
    }
    const page = createPage(loadPageDefinition("../pages/booking-detail/booking-detail"))
    page.applyBooking = jest.fn()
    require("../shared/services/cloudDataCache").setCache("booking:detail:b-swr-1", cachedDetail)
    page.onLoad({ id: "b-swr-1" })
    expect(page.applyBooking).toHaveBeenCalledWith(cachedDetail.booking, cachedDetail.latestQuote, cachedDetail.handovers, false)
    page.onUnload()
  })

  test("booking-detail onLoad 吞掉 wx.cloud.init 抛出的错误，不影响主流程继续执行", () => {
    global.getApp = jest.fn(() => ({ globalData: { cloudEnvId: "test-env" } }))
    const initMock = jest.fn(() => {
      throw new Error("cloud init error")
    })
    global.wx = {
      cloud: {
        init: initMock
      },
      getStorageSync: jest.fn(() => null)
    }

    const definition = loadPageDefinition("../pages/booking-detail/booking-detail")
    const page = createPage(definition)

    // 执行不会抛出错误
    expect(() => {
      page.onLoad({ id: "booking_error_test_1" })
    }).not.toThrow()

    // 验证 init 确实被调用了
    expect(initMock).toHaveBeenCalledWith({
      env: "test-env",
      traceUser: true
    })

    // 验证后续逻辑继续执行
    expect(page.data.id).toBe("booking_error_test_1")
    expect(page.data.initialLoading).toBe(true)
    page.onUnload()
  })

  test("booking-detail onLoad 吞掉 wx.getStorageSync 抛出的错误，不影响主流程继续执行", () => {
    global.getApp = jest.fn(() => ({ globalData: { cloudEnvId: "test-env" } }))
    const getStorageSyncMock = jest.fn(() => {
      throw new Error("storage error")
    })
    global.wx = {
      cloud: {
        init: jest.fn()
      },
      getStorageSync: getStorageSyncMock
    }

    const definition = loadPageDefinition("../pages/booking-detail/booking-detail")
    const page = createPage(definition)

    page.applyBooking = jest.fn()

    // 执行不会抛出错误
    expect(() => {
      page.onLoad({ id: "booking_error_test_2" })
    }).not.toThrow()

    // 不读取历史明文详情快照
    expect(getStorageSyncMock).not.toHaveBeenCalledWith("booking_detail_booking_error_test_2")

    // 验证不影响其他逻辑执行
    expect(page.applyBooking).not.toHaveBeenCalled()
    expect(page.data.id).toBe("booking_error_test_2")
    expect(page.data.initialLoading).toBe(true)
    page.onUnload()
  })
})

