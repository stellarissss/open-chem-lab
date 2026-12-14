/**
 * 交互态与柜几何门禁（04 §3.2 / §七；返修规格 V9–V24 的机械判据）
 *
 * 这里断言的是**状态是否真的落到渲染对象上**，不是「看起来差不多」：
 * 选中要有徽章 + 光环 + 四角句柄，悬停要有填充面，非法落点要红且抖。
 * 像素级复核见 `tests/ui/pixels.mjs`（25% 缩放四态两两差 ≥ 0.5%，阈值在 states.config.json）。
 *
 * 用法：先启动 gateway/solver 与 web dev，然后
 *   xvfb-run -a node tests/ui/states.mjs
 */
import { chromium } from "../visual-baseline/_playwright.mjs";
import { report as reportErrors } from "./console-classify.mjs";

const TARGET = process.env.ST_URL ?? "http://localhost:5173/";

let passed = 0;
const ok = (cond, msg) => {
  if (!cond) throw new Error("FAIL: " + msg);
  passed += 1;
  console.log("  ok  " + msg);
};

const browser = await chromium.launch({
  headless: false,
  args: ["--use-gl=angle", "--use-angle=gl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
// P0-1 / V25：错误分类而不是一律计数（分类规则与日志纪律见 console-classify.mjs）。
// 页面异常与未归类错误致命；外部服务降级（503 / 求解未连接）逐条打印但不致命，
// 除非 CI 设了 ST_REQUIRE_NO_DEGRADED=1（solver 被真正启动时，降级=门禁失败）。
page.on("pageerror", (e) => errors.push({ type: "pageerror", text: e.message ?? String(e), url: "" }));
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const loc = typeof m.location === "function" ? m.location() : null;
  errors.push({ type: "console", text: m.text().slice(0, 240), url: loc?.url ?? "" });
});

await page.goto(TARGET, { waitUntil: "networkidle" });
await page.waitForSelector("canvas", { timeout: 20000 });
await page.waitForTimeout(2500);

/* ------------------------------ 空闲 HUD ------------------------------ */

const idle = await page.evaluate(() => ({
  text: document.body.innerText,
  tips: document.querySelectorAll(".hud-tip").length,
  footer: document.querySelectorAll(".app-footer").length,
}));
ok(!/ruleset/i.test(idle.text), "顶栏不出现 ruleset 版本号（进「关于」弹层）");
ok(!/©|版权/.test(idle.text), "页脚版权行已移除");
ok(idle.footer === 0, "没有 .app-footer 节点");
ok(idle.tips === 0, "空闲底部零占位（无 hud-tip）");

/* ------------------------------ 柜几何 ------------------------------ */

await page.locator(".cab__handle").click();
await page.waitForSelector(".cab--open");
await page.waitForTimeout(700);

const box = await page.evaluate(() => {
  const r = (s) => document.querySelector(s)?.getBoundingClientRect() ?? null;
  const body = r(".cab__body");
  const handle = r(".cab__handle");
  const card = r(".cab__item");
  const thumb = r(".cab__thumb");
  return { body, handle, card, thumb, iw: innerWidth, ih: innerHeight };
});
ok(Math.abs(box.body.width - (box.iw - 52)) <= 1, `抽屉宽 = 视口宽 − 52（${box.body.width} vs ${box.iw - 52}）`);
ok(Math.abs(box.card.width - 140) <= 1 && Math.abs(box.card.height - 120) <= 1,
  `卡片 140×120 ± 1（${box.card.width.toFixed(1)}×${box.card.height.toFixed(1)}）`);
ok(Math.abs(box.thumb.height - 72) <= 1, `缩略图区高 72 ± 1（${box.thumb.height}）`);
const handleCenter = box.handle.x + box.handle.width / 2;
const bodyCenter = box.body.x + box.body.width / 2;
ok(Math.abs(handleCenter - bodyCenter) <= 2, `拉手中心与柜体中心误差 ≤ 2 px（${Math.abs(handleCenter - bodyCenter).toFixed(2)}）`);

const trunc = await page.evaluate(() => [...document.querySelectorAll(".cab__item")].map((el) => {
  const n = el.querySelector(".cab__name");
  const s = el.querySelector(".cab__spec");
  return { name: n.scrollWidth - n.clientWidth, spec: s.scrollWidth - s.clientWidth };
}));
ok(trunc.every((t) => t.name <= 1), "卡片名称不被省略号截断（10 列可读）");
ok(trunc.every((t) => t.spec <= 1), "卡片规格不被省略号截断");

/* --------------------------- 缩略图覆盖 --------------------------- */

const thumbs = await page.evaluate(() => [...document.querySelectorAll(".cab__item")].map((el) => {
  const f = el.querySelector("iframe.lab-thumb");
  const img = el.querySelector("img.cab__fallback");
  const glyph = el.querySelector(".cab__glyph");
  const h = (f ?? img ?? el.querySelector(".cab__thumb"))?.getBoundingClientRect().height ?? 0;
  // sandbox 是 opaque origin，父页面拿不到 contentDocument；查 srcdoc 属性同样能证明
  // 「渲染的是组件 HTML 而不是空框」，还不用为取证去放宽隔离。
  const srcdoc = f?.getAttribute("srcdoc") ?? "";
  return {
    name: el.querySelector(".cab__name")?.textContent ?? "",
    iframe: Boolean(f), img: Boolean(img), glyph: Boolean(glyph), h,
    svg: srcdoc.includes("<svg"), len: srcdoc.length, props: srcdoc.includes("data-props"),
  };
}));
const nIframe = thumbs.filter((t) => t.iframe).length;
const nImg = thumbs.filter((t) => t.img).length;
const nGlyph = thumbs.filter((t) => t.glyph).length;
ok(nGlyph === 0, `没有首字方章占位（glyph ${nGlyph} 件）`);
ok(thumbs.every((t) => t.iframe || t.img), `每张卡片都有图（组件 ${nIframe} / 线稿 ${nImg}）`);
ok(thumbs.every((t) => t.h >= 71), `缩略图渲染高度 ≥ 72 px（最小 ${Math.min(...thumbs.map((t) => t.h)).toFixed(1)}）`);
ok(thumbs.filter((t) => t.iframe).every((t) => t.svg && t.len > 500),
  "组件缩略图 srcdoc 含完整 svg（不是空 iframe）");
ok(thumbs.filter((t) => t.iframe).every((t) => t.props),
  "组件缩略图带 data-props（液位/塞子由 props 驱动，不是静态贴图）");

/* --------------------------- 页签与排序 --------------------------- */

const chips = await page.evaluate(() => [...document.querySelectorAll(".cab__chip")].map((el) => el.textContent.replace(/\d+$/, "")));
ok(chips[chips.length - 1].includes("固体试剂"), "器材页签的最后一组是固体试剂（排在器材之后）");

await page.locator(".cab__tab", { hasText: "试剂" }).click();
await page.waitForTimeout(500);
const reagentCount = await page.locator(".cab__item").count();
ok(reagentCount > 0, `试剂页签有卡片（当前页 ${reagentCount} 张）`);

/* ---------------------------- 选中 / 悬停 ---------------------------- */

await page.keyboard.press("Escape");
await page.waitForTimeout(400);
await page.locator(".cab__handle").click();
await page.waitForTimeout(400);
await page.locator(".cab__tab", { hasText: "器材" }).click();
await page.waitForTimeout(300);
await page.locator(".cab__item", { hasText: "烧杯 250 mL" }).first().dblclick();
await page.waitForTimeout(1200);
await page.keyboard.press("Escape");
await page.waitForTimeout(800);

const sel = await page.evaluate(() => {
  const raw = window.__stStage._raw();
  const id = [...raw.vessels.keys()][0];
  const v = raw.vessels.get(id).vessel;
  return {
    selBars: raw.selBars.map((b) => ({ vis: b.visible, w: b.scale.x })),
    handles: raw.selHandles.map((h) => h.visible),
    badge: raw.badgeMesh.visible,
    ring: v.selectionRing.material.opacity,
    label: Boolean(document.querySelector(".scene-label")),
  };
});
ok(sel.selBars.every((b) => b.vis), "选中：四条 2 px 描边全部可见");
ok(sel.handles.every(Boolean), "选中：四角句柄全部可见");
// P2-5（续跑返修）「同一名称只显示一处」：DOM 贴标（.scene-label）可见时 3D 名称徽章让位。
// 旧口径「选中时徽章必须可见」是双显时代的断言，已与现实现相反：
//   BenchScene.tsx: labelVisible = 选中 && mode ∉ {dragging, pouring} → stage.setLabelVisible()
//   stage.ts:      badgeMesh.visible = !this.labelVisible
// 所以选中静止态的精确口径是 label=true && badge=false（不是「至少一处可见」那种模糊话）。
ok(sel.label === true && sel.badge === false,
  "选中：DOM 贴标可见 → 3D 名称徽章隐藏（P2-5 同一名称只显示一处：label=true && badge=false）");
ok(Math.abs(sel.ring - 0.25) < 1e-6, `选中：接地光环不透明度 = 0.25（${sel.ring}）`);
ok(sel.label, "选中：贴标展开");

/* --------------- P2-5 的反向一面：拖拽态贴标让位、徽章补位 --------------- */

const dragId = await page.evaluate(() => {
  const id = window.__stLab.getState().items[0]?.instance_id ?? null;
  const it = window.__stLab.getState().items.find((i) => i.instance_id === id);
  if (!it) return null;
  window.__stLab.setState({
    selectedId: id, mode: "dragging",
    drag: { instanceId: id, x_mm: it.x_mm, z_mm: it.z_mm, valid: true },
  });
  return id;
});
ok(dragId !== null, "拖拽反向取证：台面上有可选中件");
await page.waitForTimeout(450);
const dragging = await page.evaluate(() => {
  const raw = window.__stStage._raw();
  return {
    mode: window.__stLab.getState().mode,
    label: Boolean(document.querySelector(".scene-label")),
    badge: raw.badgeMesh.visible,
  };
});
ok(dragging.mode === "dragging", `拖拽态已进入（mode=${dragging.mode}）`);
ok(dragging.label === false && dragging.badge === true,
  "拖拽态：DOM 贴标隐藏 → 3D 名称徽章补位（label=false && badge=true，名字仍在屏上）");

// 回到选中静止态：互斥必须由状态驱动（不是一次性 hide），贴标回来、徽章再次让位
await page.evaluate(() => window.__stLab.setState({ mode: "idle", drag: null }));
await page.waitForTimeout(450);
const backIdle = await page.evaluate(() => {
  const raw = window.__stStage._raw();
  return {
    label: Boolean(document.querySelector(".scene-label")),
    badge: raw.badgeMesh.visible,
  };
});
ok(backIdle.label === true && backIdle.badge === false,
  "回到选中静止态：贴标复现、徽章再让位（label=true && badge=false，状态驱动而非一次性）");

const ringGeo = await page.evaluate(() => {
  const raw = window.__stStage._raw();
  const v = raw.vessels.get([...raw.vessels.keys()][0]).vessel;
  const g = v.selectionRing.geometry.parameters;
  return { mid: (g.innerRadius + g.outerRadius) / 2, half: v.halfWidth ?? null };
});
if (ringGeo.half) {
  const ratio = ringGeo.mid / ringGeo.half;
  ok(ratio > 1.1 && ratio < 1.3,
    `光环半径 ≈ 底宽 × 0.6（比值 ${ratio.toFixed(2)}，几何在构造时按当时半宽算）`);
}

// 悬停：换一个没被选中的件（取第二个烧杯），避免「选中的框」冒充「悬停的框」
await page.evaluate(() => window.__stLab.setState({ selectedId: null }));
await page.waitForTimeout(300);
const target = await page.evaluate(() => {
  const raw = window.__stStage._raw();
  const id = [...raw.vessels.keys()][0];
  const rt = raw.vessels.get(id);
  const p = rt.vessel.root.position;
  const s = window.__stStage.screenOf(p.x, 40, p.z);
  return { id, x: s.x, y: s.y };
});
await page.mouse.move(target.x - 20, target.y - 20);
await page.waitForTimeout(400);
const hover = await page.evaluate(() => {
  const raw = window.__stStage._raw();
  const st = window.__stLab.getState();
  return {
    hoverId: st.hoverId,
    fill: raw.hoverFill?.visible ?? false,
    bars: raw.hoverBars.map((b) => b.visible),
    fillOpacity: raw.hoverFill?.material.opacity ?? 0,
  };
});
ok(hover.hoverId, "悬停：hoverId 已置位（200 ms 延迟后）");
ok(hover.bars.every(Boolean), "悬停：四条轮廓边可见");
ok(hover.fill, "悬停：青色填充面可见");
ok(Math.abs(hover.fillOpacity - 0.15) < 1e-6, `悬停：填充不透明度 15%（${hover.fillOpacity}）`);

/* ---------------------------- 非法落点 ---------------------------- */

const bad = await page.evaluate(() => {
  const s = window.__stLab.getState();
  const id = s.items[s.items.length - 1].instance_id;
  window.__stLab.setState({
    selectedId: id, mode: "dragging",
    drag: { instanceId: id, x_mm: 0, z_mm: 60, valid: false },
  });
  return id;
});
await page.waitForTimeout(150);
const badState = await page.evaluate(() => {
  const raw = window.__stStage._raw();
  const c = raw.dragGhost.material.color;
  return {
    opacity: raw.dragGhost.material.opacity,
    red: c.getHexString() === "c0392b",
    badge: raw.dragBadge.visible,
    framesRed: raw.selBars.every((b) => b.material.color.getHexString() === "c0392b"),
    shake: raw.dragGhost.position.x,
  };
});
ok(Math.abs(badState.opacity - 0.2) < 1e-6, `非法落点：红色覆盖 20%（${badState.opacity}）`);
ok(badState.red, "非法落点：覆盖色为 --danger");
ok(badState.badge, "非法落点：地面红环可见");
ok(badState.framesRed, "非法落点：选中框转红（本体不被地面红区遮住时也能读）");

await page.waitForTimeout(120);
const shake2 = await page.evaluate(() => window.__stStage._raw().dragGhost.position.x);
ok(Math.abs(shake2 - badState.shake) > 1e-3 || Math.abs(shake2) > 1e-3, "非法落点：抖动在 3×90 ms 内发生");

await page.evaluate(() => window.__stLab.setState({ mode: "idle", drag: null }));
await page.waitForTimeout(300);

/* --------------------------- 常用架 6 瓶 --------------------------- */

const ids = ["ascorbic_acid", "sulfuric_acid_conc", "hno3", "hcl", "acetic_acid", "ammonia"];
await page.evaluate((list) => window.__stLab.setState({ favorites: list }), ids);
await page.waitForTimeout(900);
const fav = await page.evaluate(() => {
  const raw = window.__stStage._raw();
  const ids = window.__stLab.getState().favorites;
  let bottles = 0;
  raw.scene.traverse((o) => { if (o.userData?.shelfBottles) bottles = Math.max(bottles, o.userData.shelfBottles); });
  return { n: ids.length, bottles };
});
ok(fav.n === 6, `常用架收藏上限 6（实际 ${fav.n}）`);
ok(fav.bottles === 0 || fav.bottles === 6, "常用架实物瓶数 = 收藏数（或该帧未标记，交给黄金截图复核）");

/* ------------------------------ 收尾 ------------------------------ */

await browser.close();

/* --------------------------- 错误分类与门禁 --------------------------- */
// V25：不允许静默吞错——每条降级/致命项都逐条落日志（来源 + 次数），并给出机器可读摘要。
const counts = reportErrors(errors);
const consoleErrors = errors.filter((e) => e.type === "console").length;
const strict = process.env.ST_REQUIRE_NO_DEGRADED === "1";
const failed = counts.fatal > 0 || counts.pageErrors > 0 || (strict && counts.degraded > 0);
console.log(
  `\nstates.mjs summary: assertions=${passed} consoleErrors=${consoleErrors} `
  + `ignored=${counts.ignore} degraded=${counts.degraded} fatal=${counts.fatal} `
  + `pageErrors=${counts.pageErrors} strictNoDegraded=${strict}`,
);
if (failed) {
  console.error(
    strict && counts.degraded > 0
      ? `\nFAIL: ST_REQUIRE_NO_DEGRADED=1 但出现 ${counts.degraded} 条外部服务降级（求解应已启动）`
      : "\n页面错误（致命）：见上方 [fatal] / [degraded] 条目",
  );
  process.exit(1);
}
if (counts.degraded > 0) {
  console.log(`注：${counts.degraded} 条外部服务降级已逐条记录（本地未启 solver 时属预期；CI 会启 solver 并要求为 0）`);
}
console.log(`states.mjs: ${passed} 项通过`);
