/**
 * hud.mjs — V28 `ui/no-hud-noise`：空闲零噪音、选中无常驻操作条、读数图标贴右缘。
 *
 * 判据（04 §八 HUD / §十二 操作规格 / 续跑规格 P1-3、P2-3）：
 *   1. 空闲态：`.hud-bottom` 下**零**子节点（没有常驻文字条 / 提示胶囊）。
 *   2. 读数抽屉收起态：`.drawer__tab` 的 `x + w = 视口宽 ± 1 px`——收起态不得用
 *      `translateX(100%)` 留在文档流里把图标顶离右缘（旧实现差 320 px）。
 *   3. 选中态：**不出现**底部常驻操作条（旧文案「已选中 · …」「移除（Delete）」）；
 *      同时必须存在**就近浮标**：至少一个操作按钮落在选中件附近（≤ 220 px）
 *      且不在底部中央禁区（否则只是把常驻条换个位置常驻）。
 *   4. 读数抽屉展开态：面板 `x ≥ 视口宽/2 + 100`（不压台面中线）。
 *
 * 用法：先启动 gateway + solver + web dev，然后
 *   xvfb-run -a node tests/ui/hud.mjs
 */
import { readFileSync } from "node:fs";
import { chromium } from "../visual-baseline/_playwright.mjs";

const TARGET = process.env.ST_URL ?? "http://localhost:5173/";
const HERE = new URL(".", import.meta.url).pathname;
const CFG = JSON.parse(readFileSync(`${HERE}states.config.json`, "utf8")).hud ?? {};
const TAB_ERR = CFG.maxTabRightError ?? 1;
const FLOAT_DIST = CFG.maxFloatDistancePx ?? 220;

let passed = 0;
let failed = 0;
const ok = (cond, msg) => {
  if (!cond) {
    failed += 1;
    console.log("  FAIL " + msg);
    return;
  }
  passed += 1;
  console.log("  ok  " + msg);
};

