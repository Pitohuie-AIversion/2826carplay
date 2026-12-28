const fs = require("fs")
const path = require("path")

function readProjectFile(relativePath) {
  return fs.readFileSync(path.join(__dirname, "..", relativePath), "utf8")
}

describe("components/car-card 状态样式隔离", () => {
  test("组件内部声明首页核心状态颜色，不依赖 app.wxss 穿透", () => {
    const style = readProjectFile("components/car-card/car-card.wxss")

    expect(style).toMatch(/\.car-status\.status-idle\s*[,{\n]/)
    expect(style).toMatch(/\.car-status\.status-active\s*[,{\n]/)
    expect(style).toMatch(/\.car-status\.status-maintenance\s*\{/)
    expect(style).toMatch(/\.car-status\.status-reserved\s*\{/)
  })

  test("组件状态标签使用页面生成的动态颜色类", () => {
    const template = readProjectFile("components/car-card/car-card.wxml")

    expect(template).toContain("car-status ui-status {{car.statusClass}}")
    expect(template).toContain("{{car.statusText}}")
  })

  test("375px 车卡完整展示日租单位或询价文案，标题和箭头有独立空间", () => {
    const template = readProjectFile("components/car-card/car-card.wxml")
    const style = readProjectFile("components/car-card/car-card.wxss")
    const rule = name => style.split("." + name + " {")[1].split("}")[0]
    const size = (name, prop) => Number(rule(name).split(prop + ":")[1].trim().match(/^[\d.]+/)[0])
    expect(template).toContain('<view class="car-price">{{car.priceText}}</view>')
    expect(rule("car-price")).not.toMatch(/ellipsis|nowrap|overflow:\s*hidden/)
    expect(rule("car-price")).toMatch(/word-break:\s*keep-all/)
    expect(rule("car-price-wrap")).toMatch(/max-width:\s*\d+%/)
    expect(rule("car-price-wrap")).toMatch(/flex-shrink:\s*0/)
    expect(rule("car-meta")).toMatch(/min-width:\s*0/)

    // 375px 下每 2rpx 对应 1px。车库左右各留 24rpx，卡片边框各 1rpx。
    const inset = size("car-overlay", "padding")
    const arrowSpace = size("car-bottom", "padding-right")
    const contentWidth = 375 * 2 - 2 * (24 + 1 + inset) - arrowSpace
    const priceLimit = contentWidth * size("car-price-wrap", "max-width") / 100
    const titleSpace = contentWidth - priceLimit - size("car-price-wrap", "margin-left")
    expect(inset + arrowSpace).toBeGreaterThan(size("card-corner", "width") + size("card-corner", "right"))
    expect(titleSpace).toBeGreaterThanOrEqual(6 * size("car-name", "font-size"))
    // 字宽预算按汉字与全角货币符号 1em、数字 0.75em、空格和斜杠 0.5em 估算。
    for (const label of ["今日 ￥145 / 24小时", "今日 ￥99999 / 24小时", "价格到店详询", "面议"]) {
      const em = Array.from(label).reduce((width, ch) => width + (/\d/.test(ch) ? 0.75 : /[ /]/.test(ch) ? 0.5 : 1), 0)
      expect(em * size("car-price", "font-size")).toBeLessThanOrEqual(priceLimit)
    }
  })

  test("整张车辆卡提供详情语义并使用原生箭头", () => {
    const template = readProjectFile("components/car-card/car-card.wxml")
    const style = readProjectFile("components/car-card/car-card.wxss")

    expect(template).toContain('aria-role="button"')
    expect(template).toContain('aria-label="查看{{car.name}}详情，{{car.statusText}}，{{car.priceText}}"')
    expect(template).toContain('aria-label="{{car.name}}车辆图片"')
    expect(template).toContain("card-corner-arrow")
    expect(template).toContain("car-cover-placeholder-emblem")
    expect(template).toContain("car-image-loading-ring")
    expect(template.match(/jijing-garage-emblem\.png/g)).toHaveLength(2)
    expect(template).not.toContain("↗")
    expect(style).toContain(".card-corner-arrow::after")
    expect(style).toContain(".car-cover-placeholder-brand")
    expect(style).toContain(".car-image-loading-ring")
  })

  test("车型名称作为主标题，车辆尾号或昵称降为辅助识别", () => {
    const template = readProjectFile("components/car-card/car-card.wxml")

    expect(template).toContain('<view class="car-nickname">{{car.name}}</view>')
    expect(template).toContain('<view class="car-name">{{car.nickname || car.name}}</view>')
    expect(template.indexOf('{{car.name}}</view>')).toBeLessThan(
      template.indexOf('{{car.nickname || car.name}}</view>')
    )
  })
})
