/**
 * lock-golden.mjs —— 黄金截图指纹台账的人工入口（纯 Node，无浏览器）。
 *
 * 用法（在仓库根）：
 *   node tests/visual-baseline/lock-golden.mjs            # 只体检：盘上文件 vs 台账
 *   node tests/visual-baseline/lock-golden.mjs --write    # 重新锁定（人工审批后跑）
 *
 * 什么时候该 `--write`：改了渲染/材质/取景并**重跑过 capture-return.mjs** 之后。
 * 台账只是「QA 签收的字节」的指纹，它不会替你判断新图对不对——新图仍然要人眼过一遍，
 * 再改 `bitStable`（连跑 3 次是否逐位相同）与 `note`。
 */
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import {
  MANIFEST_NAME, lockGoldens, readManifest, verifyGoldens, writeManifest,
} from "./_golden.mjs";

const DIR = dirname(fileURLToPath(import.meta.url)) + "/";
const write = process.argv.includes("--write");

if (write) {
  const { artifacts, names } = lockGoldens(DIR);
  writeManifest(DIR, {
    artifacts,
    meta: { locked_at: new Date().toISOString().slice(0, 10) },
  });
  console.log(`[lock-golden] 已写入 ${MANIFEST_NAME}：${names.length} 张`);
  for (const name of names) {
    console.log(`  ${artifacts[name].sha256.slice(0, 16)}  ${String(artifacts[name].bytes).padStart(7)} B  ${name}`);
  }
  process.exit(0);
}

const { issues, checked, total } = verifyGoldens(DIR);
console.log(`[lock-golden] 台账 ${total} 条，盘上校验通过 ${checked.length} 条`);
for (const c of checked) {
  const flag = c.bitStable === false ? "（连跑不稳定）" : "";
  console.log(`  ok  ${c.sha256.slice(0, 16)}  ${String(c.bytes).padStart(7)} B  ${c.name}${flag}`);
}
if (issues.length) {
  for (const i of issues) console.error("  FAIL " + i);
  console.error(`[lock-golden] 失败 ${issues.length} 条；确认新图后跑 --write 重新锁定`);
  process.exit(1);
}
console.log("[lock-golden] 全部一致");
