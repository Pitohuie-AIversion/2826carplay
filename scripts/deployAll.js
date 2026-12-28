const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execSync, spawnSync } = require("child_process");
const {
  PROJECT_ROOT,
  CF_ROOT,
  colorize,
  parseArgs,
  printTable,
  summarize,
  listCloudfunctions,
  readCloudbaserc
} = require("./_cloudUtil");

const CACHE_FILE = path.join(PROJECT_ROOT, ".cloudbase_deploy_cache.json");
const MANIFEST_PATH = path.join(PROJECT_ROOT, "security-rules", "manifest.json");
const STORAGE_RULE_PATH = path.join(PROJECT_ROOT, "security-rules", "storage.json");
const DB_RULE_PATH = path.join(PROJECT_ROOT, "security-rules", "database-deny-client.json");
const WEB_ADMIN_PATH = path.join(PROJECT_ROOT, "web-admin", "index.html");

/**
 * 计算单个云函数的代码与配置指纹 (SHA-256)
 */
function computeFunctionFingerprint(fnName, functionRoot = CF_ROOT, rcFunctionConfig = null) {
  const dir = path.join(functionRoot, fnName);
  if (!fs.existsSync(dir)) return null;

  let config = rcFunctionConfig;
  if (!config) {
    const rc = readCloudbaserc();
    const match = (rc && rc.functions || []).find((f) => f && f.name === fnName);
    config = match || {};
  }

  const hash = crypto.createHash("sha256");

  // 1. 包含影响云端部署行为的关键配置
  const relevantConfig = {
    name: fnName,
    timeout: config.timeout || 15,
    memorySize: config.memorySize || 256,
    runtime: config.runtime || "Nodejs24.11",
    handler: config.handler || "index.main",
    triggers: config.triggers || [],
    envVariables: config.envVariables || {}
  };
  hash.update(JSON.stringify(relevantConfig));

  // 2. 递归遍历函数目录下所有有效业务代码文件（忽略 node_modules、.git 等）
  function walk(currentDir) {
    if (!fs.existsSync(currentDir)) return;
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".DS_Store") {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const relPath = path.relative(dir, fullPath).replace(/\\/g, "/");
        hash.update(relPath);
        hash.update(fs.readFileSync(fullPath));
      }
    }
  }

  walk(dir);
  return hash.digest("hex").slice(0, 16);
}

/**
 * 读取本地部署指纹缓存
 */
function readDeployCache(cachePath = CACHE_FILE) {
  if (!fs.existsSync(cachePath)) {
    return { version: "1.0.0", environments: {} };
  }
  try {
    const raw = fs.readFileSync(cachePath, "utf8");
    return JSON.parse(raw);
  } catch (e) {
    return { version: "1.0.0", environments: {} };
  }
}

/**
 * 写入本地部署指纹缓存
 */
function writeDeployCache(cache, cachePath = CACHE_FILE) {
  try {
    fs.writeFileSync(cachePath, JSON.stringify(cache, null, 2) + "\n", "utf8");
    return true;
  } catch (e) {
    return false;
  }
}

function validateTargetFunctions(targetFunctions, availableFunctions) {
  if (targetFunctions == null) return;
  if (!Array.isArray(targetFunctions) || !targetFunctions.length) {
    throw new Error("必须明确指定至少一个云函数名称");
  }
  const available = new Set(availableFunctions.map((item) => item.name));
  const invalid = targetFunctions.filter((name) => typeof name !== "string" || !/^[A-Za-z0-9_-]+$/.test(name) || !available.has(name));
  if (invalid.length) throw new Error(`未知或无效云函数：${invalid.join(", ")}`);
}

