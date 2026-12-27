const fs = require("fs")
const path = require("path")
const activePages = []

jest.mock("../shared/services/analytics", () => ({
  trackEvent: jest.fn()
}))

function loadPageDefinition() {
  jest.resetModules()
  let definition = null
  global.Page = jest.fn((input) => {
    definition = input
  })
  require("../pages/garage/garage")
  return definition
}

function createPage(definition) {
  const page = {
    ...definition,
    data: {
      ...definition.data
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
  activePages.push(page)
  return page
}

describe("pages/garage 首页车辆筛选", () => {
  afterEach(() => {
    activePages.splice(0).forEach((page) => page.onUnload())
    jest.useRealTimers()
    delete global.Page
    delete global.wx
  })

  test("首页忠实展示管理员已保存文案，不因匹配旧文本而替换", () => {
    const page = createPage(loadPageDefinition())
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ success }) => {
          success({
            result: {
              ok: true,
              config: {
                garagePageSubtitle: "后台车辆资料已接入首页展示，上传封面后会同步展示到车库首页"
              }
            }
          })
        })
      }
    }

    page.loadOperationConfig()

    expect(page.data.pageSubtitle).toBe("后台车辆资料已接入首页展示，上传封面后会同步展示到车库首页")
  })

  test("availability filter and vehicle list use independent conditional chains", () => {
    const wxml = fs.readFileSync(
      path.resolve(__dirname, "../pages/garage/garage.wxml"),
      "utf8"
    )

    expect(wxml).toContain('class="garage-skeleton" wx:if="{{initialLoading && !cars.length}}"')
    expect(wxml).toContain('class="empty-state" wx:elif="{{loadError && !loadingCars && !searchDebouncing}}"')
    expect(wxml).toContain('class="car-list" wx:elif="{{filteredCars.length}}"')
    expect(wxml).toMatch(/wx:elif="\{\{searchDebouncing \|\| loadingCars\}\}"[^\n]*<\/view>\s*<view class="empty-state" wx:else>/)
    expect(wxml).toContain('aria-pressed="{{currentCategory === item.id}}"')
    expect(wxml).toContain('scroll-into-view="garage-category-{{currentCategory}}"')
    expect(wxml).toContain('id="garage-category-{{item.id}}"')
    expect(wxml).toContain('class="horizontal-scroll-cue"')
    expect(wxml).toContain('aria-pressed="{{availableOnly}}"')
    expect(wxml).toContain(`data-mode="{{availableOnly ? 'all' : 'available'}}"`)
    expect(wxml).not.toMatch(/CURRENT COLLECTION|garage-quick-chips-bar|garage-guide-track/)
    expect(wxml).toContain('url="/pages/content-page/content-page?type=scenarios"')
  })

  test("搜索与顾问入口使用原生图标而非字符占位", () => {
    const wxml = fs.readFileSync(
      path.resolve(__dirname, "../pages/garage/garage.wxml"),
      "utf8"
    )

    expect(wxml).toContain('class="search-symbol"')
    expect(wxml).toContain('aria-label="拨打专属顾问电话"')
    expect(wxml).not.toContain("⌕")
    expect(wxml).not.toContain("⌁")
  })

  test("加载与空结果状态使用原生反馈和操作图标", () => {
    const pageDir = path.resolve(__dirname, "../pages/garage")
    const wxml = fs.readFileSync(path.join(pageDir, "garage.wxml"), "utf8")
    const wxss = fs.readFileSync(path.join(pageDir, "garage.wxss"), "utf8")

    expect(wxml).toContain("garage-error-native-icon")
    expect(wxml).toContain("garage-search-empty-native-icon")
    expect(wxml).toContain("garage-filter-empty-native-icon")
    expect(wxml).toContain("garage-empty-native-icon")
    expect(wxml).toContain("garage-retry-native-icon")
    expect(wxml).toContain("garage-more-native-icon")
    expect(wxml).toContain("garage-clear-native-icon")
    expect(wxml).toContain("garage-status-native-icon")
    expect(wxml).toContain("garage-complete-native-icon")
    expect(wxml).toContain("disabled=\"{{loadingCars || searchDebouncing}}\"")
    expect(wxml).toContain("{{searchDebouncing ? '正在搜索…' : loadingCars ? '正在加载' : '加载更多车辆'}}")
    expect(wxml).toContain("搜索会覆盖全部在库车辆")
    expect(wxml).not.toContain('bindtap="handleRetryLoad">重新加载</button>')
    expect(wxss).toContain(".garage-action-content")
    expect(wxss).toContain(".garage-state-icon")
    expect(wxss).toContain(".availability-option-pressed")
    expect(wxss).toContain(".availability-filter-native-icon")
    expect(wxss).toContain(".horizontal-scroll-cue-arrow")
  })

  test("客户侧使用友好状态文案并可只看可预约车辆", () => {
    const page = createPage(loadPageDefinition())
    page.applyCars(
      [
        {
          id: "vehicle-idle",
          category: "luxury_sedan",
          status: "idle",
          sort: 1
        },
        {
          id: "vehicle-active",
          category: "luxury_sedan",
          status: "active",
          sort: 2
        },
        {
          id: "vehicle-maintenance",
          category: "city_suv",
          status: "maintenance",
          sort: 3
        }
      ],
      {
        page: 0,
        total: 3,
        truncated: false,
        hasMore: false
      }
    )

    expect(page.data.cars.map((item) => item.statusText)).toEqual([
      "可预约",
      "使用中",
      "维护中"
    ])
    expect(page.data.categorySummary).toMatchObject({
      total: 3,
      available: 1
    })

    page.handleAvailabilityFilterTap({
      currentTarget: {
        dataset: {
          mode: "available"
        }
      }
    })

    expect(page.data.availableOnly).toBe(true)
    expect(page.data.filteredCars.map((item) => item.id)).toEqual(["vehicle-idle"])
    expect(page.data.searchResultCount).toBe(1)
    const wxml = fs.readFileSync(path.resolve(__dirname, "../pages/garage/garage.wxml"), "utf8")
    expect(wxml.match(/class="list-count">\{\{([^}]+)\}\}/)[1]).toBe("searchResultCount")
    expect(page.data.categorySummary).toMatchObject({
      total: 3,
      available: 1
    })

    page.handleShowAllStatuses()

    expect(page.data.availableOnly).toBe(false)
    expect(page.data.filteredCars).toHaveLength(3)
    expect(page.data.searchResultCount).toBe(3)
  })

  test("车型搜索可与分类和可预约状态组合筛选", () => {
    const page = createPage(loadPageDefinition())
    page.applyCars(
      [
        {
          id: "porsche-911",
          name: "Porsche 911 Carrera",
          nickname: "赛道之星",
          brand: "Porsche",
          category: "supercar",
          status: "idle",
          tags: ["跑车", "自动挡"]
        },
        {
          id: "porsche-cayenne",
          name: "Porsche Cayenne",
          brand: "Porsche",
          category: "city_suv",
          status: "active",
          tags: ["SUV"]
        },
        {
          id: "bmw-x7",
          name: "BMW X7",
          brand: "BMW",
          category: "city_suv",
          status: "idle",
          tags: ["SUV"]
        }
      ],
      {
        page: 0,
        total: 3,
        truncated: false,
        hasMore: false
      }
    )

    page.handleSearchInput({
      detail: {
        value: "porsche"
      }
    })
    expect(page.data.filteredCars.map((item) => item.id)).toEqual([
      "porsche-911",
      "porsche-cayenne"
    ])
    expect(page.data.searchResultCount).toBe(2)

    page.handleAvailabilityFilterTap({
      currentTarget: {
        dataset: {
          mode: "available"
        }
      }
    })
    expect(page.data.filteredCars.map((item) => item.id)).toEqual(["porsche-911"])

    page.handleClearSearch()
    expect(page.data.searchKeyword).toBe("")
    expect(page.data.filteredCars.map((item) => item.id)).toEqual(["porsche-911", "bmw-x7"])
  })

  test("输入关键词后防抖请求服务端全量搜索并携带组合筛选", () => {
    jest.useFakeTimers()
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ success }) => success({
          result: {
            ok: true,
            page: 0,
            total: 1,
            searchedTotal: 1,
            categoryTotal: 1,
            availableCount: 1,
            categoryCounts: { all: 1, supercar: 1 },
            hasMore: false,
            list: [{ id: "remote-911", name: "Porsche 911", category: "supercar", status: "available" }]
          }
        }))
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition())
    page.data.currentCategory = "supercar"
    page.data.availableOnly = true

    page.handleSearchInput({ detail: { value: "Porsche" } })
    expect(wx.cloud.callFunction).not.toHaveBeenCalled()

    jest.advanceTimersByTime(350)

    expect(wx.cloud.callFunction).toHaveBeenCalledWith(expect.objectContaining({
      name: "garageVehicleList",
      data: expect.objectContaining({
        keyword: "Porsche",
        category: "supercar",
        availableOnly: true
      })
    }))
    expect(page.data.filteredCars.map((item) => item.id)).toEqual(["remote-911"])
    expect(page.data.searchResultCount).toBe(1)
  })

  test("搜索防抖期间禁止加载旧分页并从第一页请求", () => {
    jest.useFakeTimers()
    global.wx = {
      cloud: {
        callFunction: jest.fn()
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition())
    page.data.page = 3
    page.data.hasMore = true

    page.handleSearchInput({ detail: { value: "Ferrari" } })
    page.handleLoadMore()

    expect(wx.cloud.callFunction).not.toHaveBeenCalled()
    jest.advanceTimersByTime(350)
    expect(wx.cloud.callFunction).toHaveBeenCalledTimes(1)
    expect(wx.cloud.callFunction).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        page: 0,
        keyword: "Ferrari"
      })
    }))
  })

  test("搜索防抖期间切换分类会接管请求且不重复搜索", () => {
    jest.useFakeTimers()
    global.wx = {
      cloud: {
        callFunction: jest.fn()
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition())

    page.handleSearchInput({ detail: { value: "Porsche" } })
    page.handleCategoryTap({ currentTarget: { dataset: { categoryId: "supercar" } } })

    expect(wx.cloud.callFunction).toHaveBeenCalledTimes(1)
    expect(wx.cloud.callFunction).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        page: 0,
        keyword: "Porsche",
        category: "supercar"
      })
    }))
    jest.advanceTimersByTime(350)
    expect(wx.cloud.callFunction).toHaveBeenCalledTimes(1)
  })

  test("首页云函数无响应时结束骨架屏并提供重试入口", () => {
    jest.useFakeTimers()
    const page = createPage(loadPageDefinition())
    global.wx = {
      cloud: {
        callFunction: jest.fn()
      },
      showToast: jest.fn()
    }

    page.loadCars()
    expect(page.data.loadingCars).toBe(true)

    jest.advanceTimersByTime(15 * 1000)

    expect(page.data.loadingCars).toBe(false)
    expect(page.data.initialLoading).toBe(false)
    expect(page.data.loadError).toBe(true)
    expect(page.data.loadErrorText).toBe("加载超时，请检查网络后重试")
  })

  test("首页超时后忽略迟到的成功回调", () => {
    jest.useFakeTimers()
    let lateSuccess
    const page = createPage(loadPageDefinition())
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ success }) => {
          lateSuccess = success
        })
      },
      showToast: jest.fn()
    }

    page.loadCars()
    jest.advanceTimersByTime(15 * 1000)
    lateSuccess({
      result: {
        ok: true,
        page: 0,
        total: 1,
        hasMore: false,
        list: [{ id: "late-car", status: "idle" }]
      }
    })

    expect(page.data.loadError).toBe(true)
    expect(page.data.cars).toEqual([])
  })

  test("加载更多超时时保留已有车辆并结束按钮加载态", () => {
    jest.useFakeTimers()
    const page = createPage(loadPageDefinition())
    page.data.cars = [{ id: "existing-car", status: "idle" }]
    page.data.page = 0
    page.data.hasMore = true
    global.wx = {
      cloud: {
        callFunction: jest.fn()
      },
      showToast: jest.fn()
    }

    page.loadCars({ append: true })
    jest.advanceTimersByTime(15 * 1000)

    expect(page.data.loadingCars).toBe(false)
    expect(page.data.cars).toEqual([{ id: "existing-car", status: "idle" }])
    expect(wx.showToast).toHaveBeenCalledWith({
      title: "加载超时，请重试",
      icon: "none"
    })
  })

  test("云函数同步抛错时转为可重试错误状态", () => {
    const page = createPage(loadPageDefinition())
    global.wx = {
      cloud: {
        callFunction: jest.fn(() => {
          throw new Error("cloud init failed")
        })
      },
      showToast: jest.fn()
    }

    expect(() => page.loadCars()).not.toThrow()
    expect(page.data.loadingCars).toBe(false)
    expect(page.data.loadError).toBe(true)
    expect(page.data.loadErrorText).toBe("cloud init failed")
  })

  test("搜索关键词支持根据车辆所属交付中心城市或门店地址筛选", () => {
    const page = createPage(loadPageDefinition())
    page.data.cars = [
      { id: "car-hz", name: "保时捷 911", location: "杭州市西湖区西溪路极境车库", status: "idle", category: "sports" },
      { id: "car-sh", name: "法拉利 F8", location: "上海市浦东新区世博大道极境交付中心", status: "idle", category: "supercar" }
    ]

    page.filterCars("all", false, "杭州")
    expect(page.data.filteredCars).toHaveLength(1)
    expect(page.data.filteredCars[0].id).toBe("car-hz")

    page.filterCars("all", false, "世博大道")
    expect(page.data.filteredCars).toHaveLength(1)
    expect(page.data.filteredCars[0].id).toBe("car-sh")
  })

  test("车库首页下拉刷新重置数据并在完成时关闭刷新动画，忙碌时互斥", () => {
    let carsSuccess
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ name, success }) => {
          if (name === "garageVehicleList") {
            carsSuccess = success
          }
        })
      },
      showToast: jest.fn(),
      stopPullDownRefresh: jest.fn()
    }
    const page = createPage(loadPageDefinition())
    page.loadOperationConfig = jest.fn()

    page.onPullDownRefresh()
    expect(page.data.loadingCars).toBe(true)
    expect(page.loadOperationConfig).toHaveBeenCalled()
    expect(global.wx.cloud.callFunction.mock.calls.map(([request]) => request.name)).not.toContain("contentGuideList")
    expect(global.wx.stopPullDownRefresh).not.toHaveBeenCalled()

    // 忙碌中下拉应立即关闭
    page.onPullDownRefresh()
    expect(global.wx.stopPullDownRefresh).toHaveBeenCalledTimes(1)

    // 数据返回后应关闭下拉刷新
    carsSuccess({
      result: {
        ok: true,
        page: 0,
        total: 1,
        hasMore: false,
        list: [{ id: "car-refreshed", status: "idle", name: "全新到店 911" }]
      }
    })
    expect(global.wx.stopPullDownRefresh).toHaveBeenCalledTimes(2)
    expect(page.data.cars.map((item) => item.id)).toEqual(["car-refreshed"])
  })

  test("支持点击城市交付中心标签切换并联动筛选车辆", () => {
    const page = createPage(loadPageDefinition())
    page.data.cars = [
      { id: "car-hz", name: "保时捷 911", location: "杭州市西湖区西溪路极境车库", status: "idle", category: "sports" },
      { id: "car-sh", name: "法拉利 F8", location: "上海市浦东新区世博大道极境交付中心", status: "idle", category: "supercar" }
    ]

    page.handleCityFilterTap({ currentTarget: { dataset: { city: "杭州" } } })
    expect(page.data.selectedCity).toBe("杭州")
    expect(page.data.filteredCars).toHaveLength(1)
    expect(page.data.filteredCars[0].id).toBe("car-hz")

    // 再次点击相同城市标签取消筛选
    page.handleCityFilterTap({ currentTarget: { dataset: { city: "杭州" } } })
    expect(page.data.selectedCity).toBe("")
    expect(page.data.filteredCars).toHaveLength(2)

    // 点击全部标签重置筛选
    page.handleCityFilterTap({ currentTarget: { dataset: { city: "上海" } } })
    expect(page.data.selectedCity).toBe("上海")
    expect(page.data.filteredCars[0].id).toBe("car-sh")

    page.handleCityFilterTap({ currentTarget: { dataset: { city: "" } } })
    expect(page.data.selectedCity).toBe("")
    expect(page.data.filteredCars).toHaveLength(2)
  })

  test("远程加载车辆列表时携带当前选择的城市网点参数", () => {
    let callParams = null
    global.wx = {
      cloud: {
        callFunction: jest.fn((options) => {
          callParams = options
        })
      }
    }
    const page = createPage(loadPageDefinition())
    page.data.selectedCity = "杭州"
    page.data.searchKeyword = "911"
    page.loadCars()

    expect(callParams).not.toBeNull()
    expect(callParams.name).toBe("garageVehicleList")
    expect(callParams.data.city).toBe("杭州")
    expect(callParams.data.keyword).toBe("911")
  })

  test("onShareAppMessage 保留筛选条件 category、city 和 sortBy", () => {
    const page = createPage(loadPageDefinition())
    page.data.currentCategory = "supercar"
    page.data.selectedCity = "杭州"
    page.data.sortBy = "price_asc"

    const share = page.onShareAppMessage()
    expect(share.path).toContain("category=supercar")
    expect(share.path).toContain("city=%E6%9D%AD%E5%B7%9E")
    expect(share.path).toContain("sortBy=price_asc")
    expect(share.path).toContain("channel=wechat_share")
  })

  test("onLoad(options) 支持还原传入的 category、city 和 sortBy", () => {
    global.wx = {
      getStorageSync: jest.fn(() => null)
    }
    const page = createPage(loadPageDefinition())
    page.onLoad({
      category: "suv",
      city: "上海",
      sortBy: "price_desc"
    })
    expect(page.data.currentCategory).toBe("suv")
    expect(page.data.selectedCity).toBe("上海")
    expect(page.data.sortBy).toBe("price_desc")
  })

  test("onReachBottom 触发 handleLoadMore 加载更多车辆", () => {
    const page = createPage(loadPageDefinition())
    page.handleLoadMore = jest.fn()
    page.onReachBottom()
    expect(page.handleLoadMore).toHaveBeenCalledTimes(1)
  })

  test("冷启动时优先从 storage 恢复 garage_last_snapshot 实现秒开", () => {
    const mockCars = [{ id: "c1", name: "Porsche 911", brand: "保时捷", priceDay: 3000, status: "available" }]
    const filters = { category: "all", city: "", keyword: "", availableOnly: false, sortBy: "default" }
    global.wx = {
      getStorageSync: jest.fn((key) => {
        if (key === "garage_last_snapshot") {
          return { cars: mockCars, pagination: { total: 1 }, filters: { ...filters, quickFilter: "all" }, savedAt: Date.now() }
        }
        return null
      })
    }
    const page = createPage(loadPageDefinition())
    page.applyCars = jest.fn()
    page.onLoad()
    expect(page.applyCars).toHaveBeenCalledWith(mockCars, { total: 1 }, filters, { persist: false, savedAt: expect.any(Number) })
  })

  test("服务端 categoryCounts 包含 all 时分类列表不会产生重复 key all", () => {
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ success }) => success({
          result: {
            ok: true,
            page: 0,
            total: 2,
            categoryCounts: { all: 2, supercar: 2 },
            list: [{ id: "c1", category: "supercar" }]
          }
        }))
      }
    }
    const page = createPage(loadPageDefinition())
    page.loadCars()
    const allCategories = page.data.categories.filter((item) => item.id === "all")
    expect(allCategories.length).toBe(1)
  })

  test("点击价格排序按钮可正确按日租升序或降序排布车辆", () => {
    const page = createPage(loadPageDefinition())
    page.applyCars([
      { id: "car-mid", name: "宝马 5系", priceDay: 800, category: "luxury_sedan", status: "idle" },
      { id: "car-high", name: "法拉利 F8", priceDay: 5000, category: "supercar", status: "idle" },
      { id: "car-low", name: "MINI Cooper", priceDay: 400, category: "luxury_sedan", status: "idle" }
    ])

    page.handleSortChange({ currentTarget: { dataset: { sort: "price_asc" } } })
    expect(page.data.sortBy).toBe("price_asc")
    expect(page.data.filteredCars.map((item) => item.id)).toEqual(["car-low", "car-mid", "car-high"])

    page.handleSortChange({ currentTarget: { dataset: { sort: "price_desc" } } })
    expect(page.data.sortBy).toBe("price_desc")
    expect(page.data.filteredCars.map((item) => item.id)).toEqual(["car-high", "car-mid", "car-low"])
  })

  test("切换排序状态后，数据刷新时 applyCars 仍保持所选排序", () => {
    const page = createPage(loadPageDefinition())
    page.data.sortBy = "price_asc"
    page.applyCars([
      { id: "car-2", priceDay: 2000, status: "idle" },
      { id: "car-1", priceDay: 500, status: "idle" }
    ])
    expect(page.data.filteredCars.map((item) => item.id)).toEqual(["car-1", "car-2"])
  })

  test("切换分类、城市与状态可用性时立即向云函数发起携带最新参数的请求（无异步时序竞争）", () => {
    let lastRequest = null
    global.wx = {
      cloud: {
        callFunction: jest.fn((options) => {
          lastRequest = options
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition())
    page.onLoad()

    page.handleCategoryTap({ currentTarget: { dataset: { categoryId: "supercar" } } })
    expect(lastRequest.data.category).toBe("supercar")

    page.handleCityFilterTap({ currentTarget: { dataset: { city: "上海" } } })
    expect(lastRequest.data.city).toBe("上海")

    page.handleAvailabilityFilterTap({ currentTarget: { dataset: { mode: "available" } } })
    expect(lastRequest.data.availableOnly).toBe(true)

    page.data.searchKeyword = "保时捷"
    page.handleClearSearch()
    expect(lastRequest.data.keyword).toBe("")
  })

  test("搜索框软键盘确认事件 handleSearchConfirm 立即触发检索并取消防抖", () => {
    let searchCalled = false
    global.wx = {
      cloud: {
        callFunction: jest.fn(({ name }) => {
          if (name === "garageVehicleList") searchCalled = true
        })
      },
      showToast: jest.fn()
    }
    const page = createPage(loadPageDefinition())
    page.onLoad()
    page.handleSearchConfirm({ detail: { value: "迈凯伦" } })
    expect(page.data.searchKeyword).toBe("迈凯伦")
    expect(searchCalled).toBe(true)
  })
})



