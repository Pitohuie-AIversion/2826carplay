const fs = require("fs")
const path = require("path")

const HARD_LIMIT_BYTES = 2 * 1024 * 1024
const WARNING_LIMIT_BYTES = Math.floor(1.5 * 1024 * 1024)
const TOOLING_FILES = new Set([
  ".gitignore",
  "project.config.json",
  "project.private.config.json"
])
const TOOLING_DIRECTORIES = new Set([".git", ".github", ".codex", ".agents", ".trae"])

function normalizeRelativePath(value) {
  return String(value || "")
    .replace(/\\/g, "/")
    .replace(/^\.?\//, "")
    .replace(/\/+$/, "")
}

function readProjectConfig(projectRoot) {
  return JSON.parse(
    fs.readFileSync(path.join(projectRoot, "project.config.json"), "utf8")
  )
}

function buildIgnoreState(projectRoot, projectConfig) {
  const ignoredFiles = new Set(TOOLING_FILES)
  const ignoredDirectories = new Set(TOOLING_DIRECTORIES)
  const configuredIgnores =
    projectConfig &&
    projectConfig.packOptions &&
    Array.isArray(projectConfig.packOptions.ignore)
      ? projectConfig.packOptions.ignore
      : []

  configuredIgnores.forEach((item) => {
    const value = normalizeRelativePath(item && item.value)
    if (!value) {
      return
    }
    if (item.type === "folder") {
      ignoredDirectories.add(value)
    } else if (item.type === "file") {
      ignoredFiles.add(value)
    }
  })

  const cloudfunctionRoot = normalizeRelativePath(
    projectConfig && projectConfig.cloudfunctionRoot
  )
  if (cloudfunctionRoot) {
    ignoredDirectories.add(cloudfunctionRoot)
  }

  return {
    projectRoot,
    ignoredFiles,
    ignoredDirectories
  }
}

function shouldIgnore(relativePath, isDirectory, ignoreState) {
  const normalized = normalizeRelativePath(relativePath)
  if (!normalized) {
    return false
  }
  if (isDirectory) {
    return Array.from(ignoreState.ignoredDirectories).some(
      (directory) => normalized === directory || normalized.startsWith(`${directory}/`)
    )
  }
  if (ignoreState.ignoredFiles.has(normalized)) {
    return true
  }
  return Array.from(ignoreState.ignoredDirectories).some((directory) =>
    normalized.startsWith(`${directory}/`)
  )
}

// Follow this project's literal CommonJS imports and registered WeChat components.
function findUnusedMainScripts(root, app, mainFiles) {
  const scripts = new Set(mainFiles.map(file => file.path).filter(file => file.endsWith('.js')))
  const used = new Set()
  const entries = new Set()
  const resolve = (from, spec) => path.posix.normalize(spec.startsWith('/')
    ? spec.slice(1) : path.posix.join(path.posix.dirname(from), spec))
  function visit(file) {
    if (used.has(file)) return
    if (!scripts.has(file)) throw new Error(`主包依赖未打包：${file}`)
    used.add(file)
    const source = fs.readFileSync(path.join(root, file), 'utf8')
    for (const [, spec] of source.matchAll(/\brequire\(\s*['"]([./][^'"]*)['"]\s*\)/g)) {
      const base = resolve(file, spec)
      visit([base, `${base}.js`, `${base}/index.js`].find(candidate => scripts.has(candidate)) || base)
    }
  }
  function entry(base, config) {
    if (entries.has(base)) return
    entries.add(base)
    visit(`${base}.js`)
    const json = `${base}.json`
    if (!config && fs.existsSync(path.join(root, json))) config = JSON.parse(fs.readFileSync(path.join(root, json), 'utf8'))
    for (const spec of Object.values((config && config.usingComponents) || {})) {
      if (!spec.startsWith('plugin://')) entry(resolve(json, spec))
    }
  }
  entry('app', app)
  for (const page of app.pages || []) entry(page)
  return [...scripts].filter(file => !used.has(file)).sort()
}

function calculatePackageFootprint(projectRoot) {
  const resolvedRoot = path.resolve(projectRoot)
  const projectConfig = readProjectConfig(resolvedRoot)
  const ignoreState = buildIgnoreState(resolvedRoot, projectConfig)
  const files = []

  const walk = (directory) => {
    fs.readdirSync(directory, { withFileTypes: true }).forEach((entry) => {
      const absolutePath = path.join(directory, entry.name)
      const relativePath = normalizeRelativePath(path.relative(resolvedRoot, absolutePath))
      if (shouldIgnore(relativePath, entry.isDirectory(), ignoreState)) {
        return
      }
      if (entry.isDirectory()) {
        walk(absolutePath)
        return
      }
      if (!entry.isFile()) {
        return
      }
      files.push({
        path: relativePath,
        bytes: fs.statSync(absolutePath).size
      })
    })
  }

  walk(resolvedRoot)
  files.sort((left, right) => right.bytes - left.bytes)
  const totalBytes = files.reduce((sum, item) => sum + item.bytes, 0)

  const appJson = JSON.parse(fs.readFileSync(path.join(resolvedRoot, "app.json"), "utf8"))
  const subPackageRoots = (appJson.subPackages || appJson.subpackages || []).map(sub => normalizeRelativePath(sub.root))

  const subPackages = subPackageRoots.map((subRoot) => {
    const subFiles = files.filter((f) => f.path.startsWith(`${subRoot}/`))
    const bytes = subFiles.reduce((sum, item) => sum + item.bytes, 0)
    return {
      root: subRoot,
      bytes,
      fileCount: subFiles.length
    }
  })

  const mainPackageFiles = files.filter(
    (f) => !subPackageRoots.some((subRoot) => f.path.startsWith(`${subRoot}/`))
  )
  const mainPackageBytes = mainPackageFiles.reduce((sum, item) => sum + item.bytes, 0)

  return {
    totalBytes,
    fileCount: files.length,
    remainingBytes: HARD_LIMIT_BYTES - mainPackageBytes,
    hardLimitBytes: HARD_LIMIT_BYTES,
    warningLimitBytes: WARNING_LIMIT_BYTES,
    mainPackageBytes,
    unusedMainScripts: findUnusedMainScripts(resolvedRoot, appJson, mainPackageFiles),
    mainPackageRemainingBytes: HARD_LIMIT_BYTES - mainPackageBytes,
    subPackages,
    status:
      mainPackageBytes >= HARD_LIMIT_BYTES
        ? "fail"
        : mainPackageBytes >= WARNING_LIMIT_BYTES
          ? "warning"
          : "pass",
    largestFiles: files.slice(0, 10),
    files
  }
}

function formatMiB(bytes) {
  return `${(Number(bytes || 0) / 1024 / 1024).toFixed(2)} MiB`
}

function runCli() {
  const projectRoot = path.resolve(__dirname, "..")
  const result = calculatePackageFootprint(projectRoot)
  const summary = [
    `估算总包：${formatMiB(result.totalBytes)}`,
    `估算主包：${formatMiB(result.mainPackageBytes)}（${result.mainPackageBytes} 字节；须小于 ${WARNING_LIMIT_BYTES} 字节）`,
    `文件数量：${result.fileCount}`,
    `总包余量：${formatMiB(Math.max(0, result.remainingBytes))}`,
    `状态：${result.unusedMainScripts.length ? "fail" : result.status}`
  ].filter(Boolean)
  process.stdout.write(`${summary.join("\n")}\n`)
  if (result.subPackages && result.subPackages.length) {
    process.stdout.write("分包明细：\n")
    result.subPackages.forEach((sub) => {
      process.stdout.write(`- ${formatMiB(sub.bytes)}  ${sub.root} (${sub.fileCount} 个文件)\n`)
    })
  }
  process.stdout.write("最大文件：\n")
  result.largestFiles.forEach((item) => {
    process.stdout.write(`- ${formatMiB(item.bytes)}  ${item.path}\n`)
  })
  if (result.unusedMainScripts.length) {
    process.stderr.write(`主包存在未使用的 JS：\n${result.unusedMainScripts.join("\n")}\n`)
    process.exitCode = 1
  }
  if (result.status === "warning") {
    process.stderr.write("主包已达到 1.5 MiB 安全线，检查未通过，请压缩资源或规划分包。\n")
    process.exitCode = 1
  }
  if (result.status === "fail") {
    process.stderr.write("主包估算已达到 2 MiB 阻断线，不能继续上传。\n")
    process.exitCode = 1
  }
}

if (require.main === module) {
  runCli()
}

module.exports = {
  HARD_LIMIT_BYTES,
  WARNING_LIMIT_BYTES,
  calculatePackageFootprint,
  formatMiB,
  normalizeRelativePath,
  shouldIgnore
}