function validateDeploymentOptions(flags, positionals, envId, targetFunctions) {
  const booleanFlags = ["--apply", "--force", "--clean-cache", "--functions-only", "--fns", "--rules-only", "--admin-only", "--dry", "--dry-run"];
  const allowed = new Set(booleanFlags.concat("--env", "--fn"));
  const issues = [];
  for (const key of Object.keys(flags)) {
    if (!allowed.has(key)) issues.push(`未知参数：${key}`);
    else if (booleanFlags.includes(key) && flags[key] !== true) issues.push(`${key} 不接受参数值`);
  }
  if (positionals.length) issues.push("参数值请使用 --env=<环境> 或 --fn=<函数> 格式");
  for (const key of ["--env", "--fn"]) {
    if (Object.prototype.hasOwnProperty.call(flags, key) && (typeof flags[key] !== "string" || !flags[key].trim())) issues.push(`${key} 缺少有效参数值`);
  }
  if (typeof envId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(envId)) issues.push("云环境 ID 格式无效");
  if (flags["--apply"] && (flags["--dry"] || flags["--dry-run"])) issues.push("--apply 不能与演练模式同时使用");
  const functionScope = Boolean(flags["--functions-only"] || flags["--fns"] || Object.prototype.hasOwnProperty.call(flags, "--fn"));
  if ([functionScope, Boolean(flags["--rules-only"]), Boolean(flags["--admin-only"])].filter(Boolean).length > 1) issues.push("函数、规则与静态托管的限定范围不能同时指定");
  try { validateTargetFunctions(targetFunctions, listCloudfunctions()); } catch (error) { issues.push(error.message); }
  return issues;
}

/**
 * 生成增量部署计划 (Deployment Plan)
 */
function planDeployment(options = {}) {
  const {
    envId = "cloud1-d8gtmns36320e045e",
    targetFunctions = null,
    force = false,
    cache = null,
    functionRoot = CF_ROOT
  } = options;

  const rc = readCloudbaserc() || { functions: [] };
  const rcMap = new Map();
  (rc.functions || []).forEach((fn) => {
    if (fn && fn.name) rcMap.set(fn.name, fn);
  });

  const availableFunctions = listCloudfunctions();
  validateTargetFunctions(targetFunctions, availableFunctions);
  const currentCache = cache || readDeployCache();
  const envCache = (currentCache.environments && currentCache.environments[envId]) || { functions: {} };

  const plan = [];

  for (const item of availableFunctions) {
    const fnName = item.name;

    // 如果指定了目标函数白名单，则只处理指定的函数
    if (Array.isArray(targetFunctions) && targetFunctions.length > 0 && !targetFunctions.includes(fnName)) {
      continue;
    }

    const rcConfig = rcMap.get(fnName) || {};
    const currentHash = computeFunctionFingerprint(fnName, functionRoot, rcConfig);
    const cachedEntry = envCache.functions && envCache.functions[fnName];
    const cachedHash = cachedEntry ? cachedEntry.hash : null;

    let status = "UNCHANGED";
    let reason = "代码与规格与上次部署完全一致";

    if (!cachedHash) {
      status = "NEW";
      reason = "本机无部署记录（云端可能已存在，将覆盖）";
    } else if (force) {
      status = "FORCED";
      reason = "用户显式指定 --force 强制重新部署";
    } else if (currentHash !== cachedHash) {
      status = "MODIFIED";
      reason = "源码或 cloudbaserc 配置发生变更";
    }

    plan.push({
      name: fnName,
      status,
      reason,
      currentHash,
      cachedHash,
      lines: item.lines,
      timeout: rcConfig.timeout || 15,
      memorySize: rcConfig.memorySize || 256,
      runtime: rcConfig.runtime || "Nodejs24.11",
      triggers: (rcConfig.triggers || []).length
    });
  }

  return {
    envId,
    total: availableFunctions.length,
    selected: plan.length,
    toDeploy: plan.filter((p) => p.status !== "UNCHANGED"),
    unchanged: plan.filter((p) => p.status === "UNCHANGED"),
    plan
  };
}

/**
 * 校验前置环境条件
 */
