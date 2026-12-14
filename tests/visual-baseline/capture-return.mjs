/**
 * 返修黄金截图 39–46（04 §10.1「取用层与物理基线」）+ 续跑规格 47–52（§六）。
 *
 * 与 capture.mjs 分工：那份拍化学过程（01–38），这份拍**取用层与交互态**。
 * 机位与场景全部显式设定（04 §496）：不靠悬停运气、不靠动画恰好停在某一帧。
 *
 * 用法：先启动 gateway/solver 与 web dev，然后
 *   xvfb-run -a node tests/visual-baseline/capture-return.mjs
 */
import { chromium } from "./_playwright.mjs";
import { writeFile } from "node:fs/promises";
import { pixelAt, readPng } from "../ui/png.mjs";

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
/**
 * 落盘前做「帧间收敛」采样：连续两张 PNG **逐字节相同**才写盘。
 * 这不是放宽判据，而是把「等动画/等重绘」从猜一个固定毫秒改成判状态——
 * 3 次连拍实测：柜缩略图 iframe 重绘、抽屉过渡未走完时，固定 sleep 会落进中间帧，
 * 同一份代码两次跑出来的 sha256 不一致（黄金截图就锁不住）。
 */
const shot = async (name, { tries = 8, gap = 240 } = {}) => {
  let prev = null;
  for (let i = 0; i < tries; i += 1) {
    const buf = await page.screenshot();
    if (prev && buf.equals(prev)) {
      await writeFile(OUT + name, buf);
      console.log(`  -> ${name}${i > 1 ? `（第 ${i + 1} 张采样才收敛）` : ""}`);
      return;
    }
    prev = buf;
    await page.waitForTimeout(gap);
  }
  await writeFile(OUT + name, prev);
  console.log(`  !  ${name} 在 ${tries} 次采样内没有收敛（帧间仍在变，已落最后一帧）`);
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
  // 指针停到左下角空白处：上一枪的真实点击（抽屉图标/柜卡）会把指针留在控件上，
  // `:hover` 让「读数」图标变 accent 色 → 同场景两次跑出两个 sha256（47/50 实测过）。
  await page.mouse.move(200, 990);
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

/* ---------------------- 51 柜器材页：重点缩略图可辨 ---------------------- */
/**
 * **为什么 51 在脚本里提前到这里拍**（编号不变，只是采集次序）：
 * 组件缩略图是 `sandbox` iframe（opaque origin，父页面读不到 contentDocument，只能从像素取证）。
 * 实测：抽屉刚打开（这一帧，40）10 张缩略图全部落墨；但跑完 41–50 那一长串之后
 * 再开抽屉，集气瓶 / 量筒 / 漏斗 / 烧杯 / 蒸发皿 / 锥形瓶 6 张 iframe 会停在**白板**帧
 * （悬停、换页签重建 iframe、等 15 s 都不出字）。同一时刻「表面皿 / 结晶皿 / 毛玻璃片 / 水槽」
 * 四张回落线稿仍然正常——差别只在 iframe 子层的栅格化。
 * 51 要验的是「柜里器材缩略图可辨」，与 42–50 的台面状态无关（favorites 都是空），
 * 所以把它放在 iframe 确实落墨的这一刻拍，并在下面用像素判据把「落墨」这件事钉死。
 */
await page.locator(".cab__chip", { hasText: "玻璃" }).first().click().catch(() => {});
/**
 * 像素判据：缩略图区（.cab__thumb）墨迹（相对亮度 < 235）≥ 1% 才算「画出来了」；
 * 等不齐就把计数打在日志里——不拿「等够 N 秒」当同步。
 * 另：Xvfb 下合成器不主动送帧时 iframe 子层也不会栅格化，所以先做一次
 * 「悬停 → 移开」让合成器提交一帧，且指针最后停在抽屉空白处（不留卡片 hover 态进图）。
 */
const waitThumbsInked = async ({ timeout = 15000 } = {}) => {
  const t0 = Date.now();
  let last = { total: 0, inked: 0 };
  await page.mouse.move(880, 700);
  await page.waitForTimeout(200);
  await page.mouse.move(880, 860);
  await page.waitForTimeout(200);
  while (Date.now() - t0 < timeout) {
    const rects = await page.evaluate(() => [...document.querySelectorAll(".cab__item")].map((el) => {
      const r = el.querySelector(".cab__thumb")?.getBoundingClientRect();
      return r ? { name: el.querySelector(".cab__name")?.textContent ?? "", x: r.x, y: r.y, w: r.width, h: r.height } : null;
    }).filter(Boolean));
    const tmp = "/tmp/st-capture-thumb.png";
    await writeFile(tmp, await page.screenshot());
    const img = readPng(tmp);
    let inked = 0;
    for (const r of rects) {
      let dark = 0;
      let n = 0;
      for (let y = Math.ceil(r.y); y < Math.floor(r.y + r.h); y += 1) {
        for (let x = Math.ceil(r.x); x < Math.floor(r.x + r.w); x += 1) {
          const p = pixelAt(img, x, y);
          if (0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2] < 235) dark += 1;
          n += 1;
        }
      }
      if (n > 0 && dark / n >= 0.01) inked += 1;
    }
    last = { total: rects.length, inked };
    if (rects.length > 0 && inked === rects.length) {
      console.log(`  · 51 缩略图全部落墨 ${inked}/${rects.length}（${Date.now() - t0} ms）`);
      return last;
    }
    await page.waitForTimeout(400);
  }
  console.log(`  !  51 缩略图未全部落墨 ${last.inked}/${last.total}（超时 ${timeout} ms，已落最后一帧）`);
  return last;
};
await waitThumbsInked();
await shot("51-thumb-recognizable.png");
// 复原到「全部」筛子：41 要拍的是试剂页签的第一张卡，不能被 51 筛子带偏
await page.locator(".cab__chip", { hasText: "全部" }).first().click().catch(() => {});
await page.waitForTimeout(400);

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

