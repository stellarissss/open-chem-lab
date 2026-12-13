/**
 * 016 结晶：黄金截图采集（真实玩法链路，`D-016-13`）。
 *
 * 用法：先起 gateway + web dev，然后
 *   xvfb-run -a node tests/visual-baseline/capture-crystal.mjs
 * 产物：31-copper-sulfate-crystals / 32-kno3-needles / 33-alum-octahedron /
 *       34-hot-ice-supercooled / 34-hot-ice / 35-filter-cake-yield
 *
 * ── 口径（2026-12-12 返修，这一条比脚本本身重要）────────────────────────
 * 首版脚本用 `setState({solids:[{origin:'crystal'}]})` 直接把终态写进容器再截屏，
 * 于是「无源不画」被拍成了一张有源的照片——源是脚本给的、画也是脚本给的，
 * 两者天然一致，什么也没证明。34 号「热冰」的「过冷无晶体」反证更是无从谈起：
 * 脚本从没让它过冷过。
 *
 * 现在每一张都走玩家能走的路：
 *   上架 → 倒水 → 取粉 → 加固体 → 溶解 → 点火升温 → 熄火冷却 → 成核 → 生长 → 截屏
 * 脚本里**不允许**出现 `setState` 写 `solids` / `origin:'crystal'` / `contents`；
 * 唯一允许的 `setState` 是清场。时间可以快进（批量调 tick），但快进的是时间，
 * 不是结果——每一拍仍然过 `dissolveStep` / `crystallizationStep` / `thermal`。
 */
import { chromium } from './_playwright.mjs';

const TARGET = process.env.ST_URL ?? 'http://localhost:5174/';
const OUT = new URL('.', import.meta.url).pathname;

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

