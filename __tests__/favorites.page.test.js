const fs = require("fs")
const path = require("path")

function loadPageDefinition() {
  jest.resetModules()
  let definition = null
  global.Page = jest.fn((input) => {
    definition = input
  })
  require("../pages/favorites/favorites")
  return definition
}

function createPage(definition) {
  const page = {
    ...definition,
    data: {
      ...definition.data,
      favoriteSummary: {
        ...definition.data.favoriteSummary
      }
    }
  }
  page.setData = jest.fn((patch, done) => {
    page.data = {
      ...page.data,
      ...patch
    }
    if (typeof done === "function") {
      done()
    }
  })
  return page
}

describe("pages/favorites 收藏车辆视图", () => {
  test("前台重连只补发一次失败的列表请求，卸载取消请求和重连监听", () => {
    jest.useFakeTimers()
    const requests = []
    global.wx = { cloud: { callFunction: request => requests.push(request) } }
    const page = createPage(loadPageDefinition())
    const network = require("../shared/core/networkStatus")
    page.onLoad()
    requests[0].fail({ errMsg: "offline" })
    page.onHide()
    network.notifyNetworkReconnectForTest()
    expect(requests).toHaveLength(1)
    page.loadOperationConfig = jest.fn()
    page.onShow()
    requests[1].fail({ errMsg: "offline" })
    network.notifyNetworkReconnectForTest()
    network.notifyNetworkReconnectForTest()
    expect(requests).toHaveLength(3)
    page.onUnload()
    requests[2].success({ result: { ok: true, list: [{ id: "late" }] } })
    expect(page.data.list).toEqual([])
    expect(network.getNetworkState().listenerCount).toBe(0)
    expect(jest.getTimerCount()).toBe(0)
  })

  test("筛选后不足两辆不补车，替换仅接受筛选内车辆", () => {
    global.wx = { showToast: jest.fn() }
    const page = createPage(loadPageDefinition())
    const cars = ['a', 'b', 'c'].map(id => ({ id }))
    Object.assign(page.data, { list: cars, availableOnly: true, visibleList: cars.slice(0, 1) })
    page.handleOpenCompareModal()
    expect(page.data.compareModalVisible).toBe(false)
    expect(wx.showToast).toHaveBeenCalled()
    page.data.visibleList = cars.slice(0, 2)
    page.handleOpenCompareModal()
    page.handleSwitchCompareCar({ currentTarget: { dataset: { carid: 'c' } } })
    expect(page.data.compareCars).toEqual(cars.slice(0, 2))
  })

  test("矩阵与复制清单不推测参数；复制失败保留原文，重试和过期回调互不干扰", () => {
    global.wx = { showToast: jest.fn(), setClipboardData: jest.fn() }
    const page = createPage(loadPageDefinition())
    page.data.visibleList = [{ id: 'a', name: 'A', nickname: 'Blue' }, { id: 'b', name: 'B', transmission: 'manual', fuelType: 'electric' }]
    page.handleOpenCompareModal()
    expect(page.data.compareRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'transmission', val1: '待确认', val2: '手动挡' }),
      expect.objectContaining({ key: 'fuel', val1: '待确认', val2: '纯电' })
    ]))
    expect(page.data.compareRows.some(row => row.key === 'service')).toBe(false)
    page.handleCopyComparison()
    const first = wx.setClipboardData.mock.calls[0][0]
    first.fail()
    expect(page.data.comparisonCopyFallback).toBe(first.data)
    expect(first.data).not.toMatch(/Blue|自动挡|顶格|车损无忧/)
    expect(first.data).toContain('手动挡 | 纯电')
    page.handleCopyComparison()
    wx.setClipboardData.mock.calls[1][0].success()
    first.fail()
    expect(page.data.comparisonCopyFallback).toBe('')
    page.handleCopyComparison()
    page.handleCloseCompareModal()
    wx.setClipboardData.mock.calls[2][0].fail()
    expect(page.data.comparisonCopyFallback).toBe('')
  })

  test("无电话时复制失败保留原文，重试成功才提示已复制，关闭后忽略迟到结果", () => {
    global.wx = { setClipboardData: jest.fn(), showModal: jest.fn(), makePhoneCall: jest.fn() }
    const page = createPage(loadPageDefinition())
    page.data.compareCars = [{ name: "测试车一" }, { name: "测试车二" }]
    page.handleCallConsultant()
    const first = wx.setClipboardData.mock.calls[0][0]
    expect(wx.showModal).not.toHaveBeenCalled()
    first.fail()
    expect(page.data.inquiryCopyFallback).toBe(first.data)
    expect(wx.showModal).not.toHaveBeenCalled()
    page.handleCallConsultant()
    wx.setClipboardData.mock.calls[1][0].success()
    expect(page.data.inquiryCopyFallback).toBe("")
    expect(wx.showModal).toHaveBeenCalledTimes(1)
    page.handleCallConsultant()
    page.handleCloseCompareModal()
    wx.setClipboardData.mock.calls[2][0].fail()
    expect(page.data.inquiryCopyFallback).toBe("")
    expect(wx.makePhoneCall).not.toHaveBeenCalled()
  })

  test("有电话时剪贴板不可用不阻塞拨号，拨号失败不声称已复制", () => {
    global.wx = { makePhoneCall: jest.fn(), showModal: jest.fn() }
    const page = createPage(loadPageDefinition())
    page.data.compareCars = [{ name: "测试车" }]
    page.data.servicePhone = "18800000000"
    page.handleCallConsultant()
    const call = wx.makePhoneCall.mock.calls[0][0]
    expect(call.phoneNumber).toBe(page.data.servicePhone)
    call.fail({ errMsg: "failed" })
    expect(wx.showModal.mock.calls[0][0].content).not.toContain("已复制")
    expect(page.data.inquiryCopyFallback).toContain("测试车")
  })

  test("缩略图失败只影响当前比较车辆，不污染收藏或覆盖换车结果", () => {
    const page = createPage(loadPageDefinition())
    page.data.list = [{ id: 'a', cover: 'a.jpg' }, { id: 'b', cover: 'b.jpg' }]
    page.data.compareCars = page.data.list.slice()
    page.data.compareModalVisible = true
    const fail = (id, src) => page.handleCompareCoverError({ currentTarget: { dataset: { id, src } } })
    fail('b', 'old.jpg')
    fail('old', 'b.jpg')
    expect(page.setData).not.toHaveBeenCalled()
    fail('b', 'b.jpg')
    expect(page.data.compareCars[1].compareCoverFailed).toBe(true)
    expect(page.data.compareCars[0].compareCoverFailed).toBeUndefined()
    expect(page.data.list[1].compareCoverFailed).toBeUndefined()
  })

  test("忽略旧海报错误，当前预览失败才切换到重新生成", () => {
    const page = createPage(loadPageDefinition())
    page.data.comparePosterVisible = true
    page.data.comparePosterImagePath = 'new.png'
    const fail = src => page.handleComparePosterError({ currentTarget: { dataset: { src } } })
    fail('old.png')
    expect(page.data.comparePosterImagePath).toBe('new.png')
    fail('new.png')
    expect(page.data).toMatchObject({ comparePosterVisible: true, comparePosterGenerating: false, comparePosterImagePath: '' })
  })

  test.each(["empty", "missing", "network", "timeout", "invalidated"])("配置 %s 后不再拨打或复制旧客服电话", (outcome) => {
    jest.useFakeTimers()
    const requests = []
    global.wx = {
      cloud: { callFunction: jest.fn((options) => requests.push(options)) },
      makePhoneCall: jest.fn(), setClipboardData: jest.fn(), showModal: jest.fn()
    }
    const page = createPage(loadPageDefinition())
    page.data.compareCars = [{ id: "a", name: "A" }, { id: "b", name: "B" }]
    page.loadOperationConfig({ force: true })
    requests[0].success({ result: { ok: true, config: { servicePhone: "18800001111" } } })
    page.loadOperationConfig({ force: true })
    if (outcome === "network") requests[1].fail(new Error("offline"))
    else if (outcome === "timeout") jest.advanceTimersByTime(10000)
    else if (outcome === "invalidated") require("../shared/services/operationConfigRequest").clearOperationConfigCache()
    else requests[1].success({ result: { ok: true, config: outcome === "empty" ? { servicePhone: "" } : {} } })
    expect(page.data.servicePhone).toBe("")
    page.handleCallConsultant()
    page.handleCopyComparison()
    expect(wx.makePhoneCall).not.toHaveBeenCalled()
    expect(wx.setClipboardData.mock.calls.every(([args]) => !args.data.includes("18800001111"))).toBe(true)
    page.onUnload()
    expect(jest.getTimerCount()).toBe(0)
  })

  test("返回收藏页读取最新配置并关闭包含已撤销电话的旧海报", () => {
    const requests = []
    global.wx = { nextTick: (callback) => callback(), cloud: { callFunction: jest.fn((options) => requests.push(options)) } }
    const page = createPage(loadPageDefinition())
    page.fetchList = jest.fn()
    page.onLoad()
    page.onShow()
    expect(requests).toHaveLength(1)
    requests[0].success({ result: { ok: true, revision: 1, config: { servicePhone: "18800001111" } } })
    page.data.comparePosterVisible = true
    page.data.comparePosterImagePath = "wxfile://old-phone.png"
    page.onHide()
    require("../shared/services/operationConfigRequest").requestOperationConfig({ force: true })
    requests[1].success({ result: { ok: true, revision: 2, config: { servicePhone: "" } } })
    page.onShow()
    expect(page.data.servicePhone).toBe("")
    expect(page.data.comparePosterVisible).toBe(false)
    expect(requests).toHaveLength(2)
    page.onUnload()
  })

  test("下拉刷新强制更新客服配置，迟到请求及卸载后回调不能回写", () => {
    jest.useFakeTimers()
    const requests = []
    global.wx = { stopPullDownRefresh: jest.fn(), cloud: { callFunction: jest.fn((options) => requests.push(options)) } }
    const page = createPage(loadPageDefinition())
    page.fetchList = jest.fn(({ done }) => done())
    page.loadOperationConfig()
    page.onPullDownRefresh()
    expect(requests).toHaveLength(2)
    requests[1].success({ result: { ok: true, config: { servicePhone: "18800002222" } } })
    requests[0].success({ result: { ok: true, config: { servicePhone: "18800001111" } } })
    expect(page.data.servicePhone).toBe("18800002222")
    expect(wx.stopPullDownRefresh).toHaveBeenCalledTimes(1)
    page.onPullDownRefresh()
    expect(requests).toHaveLength(3)
    page.onUnload()
    page.setData.mockClear()
    requests[2].success({ result: { ok: true, config: { servicePhone: "18800003333" } } })
    expect(page.setData).not.toHaveBeenCalled()
    expect(jest.getTimerCount()).toBe(0)
  })

  test.each(["network", "timeout", "server"])("撤销在%s失败后保留新的重试窗口", (failure) => {
    jest.useFakeTimers()
    const requests = []
    global.wx = { showToast: jest.fn(), cloud: { callFunction: jest.fn((options) => requests.push(options)) } }
    const page = createPage(loadPageDefinition())
    page.applyFavoriteList([{ id: "car", status: "idle" }])
    page.removeFavorite("car")
    requests[0].success({ result: { ok: true } })
    page.handleUndoRemove()
    jest.advanceTimersByTime(6000)
    expect(page.data.undoFavorite.car.id).toBe("car")
    if (failure === "timeout") jest.advanceTimersByTime(6000)
    else if (failure === "server") requests[1].success({ result: { ok: false } })
    else requests[1].fail({ errMsg: "network" })
    expect(page.data.undoingFavorite).toBe(false)
    expect(page.data.undoFavorite.car.id).toBe("car")
    page.handleUndoRemove()
    requests[2].success({ result: { ok: true } })
    expect(page.data.list.map((car) => car.id)).toEqual(["car"])
    expect(page.data.undoFavorite).toBeNull()
    page.onUnload()
    expect(jest.getTimerCount()).toBe(0)
  })

  test("删除已加载收藏后继续加载不会漏掉分页边界车辆", () => {
    jest.useFakeTimers()
    const serverCars = ["a", "b", "c", "d"].map((id) => ({ id, name: id, status: "idle" }))
    global.wx = { showToast: jest.fn(), setStorageSync: jest.fn(), cloud: { callFunction: jest.fn(({ name, data, success }) => {
      if (name === "favoriteSet") {
        serverCars.splice(serverCars.findIndex((car) => car.id === data.vehicleId), 1)
        success({ result: { ok: true } })
      } else {
        const start = data.page * data.pageSize
        success({ result: { ok: true, page: data.page, list: serverCars.slice(start, start + data.pageSize), hasMore: start + data.pageSize < serverCars.length } })
      }
    }) } }
    const page = createPage(loadPageDefinition())
    page.data.pageSize = 2
    page.fetchList()
    expect(page.data.list.map((car) => car.id)).toEqual(["a", "b"])
    page.removeFavorite("a")
    page.handleLoadMore()
    expect(wx.cloud.callFunction.mock.calls[2][0].data.page).toBe(0)
    expect(page.data.list.map((car) => car.id)).toEqual(["b", "c"])
    page.handleLoadMore()
    expect(page.data.list.map((car) => car.id)).toEqual(["b", "c", "d"])
    page.onUnload()
  })

  test("撤销与取消收藏互斥，避免并发回调覆盖另一笔撤销", () => {
    global.wx = { cloud: { callFunction: jest.fn() }, showModal: jest.fn() }
    const page = createPage(loadPageDefinition())
    page.data.undoingFavorite = true
    page.handleRemove({ currentTarget: { dataset: { id: "other" } } })
    page.removeFavorite("other")
    expect(wx.showModal).not.toHaveBeenCalled()
    expect(wx.cloud.callFunction).not.toHaveBeenCalled()
    page.data.undoingFavorite = false
    page.data.removingId = "other"
    page.data.undoFavorite = { car: { id: "old" } }
    page.handleUndoRemove()
    expect(wx.cloud.callFunction).not.toHaveBeenCalled()
    page.onUnload()
  })

  afterEach(() => {
    jest.useRealTimers()
    delete global.Page
    delete global.wx
    delete global.getCurrentPages
  })

  test("未知或缺失状态的收藏保留展示但不算可预约", () => {
    const page = createPage(loadPageDefinition())
    page.applyFavoriteList([
      { id: "available", status: "idle" },
      { id: "unknown", status: "unexpected" },
      { id: "missing" }
    ])
    expect(page.data.list.slice(1).map((car) => car.statusText)).toEqual(["状态待确认", "状态待确认"])
    expect(page.data.favoriteSummary).toEqual({ total: 3, available: 1 })
    page.handleFilterTap({ currentTarget: { dataset: { mode: "available" } } })
    expect(page.data.visibleList.map((car) => car.id)).toEqual(["available"])
  })

  test.each(["network", "server", "timeout", "missing-list", "invalid-row"])(
    "刷新%s失败保留已加载收藏和缓存，再加载从首页恢复",
    (failure) => {
      jest.useFakeTimers()
      const requests = []
      global.wx = { setStorageSync: jest.fn(), cloud: { callFunction: jest.fn((options) => requests.push(options)) } }
      const page = createPage(loadPageDefinition())
      page.applyFavoriteList([{ id: "old", status: "idle" }], { page: 2, hasMore: true })
      const done = jest.fn()
      page.fetchList({ done })
      if (failure === "network") requests[0].fail({ errMsg: "network" })
      else if (failure === "server") requests[0].success({ result: { ok: false, message: "读取失败" } })
      else if (failure === "timeout") jest.advanceTimersByTime(15000)
      else requests[0].success({ result: { ok: true, ...(failure === "invalid-row" ? { list: [null] } : {}) } })
      expect(page.data.loadError).not.toBe("")
      expect(page.data.list.map((car) => car.id)).toEqual(["old"])
      expect(page.data.page).toBe(2)
      expect(page.data.loading).toBe(false)
      expect(done).toHaveBeenCalledTimes(1)
      expect(wx.setStorageSync).not.toHaveBeenCalled()
      page.handleLoadMore()
      expect(requests[1].data.page).toBe(0)
      requests[1].success({ result: { ok: true, page: 0, list: [], hasMore: false } })
      expect(page.data.list).toEqual([])
      expect(page.data.loadError).toBe("")
      expect(wx.setStorageSync).toHaveBeenLastCalledWith("favorites_last_snapshot", [])
      page.onUnload()
      expect(jest.getTimerCount()).toBe(0)
    }
  )

  test.each(["remove", "undo"])("%s在切页后回调不会弹出提示，仍正确结束请求", (action) => {
    jest.useFakeTimers()
    const requests = []
    global.wx = { showToast: jest.fn(), cloud: { callFunction: jest.fn((options) => requests.push(options)) } }
    const page = createPage(loadPageDefinition())
    global.getCurrentPages = () => [page]
    page.applyFavoriteList([{ id: "car", status: "idle" }])
    const startAction = () => {
      if (action === "remove") page.removeFavorite("car")
      else {
        page.data.undoFavorite = { car: { id: "car", status: "idle" }, index: 0 }
        page.handleUndoRemove()
      }
    }
    for (const result of ["network", "server", "timeout", "success"]) {
      startAction()
      global.getCurrentPages = () => [page, {}]
      const request = requests[requests.length - 1]
      if (result === "network") request.fail({ errMsg: "network" })
      else if (result === "timeout") jest.advanceTimersByTime(12000)
      else request.success({ result: { ok: result === "success" } })
      expect(page.data.removingId).toBe("")
      expect(page.data.undoingFavorite).toBe(false)
      expect(wx.showToast).not.toHaveBeenCalled()
      global.getCurrentPages = () => [page]
    }
    expect(page.data.list.map((car) => car.id)).toEqual(action === "remove" ? [] : ["car"])
    page.onUnload()
    expect(jest.getTimerCount()).toBe(0)
  })

  test("追加页失败后保留页码，重试追加不会跳过失败页", () => {
    const requests = []
    global.wx = { cloud: { callFunction: jest.fn((options) => requests.push(options)) } }
    const page = createPage(loadPageDefinition())
    page.applyFavoriteList([{ id: "first", status: "idle" }], { page: 0, hasMore: true })
    page.handleLoadMore()
    requests[0].fail({ errMsg: "network" })
    expect(page.data.list.map((car) => car.id)).toEqual(["first"])
    expect(page.data.page).toBe(0)
    expect(page.data.loadError).toBe("network")
    page.handleLoadMore()
    expect(requests[1].data.page).toBe(1)
    requests[1].success({ result: { ok: true, page: 1, list: [{ id: "second", status: "idle" }], hasMore: false } })
    expect(page.data.list.map((car) => car.id)).toEqual(["first", "second"])
    expect(page.data.loadError).toBe("")
    page.onUnload()
  })

  test("统一客户状态口径并支持只看可预约收藏", () => {
    const page = createPage(loadPageDefinition())

    page.applyFavoriteList(
      [
        {
          id: "vehicle-idle",
          status: "idle",
          statusText: "在库"
        },
        {
          id: "vehicle-active",
          status: "active",
          statusText: "在用"
        },
        {
          id: "vehicle-maintenance",
          status: "maintenance"
        }
      ],
      {
        page: 0,
        hasMore: false
      }
    )

    expect(page.data.list.map((item) => item.statusText)).toEqual([
      "可预约",
      "使用中",
      "维护中"
    ])
    expect(page.data.favoriteSummary).toEqual({
      total: 3,
      available: 1
    })

    page.handleFilterTap({
      currentTarget: {
        dataset: {
          mode: "available"
        }
      }
    })

    expect(page.data.availableOnly).toBe(true)
    expect(page.data.visibleList.map((item) => item.id)).toEqual(["vehicle-idle"])

    page.handleShowAll()

    expect(page.data.availableOnly).toBe(false)
    expect(page.data.visibleList).toHaveLength(3)
  })

  test("收藏筛选偏好支持本地持久化与启动恢复", () => {
    const storage = {}
    global.wx = {
      getStorageSync: jest.fn((key) => storage[key] || false),
      setStorageSync: jest.fn((key, value) => {
        storage[key] = value
      })
    }

    const page = createPage(loadPageDefinition())
    page.applyFavoriteList([
      { id: "v1", status: "idle", statusText: "可预约" },
      { id: "v2", status: "rented", statusText: "使用中" }
    ])

    // 1. 切换为只看可预约时写入存储
    page.handleFilterTap({
      currentTarget: {
        dataset: {
          mode: "available"
        }
      }
    })
    expect(global.wx.setStorageSync).toHaveBeenCalledWith("favorite_available_only_preference", true)
    expect(storage.favorite_available_only_preference).toBe(true)
    expect(page.data.availableOnly).toBe(true)

    // 2. 模拟重新加载页面，恢复偏好为只看可预约
    const freshPage = createPage(loadPageDefinition())
    freshPage.restoreFilterPreference()
    expect(freshPage.data.availableOnly).toBe(true)

    // 3. 点击查看全部，重置存储为 false
    freshPage.handleShowAll()
    expect(global.wx.setStorageSync).toHaveBeenCalledWith("favorite_available_only_preference", false)
    expect(storage.favorite_available_only_preference).toBe(false)
    expect(freshPage.data.availableOnly).toBe(false)
  })

  test("首次加载展示与车辆卡片一致的收藏骨架", () => {
    const pageDir = path.resolve(__dirname, "../pages/favorites")
    const wxmlSource = fs.readFileSync(path.join(pageDir, "favorites.wxml"), "utf8")
    const wxssSource = fs.readFileSync(path.join(pageDir, "favorites.wxss"), "utf8")

    expect(wxmlSource).toContain("favorite-skeleton-card")
    expect(wxmlSource).toContain("favorite-skeleton-status")
    expect(wxmlSource).toContain("favorite-skeleton-price-value")
    expect(wxmlSource).toContain('aria-hidden="true"')
    expect(wxssSource).toContain("@keyframes favorite-skeleton-pulse")
    expect(wxssSource).toContain("@keyframes favorite-skeleton-sweep")
    expect(wxssSource).not.toContain(".loading-card")
  })

  test("收藏页高频操作使用对应原生图标", () => {
    const pageDir = path.resolve(__dirname, "../pages/favorites")
    const wxmlSource = fs.readFileSync(path.join(pageDir, "favorites.wxml"), "utf8")
    const wxssSource = fs.readFileSync(path.join(pageDir, "favorites.wxss"), "utf8")

    expect(wxmlSource).toContain("favorite-retry-native-icon")
    expect(wxmlSource).toContain("remove-favorite-native-icon")
    expect(wxmlSource).toContain("favorite-list-native-icon")
    expect(wxmlSource).toContain("favorite-more-native-icon")
    expect(wxmlSource).toContain("favorite-garage-native-icon")
    expect(wxmlSource).toContain("favorite-complete-native-icon")
    expect(wxmlSource).toContain('aria-pressed="{{!availableOnly}}"')
    expect(wxmlSource).toContain('aria-pressed="{{availableOnly}}"')
    expect(wxmlSource).toContain('aria-label="全部收藏，{{favoriteSummary.total}} 辆"')
    expect(wxmlSource).toContain('aria-label="只看可预约，{{favoriteSummary.available}} 辆"')
    expect(wxmlSource).toContain('aria-role="group"')
    expect(wxmlSource).toContain("filter-count-active")
    expect(wxmlSource).toContain('hover-class="filter-button-pressed"')
    expect(wxmlSource).toContain("{{removingId === item.id ? '正在取消' : '取消收藏'}}")
    expect(wxmlSource).toContain("{{loading ? '正在加载' : '加载更多收藏'}}")
    expect(wxmlSource).toContain("'正在取消收藏车辆 ' + item.name")
    expect(wxmlSource).not.toContain('bindtap="handleRetry">重新加载</button>')
    expect(wxssSource).toContain(".favorite-action-content")
    expect(wxssSource).toContain(".remove-favorite-heart")
    expect(wxssSource).toContain(".filter-button-pressed")
    expect(wxssSource).toContain(".filter-button-content")
    expect(wxssSource).toContain(".filter-count-active")
    expect(wxmlSource).toContain("remove-button-pressed")
    expect(wxssSource).toContain(".remove-button-pressed")
  })

  test("收藏列表无响应时退出骨架屏并结束下拉刷新", () => {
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
    expect(page.data.loading).toBe(true)

    jest.advanceTimersByTime(15 * 1000)
    expect(page.data.initialLoading).toBe(false)
    expect(page.data.loading).toBe(false)
    expect(page.data.loadError).toBe("收藏列表加载超时，请检查网络后重试")
    expect(done).toHaveBeenCalledTimes(1)

    lateSuccess({ result: { ok: true, list: [{ id: "late-car" }], hasMore: false } })
    expect(page.data.list).toEqual([])
  })

  test("收藏列表刷新后忽略旧分页请求的迟到结果", () => {
    const requests = []
    global.wx = {
      cloud: {
        callFunction: jest.fn((options) => {
          requests.push(options)
        })
      }
    }
    const page = createPage(loadPageDefinition())
    page.data.list = [{ id: "existing-car", status: "available" }]
    page.data.visibleList = page.data.list.slice()
    page.data.page = 0
    page.data.hasMore = true

    page.fetchList({ append: true })
    page.fetchList()
    requests[1].success({
      result: { ok: true, page: 0, hasMore: false, list: [{ id: "fresh-car", status: "idle" }] }
    })
    requests[0].success({
      result: { ok: true, page: 1, hasMore: false, list: [{ id: "stale-car", status: "idle" }] }
    })

    expect(page.data.list.map((item) => item.id)).toEqual(["fresh-car"])
    expect(page.data.loading).toBe(false)
  })

  test("收藏列表调用同步异常时安全进入重试状态", () => {
    global.wx = {
      cloud: {
        callFunction: jest.fn(() => {
          throw new Error("cloud sdk crashed")
        })
      }
    }
    const page = createPage(loadPageDefinition())

    expect(() => page.fetchList()).not.toThrow()
    expect(page.data.initialLoading).toBe(false)
    expect(page.data.loading).toBe(false)
    expect(page.data.loadError).toBe("cloud sdk crashed")
  })

  test("取消收藏先确认并同步更新概览", () => {
    global.wx = {
      showModal: jest.fn(({ success }) => success({ confirm: true })),
      showToast: jest.fn(),
      cloud: {
        callFunction: jest.fn(({ success, complete }) => {
          success({
            result: {
              ok: true
            }
          })
          complete()
        })
      }
    }
    const page = createPage(loadPageDefinition())
    page.applyFavoriteList([
      {
        id: "vehicle-idle",
        status: "available"
      },
      {
        id: "vehicle-active",
        status: "rented"
      }
    ])

    page.handleRemove({
      currentTarget: {
        dataset: {
          id: "vehicle-idle"
        }
      }
    })

    expect(wx.showModal).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "取消收藏",
        confirmText: "确认取消"
      })
    )
    expect(wx.cloud.callFunction).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "favoriteSet",
        data: {
          vehicleId: "vehicle-idle",
          favorited: false
        }
      })
    )
    expect(page.data.list.map((item) => item.id)).toEqual(["vehicle-active"])
    expect(page.data.favoriteSummary).toEqual({
      total: 1,
      available: 0
    })
    expect(page.data.removingId).toBe("")
    page.onUnload()
  })

  test("取消收藏后五秒内可以撤销并恢复原位置", () => {
    jest.useFakeTimers()
    global.wx = {
      showModal: jest.fn(({ success }) => success({ confirm: true })),
      showToast: jest.fn(),
      cloud: {
        callFunction: jest.fn(({ success, complete }) => {
          success({ result: { ok: true } })
          complete()
        })
      }
    }
    const page = createPage(loadPageDefinition())
    page.applyFavoriteList([
      { id: "first", name: "第一辆", status: "available" },
      { id: "second", name: "第二辆", status: "available" }
    ])

    page.handleRemove({ currentTarget: { dataset: { id: "first" } } })
    expect(page.data.undoFavorite.car.id).toBe("first")
    expect(page.data.list.map((item) => item.id)).toEqual(["second"])

    page.handleUndoRemove()

    expect(wx.cloud.callFunction).toHaveBeenLastCalledWith(expect.objectContaining({
      data: { vehicleId: "first", favorited: true }
    }))
    expect(page.data.list.map((item) => item.id)).toEqual(["first", "second"])
    expect(page.data.undoFavorite).toBeNull()
  })

  test("取消收藏无响应时恢复按钮并忽略迟到成功", () => {
    jest.useFakeTimers()
    let lateSuccess
    global.wx = {
      showToast: jest.fn(),
      cloud: {
        callFunction: jest.fn(({ success }) => {
          lateSuccess = success
        })
      }
    }
    const page = createPage(loadPageDefinition())
    page.applyFavoriteList([{ id: "favorite-timeout", name: "超时车辆", status: "available" }])

    page.removeFavorite("favorite-timeout")
    expect(page.data.removingId).toBe("favorite-timeout")

    jest.advanceTimersByTime(12 * 1000)
    expect(page.data.removingId).toBe("")
    expect(page.data.list.map((item) => item.id)).toEqual(["favorite-timeout"])
    expect(wx.showToast).toHaveBeenCalledWith({ title: "取消收藏超时，请重试", icon: "none" })

    lateSuccess({ result: { ok: true } })
    expect(page.data.list.map((item) => item.id)).toEqual(["favorite-timeout"])
    expect(page.data.undoFavorite).toBeNull()
  })

  test("撤销收藏无响应时保留撤销入口并忽略迟到成功", () => {
    jest.useFakeTimers()
    let lateSuccess
    global.wx = {
      showToast: jest.fn(),
      cloud: {
        callFunction: jest.fn(({ success }) => {
          lateSuccess = success
        })
      }
    }
    const page = createPage(loadPageDefinition())
    page.data.undoFavorite = {
      car: { id: "undo-timeout", name: "待恢复车辆", status: "available" },
      index: 0
    }

    page.handleUndoRemove()
    expect(page.data.undoingFavorite).toBe(true)

    jest.advanceTimersByTime(12 * 1000)
    expect(page.data.undoingFavorite).toBe(false)
    expect(page.data.undoFavorite.car.id).toBe("undo-timeout")
    expect(wx.showToast).toHaveBeenCalledWith({ title: "撤销超时，请重试", icon: "none" })

    lateSuccess({ result: { ok: true } })
    expect(page.data.list).toEqual([])
    expect(page.data.undoFavorite.car.id).toBe("undo-timeout")
  })

  test("收藏变更期间拒绝下拉刷新避免旧列表覆盖", () => {
    global.wx = {
      stopPullDownRefresh: jest.fn(),
      cloud: {
        callFunction: jest.fn()
      }
    }
    const page = createPage(loadPageDefinition())
    page.data.removingId = "vehicle-mutating"

    page.onPullDownRefresh()

    expect(wx.stopPullDownRefresh).toHaveBeenCalledTimes(1)
    expect(wx.cloud.callFunction).not.toHaveBeenCalled()
  })

  test("取消收藏同步异常时安全恢复可重试状态", () => {
    global.wx = {
      showToast: jest.fn(),
      cloud: {
        callFunction: jest.fn(() => {
          throw new Error("cloud sdk crashed")
        })
      }
    }
    const page = createPage(loadPageDefinition())
    page.applyFavoriteList([{ id: "favorite-error", status: "available" }])

    expect(() => page.removeFavorite("favorite-error")).not.toThrow()
    expect(page.data.removingId).toBe("")
    expect(page.data.list.map((item) => item.id)).toEqual(["favorite-error"])
    expect(wx.showToast).toHaveBeenCalledWith({ title: "取消收藏失败", icon: "none" })
  })

  test("onReachBottom 自动触发 handleLoadMore 分页加载", () => {
    const page = createPage(loadPageDefinition())
    page.handleLoadMore = jest.fn()
    page.onReachBottom()
    expect(page.handleLoadMore).toHaveBeenCalledTimes(1)

    const json = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../pages/favorites/favorites.json"), "utf8"))
    expect(json.onReachBottomDistance).toBe(200)
  })

  test("冷启动时优先从 storage 恢复 favorites_last_snapshot 实现 0ms 秒开", () => {
    const mockFavorites = [{ id: "fav-porsche", name: "Porsche 911", status: "available" }]
    global.wx = {
      getStorageSync: jest.fn((key) => {
        if (key === "favorites_last_snapshot") return mockFavorites
        return null
      }),
      cloud: { callFunction: jest.fn() }
    }
    const page = createPage(loadPageDefinition())
    page.applyFavoriteList = jest.fn()
    page.onLoad()
    expect(page.applyFavoriteList).toHaveBeenCalledWith(mockFavorites, expect.objectContaining({ page: 0, hasMore: true }))
    expect(page.data.initialLoading).toBe(false)
    page.onUnload()
  })
})