function preflightCheck(envId) {
  const issues = [];
  const tcbCheck = spawnSync("tcb -v", { encoding: "utf8", shell: true });
  if (tcbCheck.status !== 0) {
    issues.push("本地未找到有效可用的 CloudBase CLI (tcb)。请运行 npm i -g @cloudbase/cli 安装。");
  }

  if (!fs.existsSync(MANIFEST_PATH)) {
    issues.push(`安全规则清单文件不存在: ${MANIFEST_PATH}`);
  }

  if (!fs.existsSync(STORAGE_RULE_PATH)) {
    issues.push(`存储安全规则文件不存在: ${STORAGE_RULE_PATH}`);
  }

  if (!fs.existsSync(DB_RULE_PATH)) {
    issues.push(`数据库客户端封禁规则文件不存在: ${DB_RULE_PATH}`);
  }

  if (!fs.existsSync(WEB_ADMIN_PATH)) {
    issues.push(`Web 运营管理后台入口文件不存在: ${WEB_ADMIN_PATH}`);
  }

  return {
    ok: issues.length === 0,
    issues,
    tcbVersion: tcbCheck.status === 0 ? String(tcbCheck.stdout).trim().split("\n")[0] : null
  };
}

/**
 * 部署单项云函数
 */
function deploySingleFunction(fnName, envId, isDryRun) {
  const startTime = Date.now();
  if (isDryRun) {
    return { name: fnName, ok: true, durationMs: 10, dryRun: true };
  }

  try {
    const cmd = `tcb fn deploy "${fnName}" -e "${envId}" --force`;
    const res = spawnSync(cmd, { shell: true, encoding: "utf8", cwd: PROJECT_ROOT });
    const durationMs = Date.now() - startTime;
    if (res.status === 0) {
      return { name: fnName, ok: true, durationMs, output: res.stdout };
    } else {
      return { name: fnName, ok: false, durationMs, error: res.stderr || res.stdout || "部署失败" };
    }
  } catch (err) {
    return { name: fnName, ok: false, durationMs: Date.now() - startTime, error: err.message };
  }
}

/**
 * 校验本地安全规则文件，并生成需人工执行的下发步骤。
 *
 * 本脚本刻意不自动下发任何安全规则：
 * - 存储规则 write:false 必须在体验版验证后与新版小程序配套发布（见 DEPLOY_CHECKLIST.md），
 *   提前下发会让旧客户端上传失败；规则含正则，经 Windows shell 转义也容易被破坏。
 * - 17 个集合的数据库权限需逐个在控制台或 CloudBase API 中设置，CLI 无一键命令。
 */
function syncSecurityRules(envId) {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const storageRule = JSON.parse(fs.readFileSync(STORAGE_RULE_PATH, "utf8"));
  const dbRule = JSON.parse(fs.readFileSync(DB_RULE_PATH, "utf8"));
  const collections = (manifest.database && manifest.database.collections) || [];
  const publicPrefix = (manifest.storage && manifest.storage.publicReadPrefix) || "vehicle-images/";

  const issues = [];
  if (dbRule.read !== false || dbRule.write !== false) {
    issues.push("database-deny-client.json 必须同时为 read:false、write:false");
  }
  if (storageRule.write !== false) {
    issues.push("storage.json 必须为 write:false（客户端禁止直接写入）");
  }
  if (typeof storageRule.read !== "string" || !storageRule.read.includes(publicPrefix.replace(/\/$/, ""))) {
    issues.push(`storage.json 的 read 规则应仅开放 ${publicPrefix}`);
  }

  return {
    collectionsCount: collections.length,
    collections,
    storageRuleApplied: false,
    dbRulesApplied: false,
    ok: issues.length === 0,
    issues,
    storageRule,
    dbRule,
    manualSteps: [
      `控制台 → 数据库：为 ${collections.length} 个集合设置自定义规则 ${JSON.stringify(dbRule)}（不存在的集合先创建）`,
      `控制台 → 云存储 → 权限设置：自定义规则 ${JSON.stringify(storageRule)}（仅在新版小程序配套发布时应用）`,
      `下发后等待 1–3 分钟，执行 tcb storage rules get -e ${envId} 回读核对`
    ]
  };
}

/**
 * 部署静态托管 Web 管理中心
 */