const lab = (fn, arg) => page.evaluate(fn, arg);
// 只拍某几张（调试用）：ONLY=33,34 跳过其余案例。缺省全拍。
const ONLY = (process.env.ONLY ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const want = (k) => ONLY.length === 0 || ONLY.includes(k);
const drive = async (n = 10) => {
  await page.evaluate((k) => new Promise((res) => {
    let i = 0;
    const tick = () => { if (++i >= k) res(); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }), n);
};
const reset = async () => {
  await lab(() => {
    const s = window.__stLab.getState();
    if (s.mode === 'pouring') s.endPour();
    s.clearBench();
    // 关掉页面的三条墙钟（热/溶解/滴管）：脚本自己按 tick 快进，若墙钟同时在跑，
    // 同一个 settleTicks 每次得到的晶体量都不同（实测 16.05 g vs 21.4 g），
    // 黄金截图就不可复现、文档里的读数也对不上。闸门只停自动推进，物理仍走显式 tick。
    s.setClockPaused(true);
    window.__stStage?.setFixedTime?.(null);
    const tab = document.querySelector('.cab__handle');
    if (tab?.getAttribute('aria-expanded') === 'true') tab.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await page.waitForTimeout(300);
};
const view = async (zoom, x, y) => {
  await lab(([z, fx, fy]) => window.__stStage.debugView(z, { x: fx, y: fy, z: 0 }), [zoom, x, y]);
  await page.waitForTimeout(400);
};
/**
 * 截图。`clip` 是**同一帧**的近景裁切（不改相机、不拼图、不后处理）——
 * 整帧里一只 250 mL 烧杯只占 8% 像素，20 g 晶体摊在杯底只有 20 px，
 * 那样的「黄金截图」看不出晶体是什么样子。裁切只是把玩家本来能凑近看的那一块框出来。
 */
const shot = async (name, clip) => {
  await page.screenshot({ path: OUT + name, ...(clip ? { clip } : {}) });
  console.log('  ->', name);
};
/** 烧杯近景（台面中心）：1600×1000 视口里烧杯约在 (500,300) 附近 */
const NEAR = { x: 600, y: 330, width: 420, height: 340 };
/** 热冰更近一档：3 g 晶体在 420×340 的框里只有几十像素，读不出「长出来了」 */
const NEAR_TIGHT = { x: 636, y: 366, width: 330, height: 270 };

/**
 * 真实链路的核心：上架两件 → 倒水 → 取粉加粉 → 溶解 → 点火升温 → 熄火冷却 → 成核生长。
 *
 * 返回**实测读数**（水量、投料、温度轨迹、晶体质量），由调用方断言后决定是否收工。
 * 任何一步不达标就抛错——宁可这张图拍不出来，也不许它靠注入「看起来对」。
 */
async function runCrystallization({
  solidId, waterMl, solidG, heatToK, allowStir = true, settleTicks = 2400, jars = 1, coolToK = 296, seedG = 0,
}) {
  const ids = await lab(([sid, wx, nj]) => {
    const g = window.__stLab.getState();
    const beaker = g.placeFromShelf('apparatus', 'beaker_250ml', 0, 40); g.endDrag();
    const water = g.placeFromShelf('reagent', 'water', -190, 40); g.endDrag();
    // 一只广口瓶只装 ~一百克粉：要称的量超过一瓶就从架子上再取一瓶（真实操作如此）。
    const jarList = [];
    for (let i = 0; i < nj; i++) {
      const id = g.placeFromShelf('solid', sid, -300 + i * 74, 120); g.endDrag();
      if (id) jarList.push(id);
    }
    const burner = g.placeFromShelf('apparatus', 'bunsen_burner', 0, -40); g.endDrag();
    const bath = g.placeFromShelf('apparatus', 'ice_bath', 210, 40); g.endDrag();
    return { beaker, water, jar: jarList[0], jars: jarList, burner, bath };
  }, [solidId, waterMl, jars]);
  if (!ids.beaker || !ids.water || !ids.jar) throw new Error(`上架失败：${JSON.stringify(ids)}`);

  // ── 倒水：倾角由玩家给，流量由托里拆利算，多拍积分到目标体积 ──────────
  await lab(([w, b, want]) => {
    // 每拍都要**现取** store：`g.items` 是调用那一刻的快照，拿它判体积永远读到 0，
    // 于是 for 循环一路倒满（首版把 4 mL 倒成了 83 mL，热冰被稀释成不饱和）。
    const st = () => window.__stLab.getState();
    st().beginPour(w, b);
    st().setPourTilt(75);
    for (let i = 0; i < 4000; i++) {
      st().pourTick(0.01);
      const cur = st().items.find((it) => it.instance_id === b);
      if ((cur?.volume_mL ?? 0) >= want) break;
    }
    st().setPourTilt(0);
    return st().endPour();
  }, [ids.water, ids.beaker, waterMl]);
  await page.waitForTimeout(300);

  // ── 取粉加粉：药匙按「按住蓄积」给量，反复舀直到够秤 ──────────────────
  const loaded = await page.evaluate(async ([jarList, b, want, sid]) => {
    // 每次都取最新 store：`getState()` 的快照里 items 是旧数组，
    // 循环里 await 过若干次之后再用它读，读到的是「还没加粉」的那一刻（首版就栽在这）。
    const st = () => window.__stLab.getState();
    let total = 0;
    // 药匙一次 0.1–0.2 g；一瓶舀空就换下一瓶，直到称够（真实实验也是如此）。
    for (let j = 0; j < jarList.length && total < want; j++) {
      for (let k = 0; k < 1200; k++) {
        if (total >= want) break;
        const got = await st().scoopSolid(jarList[j], 1.0);
        if (!got || got <= 0) break;              // 这瓶舀空了
        await st().depositHeldSolid(b);
        total += got;
      }
    }
    const it = st().items.find((x) => x.instance_id === b);
    const spec = st().solids.find((x) => x.compound_id === sid);
    const frac = spec ? window.__stLib.molarMassAnhydrous(spec) / spec.molar_mass_g_mol : 1;
    const chargedAnhy = (it?.charge ?? []).reduce((n, c) => n + c.anhydrous_g, 0);
    return {
      scooped: +total.toFixed(2),
      // 粉一进杯就在溶（这是真的）：所以「杯里还剩多少固体」不是投料量。
      // 投料量读**投料账**——收率的分母也是它，两边必须是同一本账。
      charged_g: +(chargedAnhy / Math.max(1e-9, frac)).toFixed(2),
      inBeaker: +(it?.solids?.reduce((n, s) => n + s.mass_g, 0) ?? 0).toFixed(2),
      inSolution: +(it?.volume_mL ?? 0).toFixed(1),
    };
  }, [ids.jars, ids.beaker, solidG, solidId]);
  if (loaded.charged_g < solidG * 0.97) throw new Error(`加固体不足（投料账）：${JSON.stringify(loaded)}`);
  if (Math.abs(loaded.charged_g - loaded.scooped) > solidG * 0.03) {
    throw new Error(`投料账与舀出的粉对不上：${JSON.stringify(loaded)}`);
  }

  // ── 溶解：Noyes–Whitney 按真实 dt 积分（这里快进的是时间）────────────
  const dissolved = await lab(([b, n]) => {
    const g = window.__stLab.getState();
    for (let i = 0; i < n; i++) g.dissolveTick(0.5);
    // 必须**现取**：`g` 是进函数那一刻的快照，循环里的 set 不会回写它
    const it = window.__stLab.getState().items.find((x) => x.instance_id === b);
    return {
      temperature_K: +(it?.temperature_K ?? 0).toFixed(2),
      reagentLeft: +(it?.solids?.filter((s) => s.origin !== 'crystal').reduce((n2, s) => n2 + s.mass_g, 0) ?? 0).toFixed(2),
      crystals: it?.solids?.filter((s) => s.origin === 'crystal').length ?? 0,
    };
  }, [ids.beaker, settleTicks]);

  // ── 点火升温：真热账（相变平台、散热、沸腾都在里面）──────────────────
  await lab(([burner, b]) => window.__stLab.getState().toggleHeat(burner, b), [ids.burner, ids.beaker]);
  for (let i = 0; i < 200; i++) {
    await lab(([b, target]) => {
      const g = window.__stLab.getState();
      // 升温的每一拍同时也是**溶解在走**的一拍：热账给 1 s，传质也给 1 s。
      // 页面墙钟被闸门停掉后，这一步必须由脚本显式补——否则「加热时固体在溶」
      // 这件事只在玩家侧成立，采集时 105 g KNO₃ 会一直躺在杯底（32 就这么空过一轮）。
      return g.tickHeat(1.0).then(() => {
        for (let k = 0; k < 2; k++) g.dissolveTick(0.5);
        return (g.items.find((x) => x.instance_id === b)?.temperature_K ?? 0) >= target;
      });
    }, [ids.beaker, heatToK]);
    const hot = await lab((b) => (window.__stLab.getState().items.find((x) => x.instance_id === b)?.temperature_K ?? 0), ids.beaker);
    if (hot >= heatToK) break;
    await page.waitForTimeout(60);
  }

  // ── 保温至全溶：真实操作是「加热搅拌到澄清」再降温 ────────────────────
  // 34 的反证全靠这一步：只要杯底还剩一粒同种固体，`crystallizationStep` 就会
  // 走 seed 通道把它当晶种——那拍出来的「过冷态」里带着 6 g 晶体，反证当场作废。
  // 所以这里一直溶到「看不见未溶固体」为止，最多 1200 拍（10 min 模拟）。
  //
  // 016 二次返修诊断：阈值刻意保留 0.005 g（= 5 mg，肉眼看不到的残量）。
  // 曾试图收紧到 1e-4 / 1e-9 想让 KNO₃ 走均质成核长满，实测反而更糟：
  // Noyes–Whitney 指数趋近的渐近线让残留卡在 ~1e-8 g 清不空，那点残量仍走
  // seed 通道，d50 从 0.25 mm 起、扩散控制生长慢，产量从 19 g 掉到 0.6 g。
  // 结论：19 g 是「有晶种 + 扩散控制生长」的真实结果，不是模型缺陷（纯函数
  // 从干净过饱和起步 300 s 就到 88 g 已复算证实）。不为了图好看扭曲物理，
  // 保留真实链路的真实产量。
  const cleared = await lab(([b]) => {
    const g = window.__stLab.getState();
    for (let i = 0; i < 1200; i++) {
      g.dissolveTick(0.5);
      const cur = window.__stLab.getState().items.find((x) => x.instance_id === b);
      const left = (cur?.solids ?? []).filter((s) => s.origin !== 'crystal')
        .reduce((n, s) => n + s.mass_g, 0);
      if (left < 0.005) return { left_g: +left.toFixed(3), ticks: i + 1 };
    }
    const cur = window.__stLab.getState().items.find((x) => x.instance_id === b);
    return {
      left_g: +((cur?.solids ?? []).filter((s) => s.origin !== 'crystal')
        .reduce((n, s) => n + s.mass_g, 0)).toFixed(3), ticks: 1200,
    };
  }, [ids.beaker]);
  console.log('  clear', JSON.stringify(cleared));

  // ── 熄火 + 坐进冰浴冷却：真物理（水浴换热 400 W/m²K，浴温由冰熔化钉住）──
  const preCool = await lab((b) => window.__stLab.getState().items.find((x) => x.instance_id === b)?.temperature_K ?? 0, ids.beaker);
  await lab(([burner, b]) => window.__stLab.getState().toggleHeat(burner, b), [ids.burner, ids.beaker]);
  const seat = await lab(([b, bath]) => {
    const st = () => window.__stLab.getState();
    const bt = st().items.find((x) => x.instance_id === bath);
    if (!bt) return null;
    st().startDrag(b);
    st().dragTo(bt.x_mm, bt.z_mm);
    st().endDrag();
    return { bathT: +bt.temperature_K.toFixed(1), seated: Boolean(st().items.find((x) => x.instance_id === b)?.bath_of) };
  }, [ids.beaker, ids.bath]);
  if (!seat?.seated) throw new Error('容器没有坐进冰浴（bath_of 未设置）');

  for (let i = 0; i < 400; i++) {
    await lab(() => window.__stLab.getState().tickHeat(1.0));
    const t = await lab((b) => window.__stLab.getState().items.find((x) => x.instance_id === b)?.temperature_K ?? 0, ids.beaker);
    if (t <= coolToK) break;
  }
  const cooled = await lab(([b, bath]) => {
    const st = () => window.__stLab.getState();
    return {
      vesselT: +(st().items.find((x) => x.instance_id === b)?.temperature_K ?? 0).toFixed(1),
      bathT: +(st().items.find((x) => x.instance_id === bath)?.temperature_K ?? 0).toFixed(1),
      iceLeft: +(st().items.find((x) => x.instance_id === bath)?.solids
        ?.filter((sd) => sd.compound_id === 'ice').reduce((n, sd) => n + sd.mass_g, 0) ?? 0).toFixed(1),
    };
  }, [ids.beaker, ids.bath]);
  console.log('  cool', JSON.stringify({ ...cooled, waitedTo: coolToK }));
  // 出浴：放回台面原位（位置即关系，拖出来就出浴）
  await lab((b) => {
    const st = () => window.__stLab.getState();
    st().startDrag(b);
    st().dragTo(0, 40);
    st().endDrag();
  }, ids.beaker);

  // ── 接种（可选）：胆矾这类体系在冰浴里根本到不了均质阈值 ────────────────
  // 62 g 五水合物自带 28 g 结晶水，母液水是 128 g，cb = 31.0 g/100 g 水；
  // 0 ℃ 的溶解度 14.8 → σ 顶到 1.09，而 σ* = 1.24。真实实验里这就是一杯
  // 能澄清很久的过饱和液，得起晶只有两条路：玻璃棒刮壁，或投一粒晶种。
  // 这里取后者（与 34 同一通道），并且**不写 solids**——晶种是玩家舀进去的。
  if (seedG > 0) {
    const seeded = await lab(async ([jar, b, grams]) => {
      const st = () => window.__stLab.getState();
      const got = await st().scoopSolid(jar, grams);
      await st().depositHeldSolid(b);
      for (let i = 0; i < 120; i++) st().dissolveTick(0.5);
      const it = st().items.find((x) => x.instance_id === b);
      return {
        scooped_g: +(got ?? 0).toFixed(3),
        reagentLeft_g: +(it?.solids?.filter((s) => s.origin !== 'crystal')
          .reduce((n, s) => n + s.mass_g, 0) ?? 0).toFixed(3),
      };
    }, [ids.jars[ids.jars.length - 1], ids.beaker, seedG]);
    console.log('  seed', JSON.stringify(seeded));
  }

  // ── 成核与生长：冷却后的过饱和液靠 crystallizationStep 自己长 ─────────
  const grown = await lab(([b, n]) => {
    const g = window.__stLab.getState();
    const trace = [];
    for (let i = 0; i < n; i++) {
      g.dissolveTick(0.5);
      if (i % Math.max(1, Math.floor(n / 6)) === 0) {
        const cur = window.__stLab.getState().items.find((x) => x.instance_id === b);
        trace.push(+(cur?.solids?.reduce((s2, x) => s2 + x.mass_g, 0) ?? 0).toFixed(2));
      }
    }
    // 必须**现取**：`g` 是进函数那一刻的快照，循环里的 set 不会回写它
    const it = window.__stLab.getState().items.find((x) => x.instance_id === b);
    const crystals = it?.solids?.filter((s) => s.origin === 'crystal') ?? [];
    return {
      temperature_K: +(it?.temperature_K ?? 0).toFixed(2),
      volume_mL: +(it?.volume_mL ?? 0).toFixed(1),
      crystal_g: +crystals.reduce((n2, s) => n2 + s.mass_g, 0).toFixed(2),
      d50_mm: +(crystals[0]?.d50_mm ?? 0).toFixed(2),
      entries: crystals.map((c) => [+c.mass_g.toFixed(2), +(c.d50_mm ?? 0).toFixed(2), c.origin, !!c.no_melt]),
      contents: (it?.contents ?? []).map((c) => [c.compound_id, +(c.concentration_mol_L ?? 0).toFixed(3), +(c.volume_L ?? 0).toFixed(4)]),
      solidsLeft: (it?.solids ?? []).map((s) => [s.compound_id, +s.mass_g.toFixed(2), s.origin, s.d32_mm]),
      // 诊断：用页面同一份 crystallizationStep 再算一拍，看它到底判成什么
      trace,
      probe: (() => {
        const sm = {};
        for (const sd of g.solids) sm[sd.compound_id] = sd;
        const o = window.__stLib.crystallizationStep(it, sm, 0.5, {});
        return { grown: +o.grown_g.toFixed(3), ev: o.events.map((e) => e.channel), nac: o.nucleation };
      })(),
      yield: (() => {
        const y = window.__stLib?.chargeYieldOf?.(it, g.solids);
        return y ? +y.yield_frac.toFixed(3) : null;
      })(),
      charged_g: +(((it?.charge ?? []).reduce((n, c) => n + c.anhydrous_g, 0))).toFixed(2),
    };
  }, [ids.beaker, settleTicks]);
  return { ids, loaded, dissolved, preCool, cooled, seat, grown };
}

/* ── 31 胆矾蓝晶体（prismatic）────────────────────────────────────────── */
if (want('31')) { await reset();
{
  // 36 g 五水合物只折 23 g 无水物，100 mL 水在 22 ℃ 本就能溶 21 g——过饱和只有 1.07，
  // 成核阈值根本够不着（首版拍不出晶体就栽在这）。80 ℃ 溶 40 g 无水物（62 g 五水合物），
  // 冷到 22 ℃ 才真正过饱和：析出 ~18 g 无水物 / ~28 g 五水合物。
  const r = await runCrystallization({ solidId: 'copper_sulfate_pentahydrate', waterMl: 100, solidG: 62, heatToK: 353.15, coolToK: 278, seedG: 1.0, settleTicks: 4800 });
  console.log('  31', JSON.stringify(r.grown));
  if (!(r.grown.crystal_g > 1)) throw new Error('31：真实链路没有长出晶体，拒绝出图');
  await view(4.2, 0, 30);
  await shot('31-copper-sulfate-crystals.png', NEAR);
} }

/* ── 32 硝酸钾针状（needle）───────────────────────────────────────────── */
if (want('32')) { await reset();
{
  // 硝酸钾的介稳区宽：成核要等诱导期（σ* = 0.35），一过诱导期就成片长出来。
  // 所以这里的 settleTicks 给足（900 s 的模拟时间），快进的是时间、不是结果。
  const r = await runCrystallization({ solidId: 'potassium_nitrate', waterMl: 100, solidG: 105, heatToK: 353.15, settleTicks: 6000, coolToK: 278 });
  console.log('  32', JSON.stringify(r.grown), 'dissolved', JSON.stringify(r.dissolved));
  if (!(r.grown.crystal_g > 1)) throw new Error('32：真实链路没有长出晶体，拒绝出图');
  await view(4.2, 0, 30);
  await shot('32-kno3-needles.png', NEAR);
} }

/* ── 33 明矾八面体（octahedral）───────────────────────────────────────── */
if (want('33')) { await reset();
{
  const r = await runCrystallization({ solidId: 'potassium_alum_dodecahydrate', waterMl: 100, solidG: 40, heatToK: 353.15, settleTicks: 4800, coolToK: 278, seedG: 0.5 });
  console.log('  33', JSON.stringify(r.grown));
  if (!(r.grown.crystal_g > 1)) throw new Error('33：真实链路没有长出晶体，拒绝出图');
  await view(4.2, 0, 30);
  await shot('33-alum-octahedron.png', NEAR_TIGHT);
} }

/* ── 34 热冰：同一编号两态（过冷 / 投晶种后）──────────────────────────── */
if (want('34')) { await reset();
{
  // 热冰的配方只有一条：**浓度要贴着 58 ℃ 那条线**。
  // 72 g 三水合物自带 28.6 g 结晶水（72 × 0.397），再兑约 4 mL 水 → 无水物 43.4 g / 水 32.5 g
  // ≈ 134 g/100 g 水：比 20 ℃ 的溶解度 123.5 高出一截（真过饱和），又正好落在 58 ℃ 的
  // 溶解度 136.5 之下（所以一加热就全溶、一冷就又过饱和）。这就是「热冰」二字的全部含义。
  // 兑 30 mL 水会把它稀释到 112（不饱和，永远析不出）；一点水都不加则越过 peritectic
  // 0.6028，58 ℃ 处会沉出无水盐，那几克晶体会当晶种，过冷态里就带着晶体——
  // 这张「无晶体」的反证当场作废（返修时就撞到了：1.18 g，d50 0.06 mm）。
  // 兑 4 mL（w_salt 0.571 < 0.58）才停在 hydrate 支上：58 ℃ 全溶、冷下来过饱和、且一个晶核都没有。
  // σ* = 54.5（89 K 最大过冷度反推）意味着不投晶种它就一直过冷——这正是要拍的那一态。
  const r = await runCrystallization({
    solidId: 'sodium_acetate_trihydrate', waterMl: 4, solidG: 80, heatToK: 358.15, settleTicks: 600, jars: 2, coolToK: 288,
  });
  console.log('  34', JSON.stringify(r.grown));
  // 过冷态：屏上**一个晶体都没有**——这是「无源不画」唯一能证伪的一枪。
  // 016 二次返修：这里必须**抛错**，不是「打一行警告仍然出图」。若过冷态真长出晶体，
  // 说明成核状态没归零 / σ* 判据失效 / 引晶源泄漏——那是要修的 bug，绝不能盖一张
  // 名为「无晶体」的图过去（否则验证的是「看起来对」而不是「真的没发生」）。
  if (r.grown.crystal_g !== 0) {
    throw new Error(`34 过冷态出现 ${r.grown.crystal_g} g 晶体（σ<σ* 却自发成核，或成核状态未归零），拒绝出图`);
  }
  await view(4.2, 0, 26);
  await shot('34-hot-ice-supercooled.png', NEAR_TIGHT);

  // 投同种固体（引晶）：药匙从同一瓶里舀一点撒进去，晶体从此处开始长
  const seeded = await page.evaluate(async ([jar, b]) => {
    const st = () => window.__stLab.getState();
    const got = await st().scoopSolid(jar, 0.6);
    await st().depositHeldSolid(b);
    // 引晶后的蔓延要给足时间：热冰在真实烧杯里几十秒整杯发白，但那是枝晶铺开，
    // 模型走的是扩散控制生长（G = 2D/d·(c−c_sat)），慢得多。给它 20 min 模拟时间，
    // 读数仍由物理给，不调生长系数。
    for (let i = 0; i < 6000; i++) st().dissolveTick(0.5);
    const it = st().items.find((x) => x.instance_id === b);
    const crystals = it?.solids?.filter((s) => s.origin === 'crystal') ?? [];
    return { seeded_g: got, crystal_g: +crystals.reduce((n, s) => n + s.mass_g, 0).toFixed(2) };
  }, [r.ids.jars[r.ids.jars.length - 1], r.ids.beaker]);
  console.log('  34-seeded', JSON.stringify(seeded));
  if (!(seeded.crystal_g > 1)) throw new Error('34：投晶种后仍未结晶，拒绝出图');
  await view(4.2, 0, 26);
  await shot('34-hot-ice.png', NEAR_TIGHT);
} }

/* ── 35 滤饼与收率：结晶液倒进漏斗 → Ruth 过滤 → 滤饼 ──────────────────── */
if (want('35')) { await reset();
{
  const r = await runCrystallization({ solidId: 'copper_sulfate_pentahydrate', waterMl: 100, solidG: 62, heatToK: 353.15, coolToK: 278, seedG: 1.0, settleTicks: 4800 });
  console.log('  35-crystal', JSON.stringify(r.grown));
  if (!(r.grown.crystal_g > 1)) throw new Error('35：没有晶体可滤，拒绝出图');

  const setup = await lab(() => {
    const g = window.__stLab.getState();
    const flask = g.placeFromShelf('apparatus', 'flask_250ml', 40, 60); g.endDrag();
    const funnel = g.placeFromShelf('apparatus', 'funnel_60mm', 40, 60); g.endDrag();
    const paper = g.placeFromShelf('apparatus', 'filter_paper_90mm', -330, 40); g.endDrag();
    const j1 = g.connectJoints(flask, funnel, 'funnel_in_mouth');
    const j2 = g.connectJoints(funnel, paper, 'paper_in_funnel');
    return { flask, funnel, paper, j1, j2 };
  });
  if (!setup.j1 || !setup.j2) throw new Error('35：漏斗装配失败');

  // 倒进漏斗：真实倾倒 → 锥斗里排队 → Ruth 按滤饼厚度限速。
  // 漏斗只有 60 mL，一杯 110 mL 的晶浆要分几次倒、边倒边滤（真实操作也是这样，
  // 一次倒满只会溢出来）。每一轮都读**现取**的 store，不拿快照判体积。
  const pourTrace = await lab(([b, f]) => {
    const st = () => window.__stLab.getState();
    const trace = [];
    for (let round = 0; round < 20; round++) {
      const src0 = st().items.find((it) => it.instance_id === b);
      if (!src0 || src0.volume_mL < 2) break;
      st().beginPour(b, f);
      st().setPourTilt(95);
      for (let i = 0; i < 400; i++) {
        st().pourTick(0.01);
        const fu = st().items.find((it) => it.instance_id === f);
        if ((fu?.volume_mL ?? 0) > 50) break;
      }
      st().setPourTilt(0);
      void st().endPour();
      // 边倒边滤：不滤下去就倒不进第二轮（漏斗不是无底洞）
      for (let i = 0; i < 3000; i++) st().filterTick(0.25);
      const src1 = st().items.find((it) => it.instance_id === b);
      trace.push(+(src1?.volume_mL ?? 0).toFixed(1));
    }
    return trace;
  }, [r.ids.beaker, setup.funnel]);
  console.log('  35-pour', JSON.stringify(pourTrace));
  // 收尾：把锥斗和滤纸上的母液滤干。分块推进——一次性跑几万拍会把渲染线程占死，
  // Playwright 那边先超时、页面被回收（首版就崩在这）。
  for (let k = 0; k < 8; k++) {
    await lab((f) => {
      const g = window.__stLab.getState();
      for (let i = 0; i < 500; i++) g.filterTick(0.25);
    }, setup.funnel);
    await page.waitForTimeout(10);
  }
  const cake = await lab((f) => {
    const g = window.__stLab.getState();
    const it = window.__stLab.getState().items.find((x) => x.instance_id === f);
    return {
      cake_g: +(it?.filter?.cake_g ?? 0).toFixed(2),
      crystal_g: +(it?.filter?.crystal_g ?? 0).toFixed(2),
      cake_color: it?.filter?.cake_color ?? null,
      filtrate_mL: Math.round(it?.filter?.filtrate_mL ?? 0),
    };
  }, setup.funnel);
  console.log('  35-cake', JSON.stringify(cake));
  if (!(cake.crystal_g > 0.5)) throw new Error('35：滤饼里没有晶体，拒绝出图');
  await lab((f) => window.__stLab.getState().select(f), setup.funnel);
  await view(2.5, 10, 162);
  await page.waitForTimeout(500);
  await drive(4);
  await shot('35-filter-cake-yield.png', { x: 150, y: 140, width: 660, height: 560 });
} }

console.log(errors.length
  ? `[capture-crystal] 页面错误 ${errors.length} 条：\n${errors.slice(0, 5).join('\n')}`
  : '[capture-crystal] 无页面错误');
await browser.close();
