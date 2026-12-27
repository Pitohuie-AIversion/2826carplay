const fs = require("fs")
const path = require("path")

function loadPageDefinition() {
  jest.resetModules()
  let definition = null
  global.Page = jest.fn((input) => {
    definition = input
  })
  require("../pages/privacy-request/privacy-request")
  return definition
}

function createPage(definition) {
  const page = {
    ...definition,
    data: {
      ...definition.data,
      typeOptions: definition.data.typeOptions.map((item) => ({ ...item })),
      requestSummary: {
        ...definition.data.requestSummary
      }
    }
  }
  page.setData = jest.fn((patch, done) => {
    Object.assign(page.data, patch)
    if (typeof done === "function") {
      done()
    }
  })
  return page
}

describe("pages/privacy-request 用户申请流程", () => {
  test("申请记录断线后重连继续上一页，保留编辑中的说明，卸载清除监听与计时器", () => {
    jest.useFakeTimers()
    const requests = []
    global.wx = { cloud: { callFunction: request => requests.push(request) } }
    const page = createPage(loadPageDefinition())
    const network = require("../shared/core/networkStatus")
    page.onLoad()
    requests[0].success({ result: { ok: true, list: [{ id: "existing" }], page: 0, hasMore: true } })
    page.handleDescriptionInput({ detail: { value: "新的申请说明" } })
    page.handleLoadMore()
    requests[1].fail({ errMsg: "offline" })
    network.notifyNetworkReconnectForTest()
    network.notifyNetworkReconnectForTest()
    expect(requests).toHaveLength(3)
    expect(requests[2].data.page).toBe(1)
    expect(page.data.description).toBe("新的申请说明")
    page.onUnload()
    requests[2].success({ result: { ok: true, list: [{ id: "late" }] } })
    expect(page.data.list.map(item => item.id)).toEqual(["existing"])
    expect(network.getNetworkState().listenerCount).toBe(0)
    expect(jest.getTimerCount()).toBe(0)
  })

  test("提交超时后同内容重试复用请求号，修改内容会生成新请求号", () => {
    jest.useFakeTimers()
    global.wx = { cloud: { callFunction: jest.fn() }, showToast: jest.fn() }
    const page = createPage(loadPageDefinition())
    page.data.description = "查询个人信息"
    page.handleSubmit()
    const first = wx.cloud.callFunction.mock.calls[0][0].data
    jest.advanceTimersByTime(12000)
    page.handleSubmit()
    expect(wx.cloud.callFunction.mock.calls[1][0].data.requestId).toBe(first.requestId)
    jest.advanceTimersByTime(12000)
    page.data.description = "查询更新后的个人信息"
    page.handleSubmit()
    expect(wx.cloud.callFunction.mock.calls[2][0].data.requestId).not.toBe(first.requestId)
    page.onUnload()
  })
  afterEach(() => {
    jest.useRealTimers()
    delete global.Page
    delete global.wx
  })

  test("申请说明实时反馈是否可以提交", () => {
    const page = createPage(loadPageDefinition())

    page.handleDescriptionInput({
      detail: {
        value: "查"
      }
    })
    expect(page.data.formReady).toBe(false)
    expect(page.data.descriptionHint).toBe("还需补充 1 个字")

    page.handleDescriptionInput({
      detail: {
        value: "查询当前保存的信息"
      }
    })
    expect(page.data.formReady).toBe(true)
    expect(page.data.descriptionLength).toBe(9)
    expect(page.data.descriptionHint).toBe("说明已填写，可以提交申请")
  })

  test("首次加载使用记录卡片骨架而不是文字占位", () => {
    const pageDir = path.resolve(__dirname, "../pages/privacy-request")
    const wxmlSource = fs.readFileSync(path.join(pageDir, "privacy-request.wxml"), "utf8")
    const wxssSource = fs.readFileSync(path.join(pageDir, "privacy-request.wxss"), "utf8")

    expect(wxmlSource).toContain('class="request-skeleton"')
    expect(wxmlSource).toContain("request-skeleton-card")
    expect(wxmlSource).toContain('aria-hidden="true"')
    expect(wxmlSource).not.toContain("正在加载申请记录…")
    expect(wxssSource).toContain("@keyframes privacy-skeleton-shimmer")
  })

  test("申请类型与三类空状态使用对应原生图标和辅助语义", () => {
    const pageDir = path.resolve(__dirname, "../pages/privacy-request")
    const wxmlSource = fs.readFileSync(path.join(pageDir, "privacy-request.wxml"), "utf8")
    const wxssSource = fs.readFileSync(path.join(pageDir, "privacy-request.wxss"), "utf8")

    expect(wxmlSource).toContain("type-glyph-{{item.value}}")
    expect(wxmlSource).toContain('aria-role="radio"')
    expect(wxmlSource).toContain("empty-alert-icon")
    expect(wxmlSource).toContain("empty-filter-icon")
    expect(wxmlSource).toContain("empty-record-icon")
    expect(wxmlSource).toContain("hero-lock-icon")
    expect(wxssSource).toContain(".type-glyph-correction .type-glyph-icon")
    expect(wxssSource).toContain(".empty-visual-error")
  })

  test("申请提交与记录操作使用对应原生图标", () => {
    const pageDir = path.resolve(__dirname, "../pages/privacy-request")
    const wxmlSource = fs.readFileSync(path.join(pageDir, "privacy-request.wxml"), "utf8")
    const wxssSource = fs.readFileSync(path.join(pageDir, "privacy-request.wxss"), "utf8")

    expect(wxmlSource).toContain("privacy-submit-native-icon")
    expect(wxmlSource).toContain("privacy-retry-native-icon")
    expect(wxmlSource).toContain("privacy-cancel-native-icon")
    expect(wxmlSource).toContain("privacy-list-native-icon")
    expect(wxmlSource).toContain("privacy-more-native-icon")
    expect(wxmlSource).toContain("privacy-complete-native-icon")
    expect(wxmlSource).toContain('aria-pressed="{{currentFilter === \'all\'}}"')
    expect(wxmlSource).toContain('aria-pressed="{{currentFilter === \'active\'}}"')
    expect(wxmlSource).toContain('aria-pressed="{{currentFilter === \'completed\'}}"')
    expect(wxmlSource).toContain('aria-role="group" aria-label="个人信息申请记录状态筛选"')
    expect(wxmlSource).toContain('aria-label="查看当前已加载的 {{requestSummary.total}} 条申请"')
    expect(wxmlSource).toContain('aria-label="查看处理中的 {{requestSummary.active}} 条申请"')
    expect(wxmlSource).toContain('aria-label="查看已结束的 {{requestSummary.completed}} 条申请"')
    expect(wxmlSource).toContain('class="hero-emblem" src="/assets/icons/jijing-garage-emblem.png" mode="aspectFill" aria-hidden="true"')
    expect(wxmlSource).toContain('aria-role="radiogroup"')
    expect(wxmlSource).toContain('class="privacy-required-mark"')
    expect(wxmlSource).toContain("{{formReady ? 'description-input-ready' : ''}}")
    expect(wxmlSource).toContain('aria-required="{{true}}"')
    expect(wxmlSource).toContain('hover-class="privacy-submit-pressed"')
    expect(wxssSource).toContain(".description-input:focus")
    expect(wxssSource).toContain(".description-input-ready")
    expect(wxssSource).toContain(".privacy-submit-pressed")
    expect(wxmlSource).toContain('hover-class="record-filter-pressed"')
    expect(wxmlSource).toContain("form-tip-native-icon")
    expect(wxmlSource).toContain("{{cancellingId === item.id ? '正在撤回' : '撤回申请'}}")
    expect(wxmlSource).toContain("{{loading ? '正在加载' : '加载更多'}}")
    expect(wxmlSource).toContain("'正在撤回' + item.typeLabel + '申请'")
    expect(wxmlSource).not.toContain('bindtap="handleRetry">重新加载</button>')
    expect(wxssSource).toContain(".privacy-action-content")
    expect(wxssSource).toContain(".form-tip-native-icon")
    expect(wxssSource).toContain(".record-filter-pressed")
    expect(wxssSource).toContain("calc(24rpx + env(safe-area-inset-right))")
    expect(wxssSource).toContain("calc(24rpx + env(safe-area-inset-left))")
    expect(wxssSource).toContain("calc(60rpx + env(safe-area-inset-bottom))")
    expect(wxssSource).toMatch(/\.hero-emblem\s*\{[^}]*border-radius:\s*50%/s)
  })

  test("申请记录汇总处理中与已结束状态并支持筛选", () => {
    const page = createPage(loadPageDefinition())
    page.applyRequestList(
      [
        {
          id: "pending",
          type: "access",
          status: "pending"
        },
        {
          id: "processing",
          type: "correction",
          status: "processing"
        },
        {
          id: "completed",
          type: "deletion",
          status: "completed"
        },
        {
          id: "cancelled",
          type: "access",
          status: "cancelled"
        }
      ],
      {
        page: 0,
        hasMore: false
      }
    )

    expect(page.data.requestSummary).toEqual({
      total: 4,
      active: 2,
      completed: 2
    })
    expect(page.data.list[0]).toMatchObject({
      statusLabel: "待处理",
      canCancel: true,
      active: true
    })

    page.handleRecordFilterTap({
      currentTarget: {
        dataset: {
          filter: "active"
        }
      }
    })

    expect(page.data.visibleList.map((item) => item.id)).toEqual(["pending", "processing"])

    page.handleRecordFilterTap({
      currentTarget: {
        dataset: {
          filter: "completed"
        }
      }
    })

    expect(page.data.visibleList.map((item) => item.id)).toEqual(["completed", "cancelled"])
    expect(page.data.list.find((item) => item.id === "completed").stageHint).toContain("处理完成")
  })

  test("申请记录无响应时退出骨架屏并结束下拉刷新", () => {
    jest.useFakeTimers()
    let lateSuccess
    const done = jest.fn()
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ success }) => {
          lateSuccess = success
        })
      }
    }
    const page = createPage(loadPageDefinition())

    page.fetchList({ done })
    jest.advanceTimersByTime(15 * 1000)

    expect(page.data.initialLoading).toBe(false)
    expect(page.data.loading).toBe(false)
    expect(page.data.loadError).toBe("申请记录加载超时，请检查网络后重试")
    expect(done).toHaveBeenCalledTimes(1)

    lateSuccess({ result: { ok: true, list: [{ id: "late-request" }], hasMore: false } })
    expect(page.data.list).toEqual([])
  })

  test("申请记录刷新后忽略旧分页请求的迟到结果", () => {
    const requests = []
    global.wx = {
      cloud: {
        callFunction: jest.fn((options) => requests.push(options))
      }
    }
    const page = createPage(loadPageDefinition())
    page.data.list = [{ id: "existing", type: "access", status: "pending" }]
    page.data.visibleList = page.data.list.slice()
    page.data.page = 0
    page.data.hasMore = true

    page.fetchList({ append: true })
    page.fetchList()
    requests[1].success({
      result: { ok: true, page: 0, hasMore: false, list: [{ id: "fresh", type: "access", status: "pending" }] }
    })
    requests[0].success({
      result: { ok: true, page: 1, hasMore: false, list: [{ id: "stale", type: "access", status: "pending" }] }
    })

    expect(page.data.list.map((item) => item.id)).toEqual(["fresh"])
  })

  test("申请记录调用同步异常时安全进入重试状态", () => {
    global.wx = {
      cloud: {
        callFunction: jest.fn(() => {
          throw new Error("cloud sdk crashed")
        })
      }
    }
    const page = createPage(loadPageDefinition())

    expect(() => page.fetchList()).not.toThrow()
    expect(page.data.loading).toBe(false)
    expect(page.data.loadError).toBe("cloud sdk crashed")
  })

  test("提交申请无响应时恢复按钮并忽略迟到成功", () => {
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
    const page = createPage(loadPageDefinition())
    page.data.description = "查询当前保存的信息"
    page.data.formReady = true
    page.fetchList = jest.fn()

    page.handleSubmit()
    expect(page.data.submitting).toBe(true)

    jest.advanceTimersByTime(12 * 1000)
    expect(page.data.submitting).toBe(false)
    expect(page.data.description).toBe("查询当前保存的信息")
    expect(wx.showToast).toHaveBeenCalledWith({ title: "提交超时，请重试", icon: "none" })

    lateSuccess({ result: { ok: true } })
    expect(page.data.description).toBe("查询当前保存的信息")
    expect(page.fetchList).not.toHaveBeenCalled()
  })

  test("提交申请同步异常时安全恢复可重试状态", () => {
    global.wx = {
      cloud: {
        callFunction: jest.fn(() => {
          throw new Error("cloud sdk crashed")
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition())
    page.data.description = "删除当前保存的信息"

    expect(() => page.handleSubmit()).not.toThrow()
    expect(page.data.submitting).toBe(false)
    expect(page.data.description).toBe("删除当前保存的信息")
    expect(wx.showToast).toHaveBeenCalledWith({ title: "提交失败", icon: "none" })
  })

  test("撤回申请无响应时恢复按钮并忽略迟到成功", () => {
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
    const page = createPage(loadPageDefinition())
    page.fetchList = jest.fn()

    page.cancelRequest("privacy-timeout")
    expect(page.data.cancellingId).toBe("privacy-timeout")

    jest.advanceTimersByTime(12 * 1000)
    expect(page.data.cancellingId).toBe("")
    expect(wx.showToast).toHaveBeenCalledWith({ title: "撤回超时，请重试", icon: "none" })

    lateSuccess({ result: { ok: true } })
    expect(page.fetchList).not.toHaveBeenCalled()
  })

  test("撤回申请同步异常时安全恢复可重试状态", () => {
    global.wx = {
      cloud: {
        callFunction: jest.fn(() => {
          throw new Error("cloud sdk crashed")
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition())

    expect(() => page.cancelRequest("privacy-error")).not.toThrow()
    expect(page.data.cancellingId).toBe("")
    expect(wx.showToast).toHaveBeenCalledWith({ title: "撤回失败", icon: "none" })
  })

  test("申请写操作期间拒绝下拉刷新避免旧记录覆盖", () => {
    global.wx = {
      stopPullDownRefresh: jest.fn(),
      cloud: {
        callFunction: jest.fn()
      }
    }
    const page = createPage(loadPageDefinition())
    page.data.submitting = true

    page.onPullDownRefresh()

    expect(wx.stopPullDownRefresh).toHaveBeenCalledTimes(1)
    expect(wx.cloud.callFunction).not.toHaveBeenCalled()
  })

  test("申请说明输入启用提醒，清空时关闭，卸载只清理本页状态", () => {
    global.wx = {
      enableAlertBeforeUnload: jest.fn(),
      disableAlertBeforeUnload: jest.fn()
    }
    const page = createPage(loadPageDefinition())

    page.handleDescriptionInput({ detail: { value: "需要更正联系电话" } })
    expect(wx.enableAlertBeforeUnload).toHaveBeenCalledWith(
      expect.objectContaining({ message: "当前有未保存的修改，确定离开吗？" })
    )

    page.handleDescriptionInput({ detail: { value: "" } })
    expect(wx.disableAlertBeforeUnload).toHaveBeenCalled()

    page.handleDescriptionInput({ detail: { value: "再次输入" } })
    page.onUnload()
    expect(page._hasUnsavedChanges).toBe(false)
    expect(wx.disableAlertBeforeUnload).toHaveBeenCalledTimes(1)
  })

  test("支持 onReachBottom 触底翻页并从 storage 恢复快照秒开", () => {
    const json = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../pages/privacy-request/privacy-request.json"), "utf8"))
    expect(json.onReachBottomDistance).toBe(200)

    const page = createPage(loadPageDefinition())
    page.handleLoadMore = jest.fn()
    page.onReachBottom()
    expect(page.handleLoadMore).toHaveBeenCalledTimes(1)

    const mockSnapshot = [
      { id: "req-1", type: "access", status: "completed", createdAt: "2026-09-01" }
    ]
    global.wx = {
      getStorageSync: jest.fn((key) => {
        if (key === "privacy_requests_snapshot") return mockSnapshot
        return null
      }),
      cloud: { callFunction: jest.fn() }
    }
    const page2 = createPage(loadPageDefinition())
    page2.applyRequestList = jest.fn()
    page2.onLoad()
    expect(page2.applyRequestList).toHaveBeenCalledWith(mockSnapshot, expect.objectContaining({ page: 0, hasMore: true }))
    expect(page2.data.initialLoading).toBe(false)
    page2.onUnload()
  })
})