function deployWebAdminHosting(envId, isDryRun) {
  if (isDryRun) {
    return { ok: true, dryRun: true };
  }

  try {
    const cmd1 = `tcb hosting deploy "${WEB_ADMIN_PATH}" index.html -e ${envId}`;
    const res1 = spawnSync(cmd1, { shell: true, encoding: "utf8", cwd: PROJECT_ROOT });

    const cmd2 = `tcb hosting deploy "${WEB_ADMIN_PATH}" admin/index.html -e ${envId}`;
    const res2 = spawnSync(cmd2, { shell: true, encoding: "utf8", cwd: PROJECT_ROOT });

    const failed = [res1, res2].find((r) => r.status !== 0);
    return {
      ok: !failed,
      error: failed ? String(failed.stderr || failed.stdout || (failed.error && failed.error.message) || "tcb hosting deploy 失败").trim() : undefined,
      url: `https://${envId}-1451689651.tcloudbaseapp.com/`,
      adminUrl: `https://${envId}-1451689651.tcloudbaseapp.com/admin/`
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * 执行部署流程
 */
async function runDeployment(args = process.argv) {
  const { flags, positionals } = parseArgs(args);
  const isApply = Boolean(flags["--apply"]);
  const isDryRun = !isApply;
  const isForce = Boolean(flags["--force"]);
  const isCleanCache = Boolean(flags["--clean-cache"]);
  const functionsOnly = Boolean(flags["--functions-only"] || flags["--fns"] || Object.prototype.hasOwnProperty.call(flags, "--fn"));
  const rulesOnly = Boolean(flags["--rules-only"]);
  const adminOnly = Boolean(flags["--admin-only"]);

  const rc = readCloudbaserc();
  const envId = (typeof flags["--env"] === "string" ? flags["--env"] : null) || (rc && rc.envId) || "cloud1-d8gtmns36320e045e";

  let targetFunctions = null;
  if (typeof flags["--fn"] === "string") {
    targetFunctions = [...new Set(flags["--fn"].split(",").map((s) => s.trim()))];
  }
  const optionIssues = validateDeploymentOptions(flags, positionals, envId, targetFunctions);
  if (optionIssues.length) {
    optionIssues.forEach((issue) => console.log(colorize(`参数错误：${issue}`, "red")));
    return { ok: false, exitCode: 1, issues: optionIssues };
  }

  console.log(colorize("═══════════════════════════════════════════════════════════════", "cyan"));
  console.log(colorize("   爱迦租车 · CloudBase 全栈云端自动化部署与环境编排引擎", "bold"));
  console.log(colorize("═══════════════════════════════════════════════════════════════", "cyan"));
  console.log(`目标云环境: ${colorize(envId, "cyan")}`);
  console.log(`执行模式  : ${isDryRun ? colorize("DRY-RUN（安全演练模式，仅比对差异与制定计划）", "yellow") : colorize("APPLY（真正下发与部署到线上环境）", "green")}`);
  if (targetFunctions) {
    console.log(`过滤函数  : ${colorize(targetFunctions.join(", "), "cyan")}`);
  }
  if (isForce) {
    console.log(colorize("强制模式  : --force 已开启，跳过指纹缓存强制全量部署", "yellow"));
  }
  console.log("");

  // 1. 前置体检
  console.log(colorize("▶ [1/4] 执行前置环境与安全清单巡检...", "bold"));
  const preflight = preflightCheck(envId);
  if (!preflight.ok) {
    console.log(colorize("❌ 前置检查未通过：", "red"));
    preflight.issues.forEach((iss) => console.log(`   - ${colorize(iss, "yellow")}`));
    if (!isDryRun) {
      console.log(colorize("发布流程已终止，请排除上述问题后再试。", "red"));
      return { ok: false, exitCode: 1 };
    }
  } else {
    console.log(colorize(`✔ CLI 版本: ${preflight.tcbVersion} | 规则清单及入口文件均完整就绪`, "green"));
  }
  console.log("");

  if (isCleanCache) {
    if (isDryRun) {
      console.log(colorize("演练忽略本机部署指纹，保留原缓存文件。", "yellow"));
    } else if (fs.existsSync(CACHE_FILE)) {
      fs.unlinkSync(CACHE_FILE);
      console.log(colorize("✔ 部署指纹缓存已成功清空 (.cloudbase_deploy_cache.json)", "green"));
    }
  }

  // 2. 云函数指纹比对与增量计划
  let deployPlan = null;
  let functionFailures = 0;
  let hostingFailed = false;
  let rulesInvalid = false;
  if (!rulesOnly && !adminOnly) {
    console.log(colorize("▶ [2/4] 计算 57 项微服务云函数增量指纹与变更集...", "bold"));
    deployPlan = planDeployment({ envId, targetFunctions, force: isForce, cache: isCleanCache ? { version: "1.0.0", environments: {} } : null });

    const tableRows = deployPlan.plan.map((p) => {
      let statusColor = "gray";
      if (p.status === "NEW") statusColor = "green";
      else if (p.status === "MODIFIED") statusColor = "yellow";
      else if (p.status === "FORCED") statusColor = "cyan";

      return {
        name: p.name,
        status: colorize(p.status, statusColor),
        hash: p.currentHash,
        spec: `${p.timeout}s / ${p.memorySize}MB`,
        runtime: p.runtime,
        reason: p.reason
      };
    });

    const displayRows = isDryRun && deployPlan.toDeploy.length > 0 ? tableRows : tableRows.slice(0, 15);
    printTable(displayRows, [
      { key: "name", label: "微服务云函数", align: "left" },
      { key: "status", label: "计划动作", align: "left" },
      { key: "hash", label: "代码指纹", align: "left" },
      { key: "spec", label: "规格(超时/内存)", align: "left" },
      { key: "runtime", label: "运行时", align: "left" },
      { key: "reason", label: "变更原因说明", align: "left" }
    ]);

    if (displayRows.length < tableRows.length) {
      console.log(colorize(`（其余 ${tableRows.length - displayRows.length} 个未修改函数已折叠，增量跳过）`, "gray"));
    }

    console.log("");
    console.log(`云函数总数: ${colorize(deployPlan.total, "bold")} | 待部署/升级: ${colorize(deployPlan.toDeploy.length, deployPlan.toDeploy.length > 0 ? "yellow" : "green")} | 无需变动: ${colorize(deployPlan.unchanged.length, "green")}`);
    console.log("");

    // 真正执行部署
    if (isApply && deployPlan.toDeploy.length > 0) {
      console.log(colorize(`🚀 正在逐个部署 ${deployPlan.toDeploy.length} 个云函数到环境 ${envId}...`, "bold"));
      const cache = readDeployCache();
      if (!cache.environments) cache.environments = {};
      if (!cache.environments[envId]) cache.environments[envId] = { functions: {} };

      let successCount = 0;
      let failCount = 0;

      for (let i = 0; i < deployPlan.toDeploy.length; i++) {
        const item = deployPlan.toDeploy[i];
        process.stdout.write(`   [${i + 1}/${deployPlan.toDeploy.length}] 正在发布 ${item.name} ... `);
        const res = deploySingleFunction(item.name, envId, false);
        if (res.ok) {
          process.stdout.write(colorize(`✔ 成功 (${res.durationMs}ms)\n`, "green"));
          cache.environments[envId].functions[item.name] = {
            hash: item.currentHash,
            deployedAt: new Date().toISOString(),
            runtime: item.runtime
          };
          successCount++;
        } else {
          process.stdout.write(colorize(`❌ 失败: ${res.error}\n`, "red"));
          failCount++;
        }
      }

      functionFailures = failCount;
      writeDeployCache(cache);
      console.log("");
      console.log(`部署完成: ${colorize(`成功 ${successCount}`, "green")} | ${colorize(`失败 ${failCount}`, failCount > 0 ? "red" : "gray")}`);
      console.log("");
    }
  }

  // 3. 安全规则与集合编排
  if (!functionsOnly && !adminOnly) {
    console.log(colorize("▶ [3/4] 校验本地安全规则文件（本脚本不自动下发规则）...", "bold"));
    const ruleRes = syncSecurityRules(envId);
    if (ruleRes.ok) {
      console.log(colorize(`✔ 本地规则文件校验通过：${ruleRes.collectionsCount} 个集合禁止客户端读写；存储仅公开 vehicle-images/ 且禁止客户端写入`, "green"));
    } else {
      rulesInvalid = true;
      ruleRes.issues.forEach((iss) => console.log(colorize(`❌ ${iss}`, "red")));
    }
    console.log(colorize("⚠ 线上规则未被修改。如需应用，请人工执行：", "yellow"));
    ruleRes.manualSteps.forEach((step, i) => console.log(`   ${i + 1}. ${step}`));
    console.log("");
  }

  // 4. Web 运营指挥中心静态托管
  if (!functionsOnly && !rulesOnly) {
    console.log(colorize("▶ [4/4] 检查并部署 Web 运营指挥中心大屏到静态托管 CDN...", "bold"));
    const hostRes = deployWebAdminHosting(envId, isDryRun);
    if (isDryRun) {
      console.log(colorize("✔ 静态托管就绪：web-admin/index.html（桌面运营工作台，发布前请核对 Web 角色绑定与配套云函数）", "gray"));
      console.log(`  预览目标: https://${envId}-1451689651.tcloudbaseapp.com/`);
    } else {
      if (hostRes.ok) {
        console.log(colorize("✔ 静态托管发布成功！", "green"));
        console.log(`  访问地址: ${colorize(hostRes.url, "cyan")}`);
        console.log(`  管理路由: ${colorize(hostRes.adminUrl, "cyan")}`);
      } else {
        hostingFailed = true;
        console.log(colorize(`❌ 静态托管发布失败: ${hostRes.error}`, "red"));
      }
    }
    console.log("");
  }

  // 总结与指引
  const failed = !preflight.ok || functionFailures > 0 || hostingFailed || rulesInvalid;
  console.log(colorize("═══════════════════════════════════════════════════════════════", "cyan"));
  if (failed) {
    console.log(colorize(`❌ 存在失败项：云函数失败 ${functionFailures} 个${!preflight.ok ? "，前置检查失败" : ""}${hostingFailed ? "，静态托管失败" : ""}${rulesInvalid ? "，本地规则文件不合规" : ""}`, "red"));
  } else if (isDryRun) {
    console.log(colorize("🎉 安全演练巡检完成 (DRY-RUN PASS)！", "green"));
    console.log("如需正式执行线上部署，请运行：");
    const applyArgs = ["--apply", `--env=${envId}`];
    if (targetFunctions) applyArgs.push(`--fn=${targetFunctions.join(",")}`);
    else if (functionsOnly) applyArgs.push("--functions-only");
    if (rulesOnly) applyArgs.push("--rules-only");
    if (adminOnly) applyArgs.push("--admin-only");
    if (isForce) applyArgs.push("--force");
    if (isCleanCache) applyArgs.push("--clean-cache");
    console.log(`   ${colorize(`node scripts/deployAll.js ${applyArgs.join(" ")}`, "cyan")}`);
  } else {
    const completed = [];
    if (deployPlan) completed.push("云函数部署完成");
    if (!functionsOnly && !rulesOnly) completed.push("静态托管部署完成");
    if (!functionsOnly && !adminOnly) completed.push("本地规则校验完成，线上规则未修改");
    console.log(colorize(`🎉 ${completed.join("；")}`, "green"));
  }
  console.log(colorize("═══════════════════════════════════════════════════════════════", "cyan"));

  return { ok: !failed, exitCode: failed ? 1 : 0, plan: deployPlan, functionFailures, hostingFailed, rulesInvalid };
}

if (require.main === module) {
  runDeployment().then((res) => {
    process.exit(res.exitCode || 0);
  });
}

module.exports = {
  computeFunctionFingerprint,
  readDeployCache,
  writeDeployCache,
  planDeployment,
  preflightCheck,
  deploySingleFunction,
  syncSecurityRules,
  deployWebAdminHosting,
  runDeployment
};
