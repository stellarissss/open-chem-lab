/**
 * 真实链路驱动（016 二次返修抽出，017 复用）。
 *
 * 为什么抽出来：`capture-crystal.mjs` 里的那段「上架 → 倒水 → 取粉 → 溶解 → 升温 →
 * 冷却 → 成核 → 生长」不是某一张图的配景，而是**任何固相证据**都必须走的路。
 * 把它复制进第二个脚本，等于允许两份链路各自演化——某天一份修了「必须现取 store」，
 * 另一份还留着快照 bug，两张图的读数就对不上了。
 *
 * 因此：链路只有一份，脚本只负责「摆场景 + 截图 + 断言读数」。
 * 新增采集一律 `createChain(page)` 后调用 `runCrystallization(...)`。
 */
/** 烧杯近景（台面中心）：1600×1000 视口里烧杯约在 (500,300) 附近 */
export const NEAR = { x: 600, y: 330, width: 420, height: 340 };
export const NEAR_TIGHT = { x: 636, y: 366, width: 330, height: 270 };

/**
 * 绑定到一个页面实例，返回整套驱动。
 *
 * `outDir` 缺省为本目录（截图落盘位置）；调用方一般不用改。
 */
export function createChain(page, { outDir = new URL('.', import.meta.url).pathname } = {}) {
  const OUT = outDir;
  const lab = (fn, arg) => page.evaluate(fn, arg);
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

  return { lab, drive, reset, view, shot, runCrystallization };
}
