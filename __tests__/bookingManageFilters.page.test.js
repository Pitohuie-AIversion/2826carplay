const fs = require("fs")
const path = require("path")

function loadPageDefinition() {
  jest.resetModules()
  let definition = null
  global.Page = jest.fn((input) => {
    definition = input
  })
  require("../pages-admin/booking-manage/booking-manage")
  return definition
}

function createPage(definition, overrides) {
  const page = {
    ...definition,
    data: {
      ...definition.data,
      ...(overrides || {})
    }
  }
  page.setData = jest.fn((patch) => {
    Object.assign(page.data, patch)
  })
  return page
}

describe("pages/booking-manage workflow filters", () => {
  afterEach(() => {
    jest.useRealTimers()
    delete global.Page
    delete global.wx
    delete global.getApp
  })

  test("fetchList handles synchronous exceptions thrown during callFunction", () => {
    global.wx = {
      showToast: jest.fn(),
      cloud: {
        callFunction: jest.fn(() => {
          throw new Error("cloud disconnected")
        })
      }
    }
    const page = createPage(loadPageDefinition(), {
      loading: true,
      pageAuthorized: true,
      pageSize: 20
    })

    page.fetchList()

    expect(page.data.loading).toBe(false)
    expect(global.wx.showToast).toHaveBeenCalledWith({
      title: "加载失败",
      icon: "none"
    })
  })

  test("ignores share callbacks after the booking management page unloads", () => {
    let shareOptions
    global.wx = {
      shareFileMessage: jest.fn((options) => {
        shareOptions = options
      }),
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition(), {
      exportFilePath: "/user-data/bookings.csv",
      exportFileName: "bookings.csv"
    })

    page.handleShareExportedFile()
    page.onUnload()
    shareOptions.success()
    shareOptions.fail(new Error("share failed"))

    expect(global.wx.showToast).not.toHaveBeenCalled()
  })

  test("清空城市配置移除旧筛选项并显式重读全部城市", () => {
    let configRequest
    global.getApp = () => ({ globalData: {} })
    global.wx = {
      showToast: jest.fn(),
      cloud: {
        callFunction: jest.fn((options) => {
          if (options.name === "operationConfigGet") configRequest = options
        })
      }
    }
    const definition = loadPageDefinition()
    expect(definition.data.cityOptions).toEqual([{ value: "all", label: "全部城市" }])
    const page = createPage(definition, {
      currentCity: "上海",
      cityOptions: [{ value: "all", label: "全部城市" }, { value: "上海", label: "上海" }]
    })
    page.fetchList = jest.fn()
    page.onLoad()
    page.data.pageAuthorized = true
    configRequest.success({ result: { ok: true, config: { cityOptions: [] } } })
    expect(page.data.cityOptions).toEqual([{ value: "all", label: "全部城市" }])
    expect(page.data.currentCity).toBe("all")
    expect(page.fetchList).toHaveBeenCalledWith({ city: "" })
    page.onUnload()
  })

  test("预约管理列表无回调时超时收尾并忽略迟到结果", () => {
    jest.useFakeTimers()
    let lateSuccess
    const done = jest.fn()
    global.wx = {
      showToast: jest.fn(),
      cloud: {
        callFunction: jest.fn(({ success }) => {
          lateSuccess = success
        })
      }
    }
    const existingList = [{ id: "existing" }]
    const page = createPage(loadPageDefinition(), {
      list: existingList,
      page: 2,
      hasMore: true,
      total: 60
    })

    page.fetchList({ append: true, done })
    jest.advanceTimersByTime(15 * 1000)

    expect(page.data.loading).toBe(false)
    expect(page.data.list).toBe(existingList)
    expect(page.data.page).toBe(2)
    expect(page.data.hasMore).toBe(true)
    expect(page.data.total).toBe(60)
    expect(done).toHaveBeenCalledTimes(1)
    expect(global.wx.showToast).toHaveBeenCalledWith({
      title: "加载超时，请重试",
      icon: "none"
    })

    lateSuccess({
      result: {
        ok: true,
        page: 3,
        hasMore: false,
        list: [{ id: "late" }]
      }
    })
    expect(page.data.list).toBe(existingList)
    expect(page.data.page).toBe(2)
  })

  test("新预约筛选请求覆盖旧请求且固定筛选快照", () => {
    const requests = []
    global.wx = {
      showToast: jest.fn(),
      cloud: {
        callFunction: jest.fn((options) => requests.push(options))
      }
    }
    const page = createPage(loadPageDefinition(), { currentStatus: "pending" })

    page.fetchList()
    page.data.currentStatus = "contacted"
    page.fetchList()
    expect(requests[0].data.status).toBe("pending")
    expect(requests[1].data.status).toBe("contacted")

    requests[1].success({
      result: {
        ok: true,
        page: 0,
        hasMore: false,
        list: [{ id: "fresh", status: "contacted" }]
      }
    })
    requests[0].success({
      result: {
        ok: true,
        page: 0,
        hasMore: false,
        list: [{ id: "stale", status: "pending" }]
      }
    })

    expect(page.data.list).toHaveLength(1)
    expect(page.data.list[0].id).toBe("fresh")
  })

  test("预约导出全链路超时后删除迟到写入的文件", async () => {
    jest.useFakeTimers()
    let exportRequest
    let writeOptions
    const unlink = jest.fn(({ success }) => success())
    const fileSystem = {
      writeFile: jest.fn((options) => {
        writeOptions = options
      }),
      unlink
    }
    global.wx = {
      env: { USER_DATA_PATH: "/data" },
      getFileSystemManager: jest.fn(() => fileSystem),
      showToast: jest.fn(),
      showModal: jest.fn(),
      cloud: {
        callFunction: jest.fn((options) => {
          exportRequest = options
        })
      }
    }
    const page = createPage(loadPageDefinition(), {
      currentStatus: "pending",
      keyword: "booking_1"
    })

    page.handleExport()
    expect(exportRequest.data).toMatchObject({
      status: "pending",
      keyword: "booking_1"
    })
    exportRequest.success({
      result: {
        ok: true,
        fileName: "bookings.csv",
        csvText: "id,status\nb1,pending"
      }
    })
    jest.advanceTimersByTime(20 * 1000)

    expect(page.data.loading).toBe(false)
    expect(global.wx.showToast).toHaveBeenCalledWith({
      title: "导出超时，请重试",
      icon: "none"
    })

    writeOptions.success()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(unlink).toHaveBeenCalledWith(expect.objectContaining({
      filePath: writeOptions.filePath
    }))
    expect(page.data.exportFilePath).toBe("")
  })

  test("列表分页请求携带优先级和协调进度", () => {
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ success, complete }) => {
          success({
            result: {
              ok: true,
              list: [],
              total: 0,
              page: 0,
              hasMore: false
            }
          })
          if (complete) {
            complete()
          }
        })
      }
    }
    const page = createPage(loadPageDefinition(), {
      currentStatus: "contacted",
      currentPriority: "standby",
      currentCoordination: "coordinating",
      keyword: "杭州",
      pageSize: 20
    })

    page.fetchList()

    expect(global.wx.cloud.callFunction).toHaveBeenCalledWith({
      name: "bookingList",
      data: {
        status: "contacted",
        schedulePriority: "standby",
        coordinationStatus: "coordinating",
        keyword: "杭州",
        limit: 2000,
        page: 0,
        pageSize: 20
      },
      success: expect.any(Function),
      fail: expect.any(Function)
    })
  })

  test("导出记录出错时抛出异常被捕获处理", () => {
    let exportRequest
    global.wx = {
      cloud: {
        callFunction: jest.fn((options) => {
          if (options.name === "bookingExportCsv") {
            exportRequest = options
          }
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition())
    page.saveExportedCsv = jest.fn(() => {
      throw new Error("sync save error")
    })

    page.handleExport()

    exportRequest.success({
      result: {
        ok: true,
        fileName: "bookings.csv",
        csvText: "id,status\nb1,pending",
        total: 1,
        matchedTotal: 1
      }
    })

    expect(page.saveExportedCsv).toHaveBeenCalled()
    expect(page.data.loading).toBe(false)
    expect(global.wx.showToast).toHaveBeenCalledWith({
      title: "保存失败",
      icon: "none"
    })
  })

  test("导出沿用筛选，重置会清空三个筛选组", () => {
    global.wx = {
      cloud: {
        callFunction: jest.fn()
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition(), {
      currentStatus: "pending",
      currentPriority: "priority",
      currentCoordination: "pending",
      keyword: "MX-5"
    })

    page.handleExport()

    expect(global.wx.cloud.callFunction).toHaveBeenCalledWith({
      name: "bookingExportCsv",
      data: {
        status: "pending",
        schedulePriority: "priority",
        coordinationStatus: "pending",
        keyword: "MX-5",
        limit: 500
      },
      success: expect.any(Function),
      fail: expect.any(Function)
    })
    global.wx.cloud.callFunction.mock.calls[0][0].fail({
      errMsg: "bookingExportCsv:fail test"
    })

    page.fetchList = jest.fn()
    page.handleReset()
    expect(page.data).toEqual(expect.objectContaining({
      keyword: "",
      currentStatus: "all",
      currentPriority: "all",
      currentCoordination: "all"
    }))
    expect(page.fetchList).toHaveBeenCalledTimes(1)
    page.onUnload()
  })

  test("export uses the displayed list query until the keyword draft is submitted", () => {
    jest.useFakeTimers()
    const requests = []
    global.wx = {
      cloud: { callFunction: jest.fn((options) => requests.push(options)) },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition(), {
      currentStatus: "pending",
      currentPriority: "priority",
      currentCoordination: "pending",
      currentCity: "杭州",
      keyword: "  MX-5  "
    })

    page.fetchList()
    requests[0].success({ result: { ok: true, list: [{ id: "existing" }], total: 1 } })
    page.handleKeywordInput({ detail: { value: "  new draft  " } })
    page.handleExport()

    expect(page.data.list[0].id).toBe("existing")
    expect(page.data.keyword).toBe("  new draft  ")
    expect(requests[1].data).toEqual({
      status: "pending",
      schedulePriority: "priority",
      coordinationStatus: "pending",
      city: "杭州",
      keyword: "MX-5",
      limit: 500
    })
    requests[1].fail(new Error("finish first export"))

    page.handleSearchConfirm({ detail: { value: page.data.keyword } })
    requests[2].success({ result: { ok: true, list: [{ id: "updated" }], total: 1 } })
    page.handleExport()
    expect(page.data.list[0].id).toBe("updated")
    expect(requests[3].data).toEqual({ ...requests[1].data, keyword: "new draft" })
    page.onUnload()
    expect(jest.getTimerCount()).toBe(0)
  })

  test("预约状态映射为三阶段跟进轨迹与下一步提示", () => {
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ success }) => {
          success({
            result: {
              ok: true,
              list: [
                { id: "pending", status: "pending" },
                { id: "contacted", status: "contacted" },
                { id: "completed", status: "completed" },
                { id: "cancelled", status: "cancelled" }
              ],
              total: 4,
              page: 0,
              hasMore: false
            }
          })
        })
      }
    }
    const page = createPage(loadPageDefinition())

    page.fetchList()

    expect(page.data.list[0]).toMatchObject({
      journeyStage: 1,
      journeyProgress: 33,
      journeyHint: "下一步：联系客户确认需求"
    })
    expect(page.data.list[1]).toMatchObject({
      journeyStage: 2,
      journeyProgress: 67
    })
    expect(page.data.list[2]).toMatchObject({
      journeyStage: 3,
      journeyProgress: 100,
      journeyClass: "booking-journey-completed"
    })
    expect(page.data.list[3]).toMatchObject({
      journeyStage: 0,
      journeyProgress: 0,
      journeyClass: "booking-journey-cancelled"
    })
  })

  test("预约卡片使用结构化资料、原生图标和独立危险操作区", () => {
    const pageDir = path.resolve(__dirname, "../pages-admin/booking-manage")
    const wxmlSource = fs.readFileSync(path.join(pageDir, "booking-manage.wxml"), "utf8")
    const wxssSource = fs.readFileSync(path.join(pageDir, "booking-manage.wxss"), "utf8")

    expect(wxmlSource).toContain("booking-journey-track")
    expect(wxmlSource).toContain('aria-pressed="{{currentStatus === item.value}}"')
    expect(wxmlSource).toContain('aria-pressed="{{currentPriority === item.value}}"')
    expect(wxmlSource).toContain('aria-pressed="{{currentCoordination === item.value}}"')
    expect(wxmlSource).toContain('hover-class="workflow-chip-pressed"')
    expect(wxmlSource).toContain("booking-meta-grid")
    expect(wxmlSource).toContain("call-native-icon")
    expect(wxmlSource).toContain("detail-native-icon")
    expect(wxmlSource).toContain("save-native-icon")
    expect(wxmlSource).toContain("complete-native-icon")
    expect(wxmlSource).toContain("op-danger-row")
    expect(wxmlSource).toContain("reset-native-icon")
    expect(wxmlSource).toContain("query-native-icon")
    expect(wxmlSource).toContain("export-native-icon")
    expect(wxmlSource).toContain("export-file-native-icon")
    expect(wxmlSource).toContain("share-native-icon")
    expect(wxmlSource).toContain("open-native-icon")
    expect(wxmlSource).toContain("export-delete-native-icon")
    expect(wxmlSource).toContain("load-more-native-icon")
    expect(wxmlSource).toContain("booking-date-route-chevron")
    expect(wxmlSource).toContain("booking-recent-empty-native-icon")
    expect(wxmlSource).toContain("新预约提交后会显示在这里")
    expect(wxmlSource).toContain('class="recent-entry-chevron"')
    expect(wxmlSource).toContain('hover-class="recent-item-pressed"')
    expect(wxmlSource).toContain('aria-label="查看 {{item.vehicleName}}，{{item.userName}} 的预约详情"')
    expect(wxmlSource).not.toContain("{{item.startDate || '—'}} → {{item.endDate || '—'}}")
    expect(wxmlSource).not.toContain(">✓<")
    expect(wxssSource).toContain(".booking-journey-completed")
    expect(wxssSource).toContain(".workflow-chip-pressed")
    expect(wxssSource).toContain(".booking-meta-icon-route")
    expect(wxssSource).toContain(".booking-date-route")
    expect(wxssSource).toContain(".export-tip-title")
    expect(wxssSource).toContain(".recent-empty-native-icon")
    expect(wxssSource).toContain(".recent-item-pressed")
  })

  test("取车城市筛选联动列表查询与 CSV 导出，重置时恢复全部城市", () => {
    let listCall = null
    let exportCall = null
    global.wx = {
      cloud: {
        callFunction: jest.fn((options) => {
          if (options.name === "bookingList") {
            listCall = options
            if (typeof options.success === "function") {
              options.success({ result: { ok: true, list: [], total: 0 } })
            }
          }
          if (options.name === "bookingExportCsv") {
            exportCall = options
          }
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition(), {
      currentStatus: "pending",
      currentCity: "all"
    })

    page.handleCityTap({ currentTarget: { dataset: { value: "杭州" } } })
    expect(page.data.currentCity).toBe("杭州")
    expect(listCall).not.toBeNull()
    expect(listCall.data.city).toBe("杭州")

    page.handleExport()
    expect(exportCall).not.toBeNull()
    expect(exportCall.data.city).toBe("杭州")

    page.data.loading = false
    page.handleReset()
    expect(page.data.currentCity).toBe("all")
    page.onUnload()
  })

  test("触底生命周期触发下一页加载", () => {
    const page = createPage(loadPageDefinition(), {
      pageAuthorized: true,
      loading: false,
      hasMore: true
    })
    page.fetchList = jest.fn()

    page.onReachBottom()
    expect(page.fetchList).toHaveBeenCalledWith({ append: true })

    page.data.hasMore = false
    page.fetchList.mockClear()
    page.onReachBottom()
    expect(page.fetchList).not.toHaveBeenCalled()
  })

  test("点击状态或城市筛选标签立即更新并显式携带筛选条件发起查询", () => {
    jest.useFakeTimers()
    let listCall = null
    global.wx = {
      cloud: {
        callFunction: jest.fn((options) => {
          listCall = options
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition(), {
      loading: false,
      currentStatus: "pending",
      currentCity: "all"
    })

    page.handleStatusTap({ currentTarget: { dataset: { status: "contacted" } } })
    expect(page.data.currentStatus).toBe("contacted")
    expect(listCall).not.toBeNull()
    expect(listCall.data.status).toBe("contacted")

    listCall = null
    page.data.loading = false
    page.handleCityTap({ currentTarget: { dataset: { value: "上海" } } })
    expect(page.data.currentCity).toBe("上海")
    expect(listCall).not.toBeNull()
    expect(listCall.data.city).toBe("上海")
    page.onUnload()
    expect(jest.getTimerCount()).toBe(0)
  })

  test("catches synchronous exceptions when calling wx.cloud.callFunction", () => {
    global.wx = {
      showToast: jest.fn(),
      cloud: {
        callFunction: jest.fn(() => {
          throw new Error("test err")
        })
      }
    }
    const page = createPage(loadPageDefinition())

    page.runBookingMutation({
      name: "bookingUpdateStatus",
      data: { id: "booking_1", status: "contacted" }
    })

    expect(global.wx.showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringContaining("test err")
      })
    )

    page.handleExport()

    expect(global.wx.showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringContaining("test err")
      })
    )

    page.fetchList()

    expect(global.wx.showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringContaining("test err")
      })
    )
  })
})

