const PREFERENCES = ["system", "light", "dark"]
const STORAGE_KEY = "appearancePreference"
const LIGHT = {
  canvas: "#f4f7fb", surface: "#ffffff", soft: "#e8eff7", ink: "#172638",
  muted: "#485b70", accent: "#185abc", line: "#d4dfeb", control: "#687d94",
  success: "#146344", warning: "#815000", danger: "#a82334", violet: "#624396",
  shadow: "rgba(30,54,80,.10)", veil: "rgba(15,28,43,.48)"
}
const lightStyle = Object.entries(LIGHT).map(([key, value]) => `--day-${key}:${value}`).join(";")
let preference = "system"
let systemTheme = "dark"

function readSystemTheme() {
  if (typeof wx.getAppBaseInfo === "function") {
    const { theme } = wx.getAppBaseInfo()
    if (theme === "light" || theme === "dark") return theme
  }
  if (typeof wx.getSystemInfoSync === "function") return wx.getSystemInfoSync().theme
}

function initAppearance() {
  try {
    const saved = typeof wx.getStorageSync === "function" && wx.getStorageSync(STORAGE_KEY)
    preference = PREFERENCES.includes(saved) ? saved : "system"
  } catch (error) {
    preference = "system"
    console.warn("外观偏好读取失败", error)
  }
  refreshSystemTheme()
}

function refreshSystemTheme() {
  try { setSystemTheme(readSystemTheme()) } catch (error) { console.warn("系统外观读取失败", error) }
}

function state() {
  const appearance = preference === "system" ? systemTheme : preference
  return { appearance, appearanceIndex: PREFERENCES.indexOf(preference), appearanceStyle: appearance === "light" ? lightStyle : "" }
}

function syncAppearance(page) {
  if (!page || !page.data || typeof page.setData !== "function") return
  const next = state()
  if (page.data.appearance !== next.appearance || page.data.appearanceIndex !== next.appearanceIndex) page.setData(next)
}

function syncCurrent() {
  if (typeof getCurrentPages !== "function") return
  const pages = getCurrentPages()
  syncAppearance(pages[pages.length - 1])
}

function setSystemTheme(theme, visible = true) {
  if (theme !== "light" && theme !== "dark") return
  systemTheme = theme
  if (visible && preference === "system") syncCurrent()
}

function chooseAppearance(index, page) {
  const next = PREFERENCES[index]
  if (!next || preference === next) return
  try { wx.setStorageSync(STORAGE_KEY, next) } catch (error) {
    console.warn("外观偏好保存失败", error)
    wx.showToast({ title: "外观设置未保存，请重试", icon: "none" })
    return
  }
  preference = next
  syncAppearance(page)
}

function themedPage(definition) {
  return {
    ...definition,
    data: { ...definition.data, ...state() },
    onLoad(...args) {
      syncAppearance(this)
      if (definition.onLoad) return definition.onLoad.apply(this, args)
    },
    onShow(...args) {
      syncAppearance(this)
      if (definition.onShow) return definition.onShow.apply(this, args)
    }
  }
}

module.exports = { initAppearance, refreshSystemTheme, setSystemTheme, themedPage, chooseAppearance }
