/**
 * 返修黄金截图 39–46（04 §10.1「取用层与物理基线」）。
 *
 * 与 capture.mjs 分工：那份拍化学过程（01–38），这份拍**取用层与交互态**。
 * 机位与场景全部显式设定（04 §496）：不靠悬停运气、不靠动画恰好停在某一帧。
 *
 * 用法：先启动 gateway/solver 与 web dev，然后
 *   xvfb-run -a node tests/visual-baseline/capture-return.mjs
 */
import { chromium } from "./_playwright.mjs";

const TARGET = process.env.ST_URL ?? "http://localhost:5173/";
const OUT = new URL(".", import.meta.url).pathname;

const browser = await chromium.launch({
  headless: false,
  args: ["--use-gl=angle", "--use-angle=gl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404") && !m.text().includes("503")) errors.push(m.text().slice(0, 160)); });

await page.goto(TARGET, { waitUntil: "networkidle" });
await page.waitForSelector("canvas", { timeout: 20000 });
await page.waitForTimeout(3000);

const lab = (fn, arg) => page.evaluate(fn, arg);
const shot = async (name) => {
  await page.screenshot({ path: OUT + name });
  console.log("  ->", name);
};
const reset = async () => {
  await lab(() => {
    const s = window.__stLab.getState();
    if (s.mode === "pouring") s.endPour();
    s.clearBench();
    window.__stLab.setState({ selectedId: null, hoverId: null, mode: "idle", drag: null, notice: null });
    window.__stStage?.setFixedTime?.(null);
    const tab = document.querySelector(".cab__handle");
    if (tab?.getAttribute("aria-expanded") === "true") tab.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    // 读数抽屉也要收：上一张图开着，下一张就会半屏被面板盖住
    const drawerTab = document.querySelector(".drawer__tab");
    if (document.querySelector(".drawer--open")) drawerTab?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await lab(() => window.__stStage.debugView(1, { x: 0, y: 96, z: 0 }));
  await page.waitForTimeout(600);
};
const view = async (zoom, x, y) => {
  await lab(([z, fx, fy]) => window.__stStage.debugView(z, { x: fx, y: fy, z: 0 }), [zoom, x, y]);
  await page.waitForTimeout(500);
};
/**
 * 从柜里放一件到台面。
 * `placeFromShelf` 会顺手进入「拖着走」状态（玩家点芯片 → 在台面上落位），
 * 运动学物理体只跟手、不受力。要拍物理后果，必须先 `endDrag()` 交还重力，
 * 否则 tipOver 的冲量会打在运动学体上——瓶子纹丝不动，截图看着像没实现。
 */
const place = async (kind, id, x, z, settle = 900) => {
  await lab(([k, i, px, pz]) => {
    const S = window.__stLab;
    S.getState().placeFromShelf(k, i, px, pz);
    S.getState().endDrag();
  }, [kind, id, x, z]);
  await page.waitForTimeout(settle);
};

const openCab = async (tab) => {
  const expanded = await page.locator(".cab__handle").getAttribute("aria-expanded");
  if (expanded !== "true") await page.locator(".cab__handle").click();
  await page.waitForTimeout(500);
  if (tab) {
    await page.locator(".cab__tab", { hasText: tab }).click();
    await page.waitForTimeout(400);
  }
};

/* ------------------------------ 39 空台面 ------------------------------ */

await lab(() => window.__stLab.setState({ favorites: [] }));
await page.waitForTimeout(400);
await reset();
await shot("39-empty-bench.png");

/* --------------------------- 40 器材页签 --------------------------- */

await openCab("器材");
await shot("40-cab-apparatus.png");

/* --------------------------- 41 试剂 + 详情 --------------------------- */

await page.locator(".cab__tab", { hasText: "试剂" }).click();
await page.waitForTimeout(500);
await page.locator(".cab__item").first().click();
await page.waitForTimeout(500);
await shot("41-cab-reagents.png");

/* ---------------------------- 42 收藏架 ---------------------------- */

await page.keyboard.press("Escape");
await page.waitForTimeout(400);
// 六瓶必须是**试剂**目录里真实存在的六种（硫酸铜五水合物在固体罐里，不在试剂架）
await lab(() => window.__stLab.setState({
  favorites: ["hcl", "naoh", "phenolphthalein", "hno3", "ammonia", "koh"],
}));
await page.waitForTimeout(800);
await view(1.4, 0, 470);
await shot("42-favorite-shelf.png");

/* ---------------------------- 43 选中烧杯 ---------------------------- */

await reset();
await place("apparatus", "beaker_250ml", 0, 60);
await lab(() => {
  const S = window.__stLab;
  const s = S.getState();
  S.setState({ selectedId: s.items[s.items.length - 1]?.instance_id ?? null });
});
await page.waitForTimeout(500);
await view(2.1, 0, 70);
await shot("43-selected.png");

/* ----------------------------- 44 倾覆 ----------------------------- */

await reset();
await place("reagent", "naoh", -120, 60, 1200);
// 真推倒：走物理层（rapier 写回 fall_rot_deg / fall_y_mm），不是手动掰一个角度
await lab(() => {
  const S = window.__stLab;
  const raw = window.__stStage._raw();
  const it = S.getState().items[S.getState().items.length - 1];
  if (it) raw.physics.tipOver(it.instance_id);
});
// 洒液提示 3.6 s 自动消失：1.4 s 时拍，液渍已摊开、提示还在
await page.waitForTimeout(1400);
// 倾覆这张不显示选中框：构图要读的是「躺倒 + 液面仍水平 + 洒出账」，
// 选框会把注意力拉回「选中」而不是「物理后果」
await lab(() => window.__stLab.setState({ selectedId: null }));
await page.waitForTimeout(300);
await view(2.2, -120, 20);
await shot("44-tipped.png");

/* ----------------------------- 45 碰撞 ----------------------------- */

await reset();
await place("apparatus", "beaker_250ml", -110, 40, 400);
await place("reagent", "hcl", -22, 40, 900);
// 真推：给烧杯 300 mm/s 的水平速度（V4 口径），撞上试剂瓶后两件紧靠、互不穿透
await lab(() => {
  const st = window.__stLab.getState();
  const beaker = st.items.find((i) => i.apparatus_id === "beaker_250ml");
  const rec = beaker ? window.__stStage._raw().physics.items.get(beaker.instance_id) : null;
  rec?.body.setLinvel({ x: 0.3, y: 0 }, true);
});
await page.waitForTimeout(1600);
await lab(() => window.__stLab.setState({ selectedId: null, notice: null }));
await page.waitForTimeout(300);
await view(2.0, -66, 45);
await shot("45-collision.png");

/* ---------------------- 46 读数抽屉（展开） ---------------------- */

await reset();
await place("apparatus", "beaker_250ml", -180, 60);
await lab(() => {
  const S = window.__stLab;
  const s = S.getState();
  S.setState({ selectedId: s.items[s.items.length - 1]?.instance_id ?? null });
});
await page.waitForTimeout(400);
await page.locator(".drawer__tab").click();
await page.waitForTimeout(600);
await view(1.5, -140, 60);
await page.waitForTimeout(300);
await shot("46-readings.png");

await browser.close();
if (errors.length) {
  console.error("\n页面错误（前 5 条）：\n" + errors.slice(0, 5).join("\n"));
} else {
  console.log("\ncapture-return: 8 张完成");
}
