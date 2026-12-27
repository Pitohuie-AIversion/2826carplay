describe("小程序外观", () => {
  let theme, stored, system, pages
  function open() {
    const page = theme.themedPage({ data: {}, onShow: jest.fn() })
    page.setData = jest.fn(patch => Object.assign(page.data, patch))
    pages.push(page)
    page.onLoad()
    page.onShow()
    return page
  }
  beforeEach(() => {
    jest.resetModules()
    theme = require("../shared/core/appearance")
    stored = undefined
    system = "light"
    pages = []
    global.getCurrentPages = () => pages
    global.wx = {
      getAppBaseInfo: () => ({ theme: system }),
      getStorageSync: () => stored,
      setStorageSync: (_, v) => { stored = v },
      showToast: jest.fn()
    }
  })
  afterEach(() => { delete global.getCurrentPages; delete global.wx })

  test("默认跟随系统；只更新当前页，返回时再更新上一页", () => {
    theme.initAppearance()
    const first = open(), second = open()
    expect(first.data.appearance).toBe("light")
    theme.setSystemTheme("dark")
    expect(second.data.appearance).toBe("dark")
    expect(first.setData).not.toHaveBeenCalled()
    pages.pop()
    first.onShow()
    expect(first.data.appearanceStyle).toBe("")
  })

  test("手动覆盖持久化，切回跟随立即使用最新系统外观", () => {
    theme.initAppearance()
    const page = open()
    theme.chooseAppearance(2, page)
    expect(stored).toBe("dark")
    jest.resetModules()
    theme = require("../shared/core/appearance")
    theme.initAppearance()
    const restarted = open()
    expect(restarted.data.appearance).toBe("dark")
    theme.setSystemTheme("dark")
    theme.setSystemTheme("light")
    expect(restarted.setData).not.toHaveBeenCalled()
    theme.chooseAppearance(0, restarted)
    expect(restarted.data.appearanceStyle).toContain("--bg-canvas:#f4f7fb")
  })

  test("旧基础库或损坏的偏好仍可切换，存储失败不显示保存成功", () => {
    stored = "broken"
    delete wx.getAppBaseInfo
    theme.initAppearance()
    const page = open()
    expect(page.data).toMatchObject({ appearance: "dark", appearanceIndex: 0 })
    wx.setStorageSync = () => { throw new Error("storage full") }
    theme.chooseAppearance(1, page)
    expect(page.data.appearance).toBe("dark")
    expect(wx.showToast).toHaveBeenCalled()
  })

  test("白日文字、状态、按钮与输入边界达到对比度要求", () => {
    theme.initAppearance()
    const colors = Object.fromEntries(open().data.appearanceStyle.split(";").map(item => item.split(":")))
    const lum = name => colors[`--${name}`].slice(1).match(/../g).map(x => parseInt(x, 16) / 255)
      .map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
      .reduce((s, x, i) => s + x * [.2126, .7152, .0722][i], 0)
    for (const bg of ["surface-card", "surface-soft", "bg-canvas"]) {
      for (const fg of ["text-primary", "text-muted", "accent", "status-danger", "status-success", "status-warning", "status-violet", "border-control", "quote-countdown", "calendar-available", "calendar-busy", "calendar-selected"]) {
        expect((lum(bg) + .05) / (lum(fg) + .05)).toBeGreaterThanOrEqual(fg === "border-control" ? 3 : 4.5)
      }
    }
  })
})
