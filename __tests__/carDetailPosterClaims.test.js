jest.mock("../shared/services/analytics", () => ({ trackEvent: jest.fn() }))
jest.mock("../shared/core/imageCache", () => ({ resolveImage: jest.fn() }))

const poster = require("../pages/car-detail/poster")
const { resolveImage } = require("../shared/core/imageCache")

describe("车辆海报以确认的信息为准", () => {
  let page, ctx, canvas, query, image

  beforeEach(() => {
    jest.useFakeTimers()
    resolveImage.mockReset()
    page = {
      ...poster,
      data: {
        car: { id: "v1", name: "测试车型", priceText: "￥145 / 24小时" },
        detailVerified: true, rentalTerms: {}, posterModalVisible: true,
        posterGenerating: true, posterImagePath: ""
      },
      setData(patch) { Object.assign(this.data, patch) }
    }
    global.getCurrentPages = () => [page]
    image = { width: 960, height: 540 }
    ctx = { measureText: text => ({ width: text.length * 14 }) }
    for (const key of ["save", "restore", "fillText", "fillRect", "beginPath", "closePath",
      "moveTo", "lineTo", "arc", "arcTo", "fill", "stroke", "clip", "drawImage"]) ctx[key] = jest.fn()
    canvas = { getContext: () => ctx, createImage: jest.fn(() => image) }
    query = { in: () => query, select: () => query, fields: () => query, exec: cb => { query.ready = cb } }
    global.wx = {
      createSelectorQuery: () => query,
      showToast: jest.fn(),
      canvasToTempFilePath: jest.fn(({ success }) => success({ tempFilePath: "wxfile://poster.png" }))
    }
  })

  afterEach(() => {
    page.cancelPosterGeneration()
    expect(jest.getTimerCount()).toBe(0)
    jest.useRealTimers()
    delete global.getCurrentPages
    delete global.wx
  })

  function draw() {
    page.renderPoster()
    return query.ready([{ node: canvas }])
  }

  function exportedText() {
    expect(wx.canvasToTempFilePath).toHaveBeenCalledTimes(1)
    expect(page.data).toMatchObject({ posterGenerating: false, posterImagePath: "wxfile://poster.png" })
    const text = ctx.fillText.mock.calls.map(call => call[0]).join("\n")
    expect(text).not.toMatch(/实拍|直营|同城送取|专属顾问|现车|预留专属席位|完整档期/)
    expect(text).toContain("档期与报价需另行确认")
    return text
  }

  test("无图和未知配置不会虚构服务、动力或库存", async () => {
    await draw()
    const text = exportedText()
    expect(text).toContain("车辆图片暂不可用")
    expect(text).not.toMatch(/自动挡|燃油动力/)
    expect(resolveImage).not.toHaveBeenCalled()
  })

  test("成功加载封面，显示车辆已有配置和基础日租，不把运营条款印在海报上", async () => {
    Object.assign(page.data.car, {
      cover: "wxfile://car.jpg", performance: { acceleration: "—", horsepower: "—", drivetrain: "—" },
      fuelTypeText: "纯电", transmissionText: "自动挡", seatsText: "5 座"
    })
    page.data.rentalTerms = { deliveryFeeText: "本周免送车费" }
    await draw()
    image.onload()
    const text = exportedText()
    for (const value of ["纯电", "自动挡", "5 座", "￥145 / 24小时"]) expect(text).toContain(value)
    expect(text).not.toMatch(/图片暂不可用|本周免送车费|— 马力/)
    expect(ctx.drawImage).toHaveBeenCalledTimes(1)
    expect(jest.getTimerCount()).toBe(0)
  })

  test.each([{ detailVerified: false }, { statusUnconfirmed: true }])("未核验车辆不使用旧日租 %j", async state => {
    Object.assign(page.data, state)
    await draw()
    const text = exportedText()
    expect(text).toContain("待顾问确认")
    expect(text).not.toContain("￥145")
  })

  test.each(["error", "timeout"])("封面解码异常后只导出一次占位海报 %s", async reason => {
    page.data.car.cover = "wxfile://broken.jpg"
    await draw()
    if (reason === "error") image.onerror()
    jest.advanceTimersByTime(13000)
    image.onload()
    expect(exportedText()).toContain("车辆图片暂不可用")
    expect(ctx.drawImage).not.toHaveBeenCalled()
  })

  test("弱网解析无响应时按时导出，迟到的路径不再加载", async () => {
    page.data.car.cover = "cloud://slow.jpg"
    let complete
    resolveImage.mockReturnValue(new Promise(resolve => { complete = resolve }))
    const pending = draw()
    jest.advanceTimersByTime(12000)
    expect(exportedText()).toContain("车辆图片暂不可用")
    complete({ localPath: "wxfile://late.jpg" })
    await pending
    expect(canvas.createImage).not.toHaveBeenCalled()
    expect(wx.canvasToTempFilePath).toHaveBeenCalledTimes(1)
  })

  test("关闭时回收封面定时器且迟到事件不能覆盖新海报", async () => {
    page.data.car.cover = "wxfile://slow.jpg"
    await draw()
    page.handleClosePosterModal()
    expect(jest.getTimerCount()).toBe(0)
    image.onload()
    expect(wx.canvasToTempFilePath).not.toHaveBeenCalled()
  })

  test.each(["failed", "empty", "throw"])("导出异常时提示重试，不以原图或图标冒充海报 %s", async reason => {
    wx.canvasToTempFilePath.mockImplementation(({ fail, success }) => {
      if (reason === "throw") throw new Error("canvas unavailable")
      if (reason === "empty") return success({})
      fail()
    })
    await draw()
    expect(page.data).toMatchObject({ posterGenerating: false, posterModalVisible: false, posterImagePath: "" })
    expect(wx.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: "海报生成失败，请重试" }))
  })
})