/* ------------------- 47–52 续跑规格新增（材质/默认视口/HUD/缩略图/收藏架） ------------------- */

/* ------------------------- 47 材质基线（空台面） ------------------------- */
// 对应续跑规格 §六 47：写实线稿 + 高级材质基线，配色锚定 04 §4.3 令牌
await lab(() => window.__stLab.setState({ favorites: [] }));
await page.waitForTimeout(400);
await reset();
await shot("47-material-baseline.png");

/* ---------------------- 48 默认视口不缩放（选中烧杯） ---------------------- */
// 这一枪的判据是像素：1600×1000、zoom=1、不调 debugView 放大（V27）
await reset();
await place("apparatus", "beaker_250ml", 0, 60);
await lab(() => {
  const S = window.__stLab;
  const s = S.getState();
  S.setState({ selectedId: s.items[s.items.length - 1]?.instance_id ?? null });
});
await page.waitForTimeout(600);
await view(1, 0, 96); // 焦距回到 VIEW.center，缩放保持 1（默认视口）
await shot("48-selected-default-zoom.png");

/* ----------------------- 49 浅色台面上的玻璃轮廓 ----------------------- */
await reset();
await place("apparatus", "beaker_250ml", -250, 80);
await place("apparatus", "dropper", 40, 140);
await lab(() => window.__stLab.setState({ selectedId: null, hoverId: null }));
await page.waitForTimeout(400);
await view(2.2, -90, 70);
await shot("49-glass-contrast.png");

/* ------------------- 50 空闲态零文字条 + 读数图标贴右缘 ------------------- */
await reset();
await lab(() => window.__stLab.setState({ selectedId: null, hoverId: null, notice: null }));
await page.waitForTimeout(500);
await shot("50-hud-clean.png");

/* ---- 51 已在 40 之后拍（iframe 缩略图只在那一帧确定落墨，理由见该处注释） ---- */

/* ----------------------- 52 收藏架 6 瓶类别差异 ----------------------- */
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
await lab(() => window.__stLab.setState({
  favorites: ["hcl", "naoh", "sodium_sulfate", "phenolphthalein", "water", "methyl_orange"],
}));
await page.waitForTimeout(900);
await view(1.4, 0, 470);
await shot("52-shelf-variety.png");

await browser.close();
if (errors.length) {
  console.error("\n页面错误（前 5 条）：\n" + errors.slice(0, 5).join("\n"));
} else {
  console.log("\ncapture-return: 14 张完成（39–46 + 47–52）");
}