const browser = await chromium.launch({
  headless: false,
  args: ["--use-gl=angle", "--use-angle=gl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
page.on("pageerror", (e) => { throw new Error("页面异常：" + e.message); });
await page.goto(TARGET, { waitUntil: "networkidle" });
await page.waitForSelector("canvas", { timeout: 20000 });
await page.waitForTimeout(2400);

await page.evaluate(() => {
  const S = window.__stLab;
  S.getState().clearBench();
  S.setState({ selectedId: null, hoverId: null, mode: "idle", drag: null, notice: null, favorites: [] });
});
await page.waitForTimeout(700);
// 指针挪到角落，避免"悬停"造出来的浮标被误读成常驻条
await page.mouse.move(1590, 990);
await page.waitForTimeout(400);

/* ------------------------------ 1. 空闲态 ------------------------------ */
const idle = await page.evaluate(() => {
  const bottom = document.querySelector(".hud-bottom");
  const kids = bottom ? [...bottom.children] : [];
  const visibleKids = kids.filter((e) => (e.textContent || "").trim().length > 0);
  const tab = document.querySelector(".drawer__tab")?.getBoundingClientRect() ?? null;
  return {
    bottomExists: Boolean(bottom),
    kids: kids.length,
    visibleKids: visibleKids.map((e) => `${e.className}:${(e.textContent || "").trim().slice(0, 30)}`),
    tips: document.querySelectorAll(".hud-tip").length,
    tab: tab ? { x: tab.x, w: tab.width, right: tab.right } : null,
    iw: innerWidth,
    drawerOpen: Boolean(document.querySelector(".drawer--open")),
  };
});
ok(idle.kids === 0, `空闲态 .hud-bottom 子节点 = 0（实际 ${idle.kids}${idle.visibleKids.length ? "：" + idle.visibleKids.join(" / ") : ""}）`);
ok(idle.tips === 0, `空闲态 .hud-tip 节点 = 0（实际 ${idle.tips}）`);
ok(idle.tab !== null && Math.abs(idle.tab.x + idle.tab.w - idle.iw) <= TAB_ERR,
  `读数图标贴右缘：x + w = ${idle.tab?.x?.toFixed(0)} + ${idle.tab?.w?.toFixed(0)} = ${(idle.tab ? idle.tab.x + idle.tab.w : 0).toFixed(0)} vs 视口宽 ${idle.iw}（误差 ≤ ${TAB_ERR} px）`);

/* ------------------------------ 2. 选中态 ------------------------------ */
const vid = await page.evaluate(() => {
  const S = window.__stLab;
  const id = S.getState().placeFromShelf("apparatus", "beaker_250ml", 0, 60);
  S.getState().endDrag();
  return id;
});
await page.waitForTimeout(1500);
await page.evaluate((id) => window.__stLab.setState({ selectedId: id }), vid);
await page.waitForTimeout(700);

const selected = await page.evaluate((id) => {
  const words = /已选中|移开|移除|Remove|Delete|删除/;
  const bottom = document.querySelector(".hud-bottom");
  const bottomBars = bottom
    ? [...bottom.children].map((e) => ({ cls: e.className, text: (e.textContent || "").trim(), bad: words.test(e.textContent || "") }))
    : [];
  const bottomBad = bottomBars.filter((b) => b.bad);
  // 整个页面里是否还有"已选中 · …"常驻条
  const anyPersistent = [...document.querySelectorAll(".hud-bottom *, .hud-hint, .hud-tip")]
    .filter((e) => words.test(e.textContent || ""))
    .map((e) => (e.textContent || "").trim().slice(0, 60));

  const st = window.__stLab.getState();
  const it = st.items.find((i) => i.instance_id === id);
  const stage = window.__stStage;
  const size = stage.measure(id) ?? { width_mm: 90, height_mm: 110 };
  const p = stage.screenOf(it.x_mm, size.height_mm / 2, it.z_mm);
  // 选中件附近的操作浮标候选：页面里除柜/顶栏/读数抽屉/弹层之外的可点击控件
  const exclude = (el) => el.closest(".cab, .hud-top, .drawer, .about, .snapshot, .cab__handle");
  const cands = [...document.querySelectorAll("button, [role='button']")]
    .filter((el) => !exclude(el))
    .map((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return null;
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      return {
        cls: String(el.className || ""),
        text: (el.textContent || "").trim().slice(0, 30),
        cx, cy,
        dist: Math.hypot(cx - p.x, cy - p.y),
        bottomCenter: Math.abs(cx - innerWidth / 2) < 200 && cy > innerHeight - 140,
      };
    })
    .filter(Boolean)
    .filter((c) => c.dist <= 220 || c.bottomCenter);
  return { bottomBars, bottomBad, anyPersistent, itemScreen: { x: Math.round(p.x), y: Math.round(p.y) }, cands };
}, vid);

ok(selected.anyPersistent.length === 0,
  `选中态无「已选中/移开/移除」常驻文字条（实际 ${selected.anyPersistent.length} 条${selected.anyPersistent.length ? "：" + selected.anyPersistent.join(" | ") : ""}）`);
const near = selected.cands.filter((c) => !c.bottomCenter && c.dist <= FLOAT_DIST);
ok(near.length >= 1 && selected.cands.every((c) => !c.bottomCenter),
  `选中态操作浮标就近出现：${near.length} 个候选在选中件 (${selected.itemScreen.x},${selected.itemScreen.y}) 附近 ≤ ${FLOAT_DIST} px`
  + `${selected.cands.some((c) => c.bottomCenter) ? "；但仍有底部中央操作条" : ""}`
  + `${near.length ? "（" + near.map((c) => `${c.text || c.cls}@d=${c.dist.toFixed(0)}`).join(", ") + "）" : ""}`);

/* --------------------------- 3. 抽屉展开态 --------------------------- */
/**
 * 展开态取证要等**过渡走完**再量——面板 CSS 是 `transition: transform 0.2s ease`
 * （style.css §.drawer--open .drawer__panel）。上一轮用固定 `waitForTimeout(600)`，
 * 在 xvfb 软件光栅、fps 掉到个位数时 0.2 s 过渡可能还没跑完，量到的 x 是中间帧
 * （x 偏左 → 误判「压中线」）。根因是「固定睡眠当同步」，不是阈值太严：
 * 这里改成等 `getComputedStyle(...).transform` 的 translateX 归零，断言口径不动。
 */
const openDrawer = async () => {
  const settledTransform = () => page.waitForFunction(() => {
    const p = document.querySelector(".drawer__panel");
    if (!p) return false;
    const t = getComputedStyle(p).transform;
    if (!t || t === "none") return true;
    const m = t.match(/matrix\(([^)]+)\)/);
    if (!m) return true;
    const v = m[1].split(",").map(Number);
    return Math.abs(v[4]) < 0.5; // translateX 到位：过渡结束
  }, null, { timeout: 4000 }).then(() => true).catch(() => false);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.locator(".drawer__tab").click();
    // 点击偶发被同帧 HUD 重渲染吃掉：等的是「真的开了」而不是固定时长
    const open = await page.waitForFunction(
      () => Boolean(document.querySelector(".drawer--open")), null, { timeout: 1500 },
    ).then(() => true).catch(() => false);
    if (!open) continue;
    await settledTransform();
    return true;
  }
  return false;
};
await openDrawer();
const opened = await page.evaluate(() => {
  const p = document.querySelector(".drawer__panel");
  const r = p?.getBoundingClientRect() ?? null;
  const t = p ? getComputedStyle(p).transform : "none";
  return {
    open: Boolean(document.querySelector(".drawer--open")),
    x: r?.x ?? null, w: r?.width ?? null, iw: innerWidth,
    matrix: t === "none" ? "none" : t,
  };
});
ok(opened.open && opened.x !== null && opened.x >= opened.iw / 2 + 100 && opened.x + opened.w <= opened.iw + 1,
  `展开态读数面板不压台面中线且在屏内：open=${opened.open} x=${opened.x?.toFixed(0)} ≥ ${(opened.iw / 2 + 100).toFixed(0)}，宽 ${opened.w?.toFixed(0)}（transform=${opened.matrix}）`);

await browser.close();
console.log(`\nhud.mjs: ${passed} 项通过，${failed} 项失败`);
if (failed > 0) process.exit(1);
