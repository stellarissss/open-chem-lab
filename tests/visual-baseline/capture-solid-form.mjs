/**
 * 016 补章 · 固相形态与晶面观察：黄金截图采集（真实链路）。
 *
 * 用法：先起 gateway + web dev，然后
 *   xvfb-run -a node tests/visual-baseline/capture-solid-form.mjs
 * 产物：36-hot-ice-gelled / 37-magnifier-faces / 38-watch-glass-crystals
 *
 * ── 口径（与 capture-crystal.mjs 同一套，这里是它的延伸）────────────────
 * 脚本里**不允许**出现 `setState` 写 `solids` / `origin:'crystal'` / `contents`；
 * 唯一允许的 `setState` 是清场。晶体只能由「投料 → 溶解 → 冷却 → 成核 → 生长」长出来，
 * 表面皿上的晶体只能用**药匙从烧杯里舀**（`scoopSolid` → `depositHeldSolid`），
 * 与玩家按住在杯底刮晶体是同一个动作。
 *
 * 39 / 40（悬浮与沉降同框、细晶浑浊静置分层）不在本脚本里：见 `docs/specs/016-晶体补齐规格.md`
 * 的「已知缺口」——单分散 d50 + Stokes 全区间下，≥0.1 mm 的晶粒在一个 tick 内沉底，
 * 「细晶悬着、粗晶沉底」这一态需要多分散 CSD 才能出现，当前模型给不出来。
 * 宁可没有这张图，也不许用注入把中间态摆出来。
 */
import { chromium } from './_playwright.mjs';
import { createChain, NEAR, NEAR_TIGHT } from './_chain.mjs';

const TARGET = process.env.ST_URL ?? 'http://localhost:5174/';

const browser = await chromium.launch({
  headless: false,
  args: ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) errors.push('[err] ' + m.text().slice(0, 200)); });

await page.goto(TARGET, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);
await page.addStyleTag({ content: '.nearby-action,.hud-hint,.hud-tip{display:none!important}' });

