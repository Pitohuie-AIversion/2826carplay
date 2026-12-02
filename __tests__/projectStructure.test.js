const fs = require("fs")
const os = require("os")
const path = require("path")
const {
  checkProjectStructure
} = require("../scripts/checkProjectStructure")

const PROJECT_ROOT = path.resolve(__dirname, "..")
const temporaryRoots = []

function writeFile(root, relativePath, content) {
  const absolutePath = path.join(root, relativePath)
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true })
  fs.writeFileSync(absolutePath, content)
}

describe("project structure check", () => {
  afterEach(() => {
    while (temporaryRoots.length) {
      fs.rmSync(temporaryRoots.pop(), { recursive: true, force: true })
    }
  })

  test("当前页面和云函数清单完整一致", () => {
    const result = checkProjectStructure(PROJECT_ROOT)

    expect(result.ok).toBe(true)
    expect(result.pageCount).toBe(27)
    expect(result.functionCount).toBe(57)
    expect(result.violations).toEqual([])
  })

  test("README 页面清单与 app.json 的主包、按需单页分包和管理分包一致", () => {
    const { pages, subPackages } = require("../app.json")
    const readme = fs.readFileSync(path.join(PROJECT_ROOT, "README.md"), "utf8")
    const inventory = readme.split("### 页面架构清单")[1].split(/^---/m)[0]
    const groups = inventory.split(/^#### /m).slice(1).map(section =>
      Array.from(section.matchAll(/^- `([^`]+)`:/gm), match => match[1]).sort()
    )
    const routes = pkg => pkg.pages.map(page => `${pkg.root}/${page}`)
    expect(groups).toEqual([
      [...pages].sort(),
      subPackages.filter(pkg => pkg.root !== "pages-admin").flatMap(routes).sort(),
      routes(subPackages.find(pkg => pkg.root === "pages-admin")).sort()
    ])
  })

  test("管理页面使用明确的系统导航标题", () => {
    const expectedTitles = {
      "audit-log-manage": "审计日志",
      "config-manage": "运营配置",
      "error-log-manage": "错误日志",
      "guide-manage": "内容维护",
      "role-manage": "权限管理"
    }

    Object.entries(expectedTitles).forEach(([pageName, title]) => {
      const config = JSON.parse(fs.readFileSync(
        path.join(PROJECT_ROOT, "pages-admin", pageName, `${pageName}.json`),
        "utf8"
      ))

      expect(config.navigationBarTitleText).toBe(title)
    })
  })

  test("全部页面配置完整且下拉刷新能力与生命周期一致", () => {
    const appConfig = JSON.parse(fs.readFileSync(
      path.join(PROJECT_ROOT, "app.json"),
      "utf8"
    ))
    const allRoutes = [].concat(appConfig.pages || [])
    if (Array.isArray(appConfig.subPackages)) {
      appConfig.subPackages.forEach((sub) => {
        if (sub && Array.isArray(sub.pages)) {
          const root = String(sub.root || "")
          sub.pages.forEach((p) => allRoutes.push(`${root}/${p}`))
        }
      })
    }

    expect(allRoutes).toContain("pages-admin/guide-manage/guide-manage")
    const palette = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, appConfig.themeLocation), "utf8"))

    allRoutes.forEach((route) => {
      const configPath = path.join(PROJECT_ROOT, `${route}.json`)
      const pagePath = path.join(PROJECT_ROOT, `${route}.js`)

      expect(fs.existsSync(configPath)).toBe(true)
      const config = JSON.parse(fs.readFileSync(configPath, "utf8"))
      const pageSource = fs.readFileSync(pagePath, "utf8")
      const hasPullDownHandler = /\bonPullDownRefresh\s*\(/.test(pageSource)

      expect(config.enablePullDownRefresh === true).toBe(hasPullDownHandler)
      if (hasPullDownHandler) {
        const bg = config.backgroundColor.slice(1), refresh = config.backgroundTextStyle.slice(1)
        expect(palette.dark[bg]).toMatch(/^#[0-9a-f]{6}$/i)
        expect(palette.light[bg]).toMatch(/^#[0-9a-f]{6}$/i)
        expect(palette.dark[refresh]).toBe("light")
        expect(palette.light[refresh]).toBe("dark")
      }
    })

    const contentConfig = JSON.parse(fs.readFileSync(
      path.join(PROJECT_ROOT, "pages/content-page/content-page.json"),
      "utf8"
    ))
    expect(contentConfig.navigationBarTitleText).toBe("服务指南")
  })

  test("能发现重复路由、缺失页面和漏配云函数", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "jijing-structure-"))
    temporaryRoots.push(root)
    writeFile(
      root,
      "app.json",
      JSON.stringify({
        pages: ["pages/home/home", "pages/home/home"]
      })
    )
    writeFile(root, "pages/home/home.wxml", "<view />")
    writeFile(root, "pages/orphan/orphan.wxml", "<view />")
    writeFile(
      root,
      "cloudbaserc.json",
      JSON.stringify({
        functionRoot: "./cloudfunctions",
        functions: [
          { name: "configuredOnly", installDependency: true },
          { name: "configuredOnly" }
        ]
      })
    )
    writeFile(root, "cloudfunctions/localOnly/index.js", "exports.main = () => {}")

    const result = checkProjectStructure(root)
    const types = result.violations.map((item) => item.type)

    expect(result.ok).toBe(false)
    expect(types).toEqual(expect.arrayContaining([
      "duplicate_page",
      "missing_page_file",
      "undeclared_page",
      "duplicate_function",
      "unsafe_function_package",
      "missing_function",
      "undeclared_function"
    ]))
  })
})
