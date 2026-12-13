/**
 * Playwright 解析器（016 二次返修，脚本工程）。
 *
 * 首版六个 capture-*.mjs 把 playwright 路径写死成
 *   /root/.nvm/versions/node/v22.13.1/lib/node_modules/playwright/index.mjs
 * 换一台机器、换一个 Node 版本就挂——本仓库实测运行环境是 v22.22.3，
 * 于是「黄金截图脚本」在干净沙箱里根本跑不起来，证据不可复查。
 *
 * 解析顺序（版本无关、环境无关）：
 *   1. 本地依赖 `playwright`（若哪天把它加进 package.json）
 *   2. 环境变量 ST_PLAYWRIGHT_PATH 指定的入口
 *   3. `npm root -g` 下的 `playwright`（当前 CI/本机就是这种全局安装）
 * 全部失败才抛错，错误信息列出已试路径，不猜版本号。
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

function candidates() {
  const list = [];
  if (process.env.ST_PLAYWRIGHT_PATH) list.push(process.env.ST_PLAYWRIGHT_PATH);
  // 本地解析交给 import 本身（第一步）；这里再补一条裸名给 createRequire。
  list.push("playwright");
  try {
    const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8", timeout: 5000 }).trim();
    // createRequire 只从调用点上溯 node_modules，不看全局；补 NODE_PATH 语义。
    if (globalRoot) list.push(`${globalRoot}/playwright`);
    // 也给全局装的 Node 自身的 node_modules 一次机会（多版本 nvm 场景）
    const nodeDir = process.execPath.replace(/\/bin\/node$/, "");
    list.push(`${nodeDir}/lib/node_modules/playwright`);
  } catch {
    // npm 不在 PATH 时不影响本地解析，继续
  }
  return list;
}

let chromium = null;
let resolvedFrom = "";

// 1) 先试标准 import（本地 node_modules 或 NODE_PATH 能解析到时最稳）
try {
  ({ chromium } = await import("playwright"));
  resolvedFrom = "playwright (local)";
} catch {
  // 2) 逐候选试 createRequire —— 它支持目录入口与 package main，比拼路径稳
  for (const cand of candidates()) {
    try {
      const mod = require(cand);
      if (mod?.chromium) {
        chromium = mod.chromium;
        resolvedFrom = cand;
        break;
      }
    } catch {
      // 试下一个候选
    }
  }
}

if (!chromium) {
  throw new Error(
    `[playwright] 找不到 chromium。已试：${candidates().join(", ")}\n`
    + "修复：pnpm add -D playwright 并 npx playwright install chromium，"
    + "或设 ST_PLAYWRIGHT_PATH 指向 playwright 的 index.mjs。",
  );
}

export { chromium, resolvedFrom };