const { lab, drive, reset, view, shot, runCrystallization } = createChain(page);
const ONLY = (process.env.ONLY ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const want = (k) => ONLY.length === 0 || ONLY.includes(k);

/* ── 37 热冰整杯连片：引晶后 φ 越过 φ_gel，倾倒被锁 ────────────────────── */
if (want('36')) { await reset();
{
  // 配方同 34：80 g 三水合物 + 4 mL 水，58 ℃ 全溶 → 冷到 15 ℃ 过饱和 → 投晶种
  const r = await runCrystallization({
    solidId: 'sodium_acetate_trihydrate', waterMl: 4, solidG: 80,
    heatToK: 358.15, settleTicks: 600, jars: 2, coolToK: 273.15,
  });
  const seeded = await lab(async ([jar, b]) => {
    const st = () => window.__stLab.getState();
    // 晶种多撒几次：晶核越多，同样的过饱和度下总生长面积越大，整杯发白得越快
    //（真实操作里也是「撒一小撮、不是一粒」）。
    let got = 0;
    for (let k = 0; k < 4; k++) {
      const g = await st().scoopSolid(jar, 1.0);
      if (!g || g <= 0) break;
      got += g;
      await st().depositHeldSolid(b);
    }
    for (let i = 0; i < 24000; i++) st().dissolveTick(0.5);
    const it = st().items.find((x) => x.instance_id === b);
    return {
      seeded_g: +(got ?? 0).toFixed(3),
      crystal_g: +(it?.solids?.filter((s) => s.origin === 'crystal')
        .reduce((n, s) => n + s.mass_g, 0) ?? 0).toFixed(2),
      phi: +(it?.solidForm?.slurry.phi ?? 0).toFixed(3),
      phi_gel: it?.solidForm?.slurry.phi_gel ?? null,
      gelled: it?.solidForm?.slurry.gelled ?? false,
      habit: it?.solidForm?.slurry.habit ?? null,
    };
  }, [r.ids.jars[r.ids.jars.length - 1], r.ids.beaker]);
  console.log('  36-seeded', JSON.stringify(seeded));
  // 判据：φ 必须真的越过 φ_gel。不越过就不是「连片凝固」，这张图没有意义。
  if (seeded.gelled !== true) {
    throw new Error(`36：φ=${seeded.phi} 未达 φ_gel=${seeded.phi_gel}，没有凝固，拒绝出图`);
  }

  // 倒扣 5 s 流出 < 1 mL：凝固浆料不能像液体那样流走
  const pour = await lab(([b]) => {
    const st = () => window.__stLab.getState();
    const before = st().items.find((x) => x.instance_id === b)?.volume_mL ?? 0;
    st().beginPour(b, null);
    st().setPourTilt(120);
    for (let i = 0; i < 100; i++) st().pourTick(0.05);   // 5 s
    st().setPourTilt(0);
    void st().endPour();
    const after = st().items.find((x) => x.instance_id === b)?.volume_mL ?? 0;
    return { before: +before.toFixed(2), after: +after.toFixed(2), out: +(before - after).toFixed(3) };
  }, [r.ids.beaker]);
  console.log('  36-pour', JSON.stringify(pour));
  if (pour.out > 1) throw new Error(`36：倒扣 5 s 流出 ${pour.out} mL，凝固浆料不该这么流`);

  await lab(() => window.__stLab.getState().select(null));
  await view(4.2, 0, 26);
  await page.waitForTimeout(400);
  await drive(4);
  await shot('36-hot-ice-gelled.png', NEAR_TIGHT);
} }

/* ── 38 / 39 表面皿上的晶体 + 放大镜下的晶面 ───────────────────────────── */
if (want('37') || want('38')) { await reset();
{
  const placed = await lab(() => {
    const g = window.__stLab.getState();
    // 表面皿摆在右前，放大镜压在皿上方（两者中心距 < 70 mm 才成像）
    const dish = g.placeFromShelf('apparatus', 'watch_glass_90mm', 300, 150); g.endDrag();
    const mag = g.placeFromShelf('apparatus', 'magnifier_50mm', 350, 105); g.endDrag();
    return { dish, mag };
  });
  if (!placed.dish || !placed.mag) throw new Error(`37/37：表面皿或放大镜没上架 ${JSON.stringify(placed)}`);

  // 胆矾：有色晶体是「晶面可读」的前提。无色晶体（明矾）在白皿上八个面亮度差不到 3%，
  // 放大镜里只剩一团白——那是真实光学，不是渲染 bug，所以这一张必须用有色晶体。
  const r = await runCrystallization({
    solidId: 'copper_sulfate_pentahydrate', waterMl: 100, solidG: 62,
    heatToK: 353.15, settleTicks: 4800, coolToK: 278, seedG: 1.0,
  });
  if (!(r.grown.crystal_g > 1)) throw new Error('37/37：真实链路没有长出晶体，拒绝出图');

  // 药匙刮杯底晶体 → 表面皿。舀 5 次约 1 g：够铺满皿心，又不至于堆成一坨看不清单颗。
  const moved = await lab(async ([b, dish]) => {
    const st = () => window.__stLab.getState();
    let got = 0;
    for (let i = 0; i < 10; i++) {
      const g = await st().scoopSolid(b, 1.0);
      if (!g || g <= 0) break;
      got += g;
      await st().depositHeldSolid(dish);
    }
    // 干堆：dissolveTick 对无液体容器也要算固相形态（全沉底、不判凝胶）
    for (let i = 0; i < 4; i++) st().dissolveTick(0.5);
    const d = st().items.find((x) => x.instance_id === dish);
    const src = st().items.find((x) => x.instance_id === b);
    const sf = d?.solidForm;
    return {
      scooped_g: +got.toFixed(3),
      dish_g: +(d?.solids?.reduce((n, s) => n + s.mass_g, 0) ?? 0).toFixed(3),
      origin: d?.solids?.[0]?.origin ?? null,
      d50_mm: +(d?.solids?.[0]?.d50_mm ?? 0).toFixed(3),
      habit: sf?.slurry.habit ?? null,
      suspended_g: +(sf?.settle?.reduce((n, s) => n + s.suspended_g, 0) ?? -1).toFixed(4),
      settled_g: +(sf?.settle?.reduce((n, s) => n + s.settled_g, 0) ?? -1).toFixed(3),
      gelled: sf?.slurry.gelled ?? null,
      src_left_g: +(src?.solids?.filter((s) => s.origin === 'crystal')
        .reduce((n, s) => n + s.mass_g, 0) ?? 0).toFixed(2),
    };
  }, [r.ids.beaker, placed.dish]);
  console.log('  37/38-moved', JSON.stringify(moved));
  // 转移账：舀出的量必须完整落到皿上，且晶体身份（origin/d50/晶习）跟着走
  if (Math.abs(moved.dish_g - moved.scooped_g) > 1e-3) throw new Error('37/37：转移账不平');
  if (moved.origin !== 'crystal') throw new Error('37/37：舀到皿上的不是晶体（origin 丢了）');
  if (moved.habit !== 'prismatic') throw new Error(`37/37：晶习丢了（${moved.habit}）`);
  // 干堆必须全沉底、不判凝胶——否则表面皿会被当成果冻
  if (moved.suspended_g !== 0) throw new Error(`37/37：干堆出现悬浮 ${moved.suspended_g} g`);
  if (moved.gelled !== false) throw new Error('37/37：干堆被判成凝胶');

  // 39：表面皿上的晶体（近景，看得见「一堆晶体躺在皿心」）
  // 选中态与就近浮标都要收掉：取证的是皿里的晶体，不是 HUD 说明条
  await lab(() => window.__stLab.setState({ selectedId: null, hoverId: null, nearby: null }));
  await view(2.5, 300, 16);
  await page.waitForTimeout(500);
  await drive(3);
  await shot('38-watch-glass-crystals.png', { x: 600, y: 380, width: 440, height: 300 });

  // 37：放大镜下的晶面
  const m = await lab(() => window.__stMagnifier ?? null);
  console.log('  37-magnifier', JSON.stringify(m));
  if (!m || m.on !== true) throw new Error('37：放大镜没有成像（对准判定失败）');
  if (Math.abs(m.px_per_mm - 26.67) > 0.5) throw new Error(`37：观察窗像素密度异常 ${m.px_per_mm}`);
  await page.waitForTimeout(300);
  // 整帧出图：观察窗本身是圆形视场（自带镜框与渐晕），在右上角已经足够独立，
  // 再裁一刀反而会把它切成半圆——它是 HUD 的一部分，不是场景里的物体。
  await shot('37-magnifier-faces.png');
} }

console.log(errors.length
  ? `[capture-solid-form] 页面错误 ${errors.length} 条：\n${errors.slice(0, 5).join('\n')}`
  : '[capture-solid-form] 无页面错误');
await browser.close();
