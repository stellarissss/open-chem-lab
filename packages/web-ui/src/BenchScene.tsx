/**
 * BenchScene.tsx — 实验台主视图：Three.js 舞台 + React DOM HUD（spec-013）
 *
 * HUD 只承载信息与操作入口；一切场景内容在 WebGL 中渲染。
 * 场景内贴标仅选中容器显示，不遮挡器材主体（04 §八）；位置在 rAF 中直接改 DOM，避免逐帧重渲染。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Cabinet from "./Cabinet";
import SpeciesPanel from "./SpeciesPanel";
import SnapshotPanel from "./SnapshotPanel";
import TemperatureAxis from "./TemperatureAxis";
import { balanceReadingOf, shapeOf, solveContainer, usageHintOf, useLab, type NearbyAction } from "./lab";
import { cakePurityOf, chargeYieldOf, crystallizedFractionOf } from "./benchSolids";
import { LabStage, type StageStats } from "./scene/stage";
import { initPhysics } from "./scene/physics2d";
import type { ShelfReagent } from "./scene/bench";

const ICON_POUR = (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 5h6l1.5 9H3.5L4 5z" />
    <path d="M4 5l-1-2h8l-1 2" />
    <path d="M13.5 12c3 2.2 4.2 4.4 4.2 6.6" strokeDasharray="2 2.4" />
    <path d="M17.7 18.6v2.8" />
  </svg>
);
const ICON_ADD = (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 9h10l1.4 8H2.6L4 9z" />
    <path d="M15 7l4 4M19 7l-4 4" />
  </svg>
);
const ICON_CONNECT = (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 3v6M15 3v6" />
    <path d="M6 9h12v3a6 6 0 01-12 0V9z" />
    <path d="M12 18v3" />
  </svg>
);
const ICON_HEAT = (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3c2.6 3.4 4 5.8 4 8a4 4 0 11-8 0c0-2.2 1.4-4.6 4-8z" />
    <path d="M10 21h4" />
  </svg>
);
/** 倒扣入水：瓶口朝下 + 水面线（排水集气的起手式）。 */
const ICON_SINK = (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 4h8v10H8z" />
    <path d="M7 4h10" />
    <path d="M2 17h20" strokeDasharray="2 2.2" />
    <path d="M12 14v5M9.6 16.6L12 19.2l2.4-2.6" />
  </svg>
);
/** 提出水面：瓶子 + 向上箭头。 */
const ICON_LIFT = (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 10h8v10H8z" />
    <path d="M7 10h10" />
    <path d="M12 7V2M9.6 4.4L12 2l2.4 2.4" />
    <path d="M2 20h20" strokeDasharray="2 2.2" />
  </svg>
);
/** 验满：木条的火苗伸到瓶口。 */
const ICON_EMBER = (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 19L13 8" />
    <path d="M13 8c1.2-1.4 2.4-1.9 3.2-3 .8 1.2 1 2.4.6 3.6" />
    <path d="M17.5 6.5c1 1.6 1.2 3 0 4.2" />
    <path d="M14 14h7v6h-7z" />
  </svg>
);

interface LabelInfo {
  id: string;
  title: string;
  meta: string;
  /** 痕量试剂的操作提示（来自试剂卡 applicability，不是前端硬编码名单） */
  hint?: string | null;
}

/** 连接状态的人话（不把 WS 原始状态码甩给玩家）。 */
function wsLabel(s: string): string {
  if (s === "on") return "实时求解已连接";
  if (s === "connecting") return "正在连接求解服务";
  if (s === "error") return "求解服务未连接";
  return "求解服务离线";
}

/** 错误文案人话化：页面任何位置不出现 HTTP 5xx / WS / 实例 ID / ruleset 前缀（04 §八）。 */
function humanError(raw: string): string {
  if (/HTTP\s*5\d\d/i.test(raw)) return "求解服务暂时不可用，已保留上次读数";
  if (/HTTP\s*4\d\d/i.test(raw)) return "请求被拒绝，请重试";
  if (/WS|websocket/i.test(raw)) return "求解服务未连接";
  if (/timeout|超时/i.test(raw)) return "求解超时，已保留上次读数";
  return "求解服务未连接";
}

export default function BenchScene() {
  const catalogLoaded = useLab((s) => s.catalogLoaded);
  const error = useLab((s) => s.error);
  const loadCatalog = useLab((s) => s.loadCatalog);
  const connectWs = useLab((s) => s.connectWs);
  const reagents = useLab((s) => s.reagents);
  const mode = useLab((s) => s.mode);
  const nearby = useLab((s) => s.nearby);
  const selectedId = useLab((s) => s.selectedId);
  const autoFocus = useLab((s) => s.autoFocus);
  const selectedPanel = useLab((s) => s.selectedPanel);
  const loading = useLab((s) => s.loading);
  const wsStatus = useLab((s) => s.wsStatus);
  const rulesetVersion = useLab((s) => s.rulesetVersion);
  const favorites = useLab((s) => s.favorites);
  const scoopHold = useLab((s) => s.scoopHold);
  const dropperHold = useLab((s) => s.dropperHold);
  const heldSolid = useLab((s) => s.heldSolid);
  const snapshot = useLab((s) => s.snapshot);
  const snapshotBusy = useLab((s) => s.snapshotBusy);
  const notice = useLab((s) => s.notice);
  // 选中件的上下文动作（接口抹肥皂水 / 装配拔下 / 天平去皮）：只在选中时出现，
  // 并与「移开」一起放进选中件旁边的浮标——不再常驻底部中央（04 §八、续跑规格 P1-3）。
  const selJointId = useLab((s) => (selectedId
    ? s.joints.find((x) => x.host_id === selectedId)?.joint_id ?? null : null));
  const selGuestJointId = useLab((s) => (selectedId
    ? s.joints.find((j) => j.guest_id === selectedId)?.joint_id ?? null : null));
  const selIsBalance = useLab((s) => {
    const it = selectedId ? s.items.find((i) => i.instance_id === selectedId) : undefined;
    if (!it) return false;
    const ap = s.apparatus.find((a) => a.apparatus_id === it.apparatus_id);
    return it.apparatus_id === "electronic_balance" || Boolean(ap?.physics?.draft_shield);
  });

  const rootRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<LabStage | null>(null);
  const [booted, setBooted] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // 器材柜（011）：装置不再陈列在台面前沿，改为从柜体抽屉取用
  const [cabOpen, setCabOpen] = useState(false);
  const [snapshotOpen, setSnapshotOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [label, setLabel] = useState<LabelInfo | null>(null);
  /** 抹肥皂水后的观察结果（只是现象：冒泡 / 不动，不给「漏/不漏」的结论） */
  const [soap, setSoap] = useState<{ jointId: string; bubbles: boolean } | null>(null);

  // 移除器材：Delete/Backspace 删掉当前选中件（输入框里不抢键）。
  // 以前 store 有 closeItem/clearBench 但 UI 零入口，台面摆满后玩家只能刷新页面。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      const st = useLab.getState();
      if (!st.selectedId || st.mode === "pouring") return;
      e.preventDefault();
      st.closeItem(st.selectedId);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => { void loadCatalog(); return connectWs(); }, [loadCatalog, connectWs]);

  // 后果提示自动消失：3.6 s 够读完一句话，又不至于一直挂在台面上
  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => useLab.setState({ notice: null }), 3600);
    return () => window.clearTimeout(id);
  }, [notice]);

  useEffect(() => {
    if (catalogLoaded || error) setBooted(true);
  }, [catalogLoaded, error]);

  // 舞台创建：货架试剂来自 ruleset（前端零硬编码）；失败时仍渲染空场景。
  useEffect(() => {
    if (!booted || !rootRef.current || stageRef.current) return;
    let cancelled = false;
    let created: LabStage | null = null;
    const start = async (): Promise<void> => {
      // rapier 的 WASM 必须先 init 一次；这之前建世界会抛「rapier 未初始化」。
      await initPhysics();
      if (cancelled || !rootRef.current || stageRef.current) return;
    // 架上只放收藏（最多 6 瓶）；目录其余内容在柜里（04 §3.2）。
    const shelf: ShelfReagent[] = useLab.getState().favorites
      .map((id) => reagents.find((r) => r.compound_id === id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r))
      .map((r) => ({
        compound_id: r.compound_id,
        label: r.label,
        formula: r.formula,
        hazard: r.hazard,
        solutionColor: r.solution_color,
        solvent: r.solvent,
        category: r.category,
        concentrationMolL: r.concentration_mol_L,
      }));
    const stage = new LabStage(rootRef.current, {
      onDragStart: (id) => useLab.getState().startDrag(id),
      onDragTo: (x, z) => useLab.getState().dragTo(x, z),
      onDragEnd: () => useLab.getState().endDrag(),
      onShelfPlace: (kind, id, x, z) => { useLab.getState().placeFromShelf(kind, id, x, z); },
      onScoopHold: (jarId, ratio) => useLab.setState({ scoopHold: ratio === null ? null : { jarId, ratio } }),
      onScoop: (jarId, ratio) => { void useLab.getState().scoopSolid(jarId, ratio); },
      onDropperHold: (toolId, holding) => {
        if (holding) useLab.getState().dropperStart(toolId);
        else void useLab.getState().dropperEnd();
      },
      onPourTilt: (deg) => useLab.getState().setPourTilt(deg),
      onEndPour: () => { void useLab.getState().endPour(); },
      onSelect: (id) => useLab.getState().select(id),
      onHover: (id) => useLab.getState().setHover(id),
      // 统计只写调试出口，不进 React 状态：否则每 500 ms 触发一次整树重渲染，破坏渲染与 React 解耦
      onStats: (s) => { (window as unknown as { __stStats?: StageStats }).__stStats = s; },
      onZoom: (z) => setZoom(z),
    }, shelf);
    stageRef.current = stage;
    created = stage;
    if (import.meta.env.DEV) {
      (window as unknown as { __stStage?: unknown }).__stStage = {
        measure: (id: string) => stage.measure(id),
        screenOf: (x: number, y: number, z: number) => stage.screenOf(x, y, z),
        benchPoint: (x: number, y: number) => stage.benchPointFromClient(x, y),
        setFixedTime: (t: number | null) => stage.setFixedTime(t),
        getZoom: () => stage.getZoom(),
        debugInstances: () => stage.debugInstances(),
        debugPick: (x: number, y: number) => stage.debugPick(x, y),
        debugTree: () => stage.debugTree(),
        debugNearBench: () => stage.debugNearBench(),
        debugToggle: (w: "bench" | "shelf" | "overlays", v: boolean) => stage.debugToggle(w, v),
        debugHideReagents: (v: boolean) => stage.debugHideReagents(v),
        debugReagentChildren: () => stage.debugReagentChildren(),
        debugChildVisible: (i: number, v: boolean) => stage.debugChildVisible(i, v),
        debugView: (z: number, f?: { x: number; y: number; z: number }) => stage.debugView(z, f),
        _raw: () => stage,
      };
    }
    };
    void start();
    return () => {
      cancelled = true;
      created?.dispose();
      if (stageRef.current === created) stageRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booted]);

  // 临近交互检测：100 ms 轮询一次（不随拖拽逐帧重渲染）。
  useEffect(() => {
    const id = window.setInterval(() => useLab.getState().refreshNearby(), 120);
    return () => window.clearInterval(id);
  }, []);

  // 热驱动：按真实经过时间推进热演化（每次请求返回后再次排期，避免堆积）。
  //
  // 016 返修：不再以「有没有火」为门槛。真实实验室里每个容器都在跟环境换热——
  // 撤火后自然冷却、冰浴里被冷水带走、结晶放热让温度回升，这些都不需要火焰。
  // 「这一拍谁需要推进」由 tickHeat 自己筛（有内容、未破、且偏离环境 / 欠热），
  // 没东西可做时它立刻返回、不发请求。
  useEffect(() => {
    let inflight = false;
    let last = performance.now();
    const id = window.setInterval(async () => {
      if (inflight) return;
      const now = performance.now();
      const dt = Math.max(0.2, Math.min(3, (now - last) / 1000));
      last = now;
      // 采集闸门：暂停时只更新时间戳，不推进物理（恢复后不会补一大步）
      if (useLab.getState().clockPaused) return;
      inflight = true;
      try { await useLab.getState().tickHeat(dt); } finally { inflight = false; }
    }, 900);
    return () => window.clearInterval(id);
  }, []);

  /**
   * 溶解驱动：每 250 ms 推进一次传质（未溶固体 → 已溶），有净溶解时节流重解。
   * 速率来自 Noyes–Whitney（面积随剩余质量缩小、搅拌提高滑移速度），不是按秒数递减。
   */
  useEffect(() => {
    const lastSolid = new Map<string, number>();
    const lastSolve = new Map<string, number>();
    const lastHeat = new Map<string, number>();
    let lastTick = performance.now();
    const id = window.setInterval(() => {
      const st = useLab.getState();
      // 用**真实经过时间**积分：标签页切走 / 主线程卡顿时，固定 0.25 s 会让溶解
      // 比真实慢（质量下降曲线随之失真），而 Noyes–Whitney 的 dt 本来就是秒。
      const nowTick = performance.now();
      const dt = Math.min(1.5, Math.max(0.02, (nowTick - lastTick) / 1000));
      lastTick = nowTick;
      if (useLab.getState().clockPaused) return;
      st.dissolveTick(dt);
      // 装置演化（干烧 → 损伤 → 裂纹 → 贯穿）：与加热请求解耦，
      // 空烧的容器没有求解请求可搭车，必须自己有一条时钟。
      st.deviceTick(dt);
      // 018 P1-1：乳化带静置恢复按真实 dt 衰减（搅拌中保持；clockPaused 已在上方返回）
      st.emulsionTick(dt);
      // 018：搅拌是真实操作，但旧链路只在倒液/滴加时才求解——拖棒划圈永不产生
      // 乳化带指令。搅拌中节流重解（同一容器最多 1.2 s 一次），松手后按 τ 渐隐。
      const stirNow = useLab.getState().stirring;
      if (stirNow && Math.abs(stirNow.rateRadS) > 0.2) {
        const vs = useLab.getState().items.find((i) => i.instance_id === stirNow.vesselId);
        if (vs && vs.contents.length > 0) {
          const t = lastSolve.get(stirNow.vesselId) ?? 0;
          if (nowTick - t >= 1200) {
            lastSolve.set(stirNow.vesselId, nowTick);
            void solveContainer(stirNow.vesselId);
          }
        }
      }
      // 溶解/结晶热结算：没在加热的容器也要把焦耳数换成温度（吸热就真的会降温），
      // 每杯 1.5 s 最多一次，避免与 speciation 求解抢队列
      const nowHeat = performance.now();
      for (const [vid, q] of Object.entries(useLab.getState().pendingHeatJ)) {
        if (Math.abs(q) < 0.5) continue;
        if (useLab.getState().heatings.some((p) => p.vesselId === vid)) continue; // 加热中的杯子随 thermal tick 一起结算
        const t = lastHeat.get(vid) ?? 0;
        if (nowHeat - t < 1500) continue;
        lastHeat.set(vid, nowHeat);
        void useLab.getState().settleDissolutionHeat(vid);
      }
      const now = performance.now();
      for (const item of useLab.getState().items) {
        if (item.solids.length === 0 && !lastSolid.has(item.instance_id)) continue;
        const mass = item.solids.reduce((sum, s) => sum + s.mass_g, 0);
        const prev = lastSolid.get(item.instance_id);
        lastSolid.set(item.instance_id, mass);
        if (prev === undefined || Math.abs(prev - mass) < 1e-6) continue;
        // 溶液组成变了才重解：每瓶最多 1.2 s 一次，避免求解请求堆积
        const t = lastSolve.get(item.instance_id) ?? 0;
        if (now - t < 1200) continue;
        lastSolve.set(item.instance_id, now);
        if (item.contents.length > 0) void solveContainer(item.instance_id);
      }

      // 017：氧化还原是瞬时平衡（电对条件电势 + 电子/质子守恒），求解出口已经是最新平衡态，
      // 不需要前端计时推进——也禁止在此处写任何本地化学演化。
    }, 250);
    return () => window.clearInterval(id);
  }, []);

  /**
   * 滴管驱动：按压期间按**真实经过时间**推进（吸液充盈 或 挤出空气落滴），松手立即停。
   * 100 ms 一轮不是为了节拍——每轮只做积分，滴数由累计排量 ÷ 单滴体积决定。
   */
  useEffect(() => {
    let last = performance.now();
    const id = window.setInterval(() => {
      const st = useLab.getState();
      if (!st.dropperHold) { last = performance.now(); return; }
      if (st.clockPaused) { last = performance.now(); return; }
      const now = performance.now();
      const dt = Math.min(0.5, Math.max(0.02, (now - last) / 1000));
      last = now;
      st.dropperTick(dt);
    }, 100);
    return () => window.clearInterval(id);
  }, []);

  // 贴标/浮标：rAF 直接写 DOM 变换；文案变化时才 setState。
  const nearbyRef = useRef<HTMLButtonElement | null>(null);
  const labelRef = useRef<HTMLDivElement | null>(null);
  const selFloatRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    let raf = 0;
    let lastKey = "";
    const tick = () => {
      const stage = stageRef.current;
      const st = useLab.getState();
      if (stage) {
        if (st.nearby && nearbyRef.current) {
          const p = stage.screenOf(st.nearby.x_mm, st.nearby.y_mm, st.nearby.z_mm);
          nearbyRef.current.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) translate(-50%, -50%)`;
        }
        const sel = st.items.find((i) => i.instance_id === st.selectedId);
        if (sel && labelRef.current) {
          // 贴标挂在容器顶部之上：固定 150 mm 会压在量筒（250 mm）瓶身上（04 §八）。
          // 3D 名称徽章与 DOM 贴标不再双显（P2-5）：贴标可见时徽章让位，所以贴标
          // 不必再为徽章留那一格，直接挂到「件顶 + 引线 18 px + 16 mm」。
          const hmm = sel.kind === "heater" ? 200 : shapeOf(sel).height_mm;
          const top = hmm + stage.pxToMm(18) + 16;
          const p = stage.screenOf(sel.x_mm, top, sel.z_mm);
          labelRef.current.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) translate(-50%, -100%)`;
        }
        // 选中件浮标：贴在选中件右侧中部（靠右缘时翻到左侧），随选中件/相机随动。
        // 位置由世界坐标投影而来，不是写死的底部常驻条（V28）。
        if (sel && selFloatRef.current) {
          const wmm = sel.kind === "heater" ? 90 : shapeOf(sel).width_mm;
          const hmm = sel.kind === "heater" ? 200 : shapeOf(sel).height_mm;
          const p = stage.screenOf(sel.x_mm + wmm / 2, hmm * 0.45, sel.z_mm);
          const el = selFloatRef.current;
          const w = el.offsetWidth || 150;
          const gap = 14;
          let x = p.x + gap;
          if (x + w > window.innerWidth - 8) x = Math.max(8, p.x - gap - w);
          const y = Math.max(64, Math.min(window.innerHeight - 64, p.y));
          el.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0) translate(0, -50%)`;
        }
        const panel = st.selectedPanel;
        const isBalance = Boolean(sel && (sel.apparatus_id === "electronic_balance"
          || st.apparatus.find((a) => a.apparatus_id === sel.apparatus_id)?.physics?.draft_shield));
        const bal = sel && isBalance ? balanceReadingOf(sel, st.items, st.solids) : null;
        // 016：晶体与投料粉末分开读——「晶体 12.4 g · 收率 78%」是提纯链的落点，
        // 投料粉末仍读「未溶」，两者混成一个数会让玩家以为粉末也能当中产物。
        //
        // 返修：收率改读**投料账**（D-016-14）。旧的 crystalYieldOf 是
        // 「晶体 /（晶体 + 母液溶质）」，分子分母同源于一次相平衡计算——实现错了它也恒成立，
        // 那是自证循环。现在 `chargeYieldOf` 的分母来自玩家称了多少料、倒掉了多少，
        // 与分子（晶体质量账）不是同一个来源，两个数能互相抓错。
        const cy = sel ? chargeYieldOf(sel, st.solids) : null;
        const frac = sel ? crystallizedFractionOf(sel, st.solids) : null;
        // 016：滤饼纯度（D-016-15）——晶体 /（晶体 + 夹带母液干后残留 + 不溶物 + 沉淀）。
        // 湿饼与干后是两个数：烘干只去掉水，夹带的盐还在。
        const cp = sel && sel.apparatus_id === "funnel_60mm" ? cakePurityOf(sel.filter, st.solids) : null;
        const reagentG = sel
          ? sel.solids.filter((x) => x.origin !== "crystal").reduce((n, x) => n + x.mass_g, 0) : 0;
        const key = sel
          ? `${sel.instance_id}|${sel.label}|${usageHintOf(sel) ?? ""}|${(sel.volume_mL ?? 0).toFixed(1)}|${Number.isFinite(panel?.ph) ? panel!.ph!.toFixed(2) : "-"}|${(sel.temperature_K ?? 0).toFixed(1)}|${bal ? bal.reading_g : ""}|${cy?.crystal_g.toFixed(2) ?? ""}|${cy?.yield_frac.toFixed(3) ?? ""}|${cy?.charge_g.toFixed(2) ?? ""}|${reagentG.toFixed(2)}|${sel.filter?.cake_g ?? ""}|${sel.filter?.crystal_g ?? ""}|${sel.dry_state?.removable_water_g.toFixed(4) ?? ""}|${sel.dry_state?.constant_weight ?? ""}|${sel.dry_state?.in_desiccator ?? ""}|${sel.decomposition?.extent_mol.toFixed(6) ?? ""}|${sel.furnace_temperature_K?.toFixed(0) ?? ""}|${sel.furnace_of?.furnace_id ?? ""}`
          : "";
        if (key !== lastKey) {
          lastKey = key;
          setLabel(sel ? {
            id: sel.instance_id,
            title: sel.label,
            hint: usageHintOf(sel),
            meta: isBalance && bal
              ? (bal.reading_g === null
                ? `超量程 EEEE（量程 ${bal.capacity_g} g）`
                : `${bal.reading_g.toFixed(bal.resolution_g < 0.001 ? 4 : 2)} g${sel.tare_g ? " · 已去皮" : ""}`)
              : sel.apparatus_id === "muffle_furnace"
                ? `炉膛 ${Math.round((sel.furnace_temperature_K ?? 298.15) - 273.15)} °C${sel.lit ? " · 通电" : ""}`
              : sel.apparatus_id === "funnel_60mm" && (sel.filter?.cake_g ?? 0) > 1e-3
                // 漏斗是通道不是容器（D-011-24）：它该读的是**滤饼**，不是「剩多少毫升」。
                // 晶体截留量单独给（016），玩家才看得出「滤出来的是晶体」而不是一坨渣。
                ? `滤饼 ${(sel.filter!.cake_g).toFixed(2)} g`
                  // 「其中晶体」不可能多于滤饼本身：多轮倒滤时 crystal_g 逐拍累计，
                  // 与 cake_g 的累计口径在极端情形下会短暂超前，显示按 min 兜底，
                  // 绝不印出「饼 10 g、晶体 18 g」这种自相矛盾的读数。
                  + (Math.min(sel.filter?.crystal_g ?? 0, sel.filter!.cake_g) > 1e-3
                    ? `（其中晶体 ${Math.min(sel.filter!.crystal_g ?? 0, sel.filter!.cake_g).toFixed(2)} g）` : "")
                  + (cp ? ` · 纯度 ${(cp.purity * 100).toFixed(0)}%（干后 ${(cp.dry_purity * 100).toFixed(0)}%）` : "")
                  + ` · 滤液 ${(sel.filter?.filtrate_mL ?? 0).toFixed(0)} mL`
                : `${(sel.volume_mL ?? 0) > 0 ? `${sel.volume_mL.toFixed(1)} mL` : "空"}`
                + (panel && Number.isFinite(panel.ph) ? ` · pH ${panel.ph.toFixed(2)}` : "")
                + ` · ${((sel.temperature_K ?? 273.15) - 273.15).toFixed(1)} °C`
                + (cy && cy.crystal_g > 1e-6
                  ? ` · 晶体 ${cy.crystal_g.toFixed(2)} g`
                    // 收率只在有投料账时显示：没账就显示「已析出 n%」，
                    // 绝不把「晶体 /（晶体+母液）」冒充成收率（那是个恒等式）
                    + (cy.accounted
                      ? ` · 收率 ${(cy.yield_frac * 100).toFixed(0)}%（投料 ${cy.charge_g.toFixed(2)} g）`
                      : (frac ? ` · 已析出 ${(frac.fraction_frac * 100).toFixed(0)}%` : ""))
                  : "")
                + (reagentG > 1e-6 ? ` · 未溶 ${reagentG.toFixed(2)} g` : "")
                + (sel.dry_state
                  ? ` · 可失水 ${sel.dry_state.removable_water_g.toFixed(3)} g`
                    + (sel.dry_state.in_desiccator ? " · 干燥器内" : "")
                    + (sel.dry_state.constant_weight ? " · 已达恒重"
                      : sel.dry_state.weighings_g.length > 0 ? ` · 称量 ${sel.dry_state.weighings_g.length} 次` : "")
                  : "")
                + (sel.decomposition
                  ? ` · 已分解 ${(sel.decomposition.extent_mol * 1000).toFixed(1)} mmol · CO₂ ${(sel.decomposition.gas_co2_mol * 1000).toFixed(1)} mmol`
                  : "")
                + (sel.furnace_of ? " · 炉膛内" : ""),
          } : null);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  /**
   * 贴标 ↔ 3D 名称徽章互斥（P2-5）：同一行「烧杯 250 mL」不许在一帧里印两遍。
   * 贴标可见（选中且不在拖拽/倾倒）→ 徽章隐藏；贴标因模式隐藏 → 徽章补位。
   */
  const labelVisible = Boolean(label && selectedId === label.id && mode !== "dragging" && mode !== "pouring");
  useEffect(() => {
    stageRef.current?.setLabelVisible(labelVisible);
  }, [labelVisible]);

  // 017 返修（P1-3）：放入器材后自动拉近到该件，玩家首眼就能看清实验对象。
  useEffect(() => {
    if (!autoFocus) return;
    stageRef.current?.focusItem(autoFocus.x_mm, autoFocus.y_mm, autoFocus.zoom);
  }, [autoFocus]);

  const onNearby = useCallback(() => {
    const st = useLab.getState();
    if (!st.nearby) return;
    if (st.nearby.kind === "heat") void st.toggleHeat(st.nearby.sourceId, st.nearby.targetId);
    else if (st.nearby.kind === "add_solid") void st.depositHeldSolid(st.nearby.targetId);
    else if (st.nearby.kind === "connect") {
      // source = 插进去的那件，target = 被插的宿主
      st.connectJoints(st.nearby.targetId, st.nearby.sourceId, st.nearby.joint ?? "stopper_in_neck");
    } else if (st.nearby.kind === "submerge") {
      st.submergeJar(st.nearby.sourceId, st.nearby.targetId);
    } else if (st.nearby.kind === "lift") {
      st.liftJar(st.nearby.sourceId);
    } else if (st.nearby.kind === "ignite") {
      st.igniteSplint(st.nearby.sourceId, st.nearby.targetId);
    } else if (st.nearby.kind === "ember") {
      st.testEmber(st.nearby.sourceId, st.nearby.targetId);
    } else if (st.nearby.kind === "weigh") {
      st.weighSample(st.nearby.targetId, st.nearby.sourceId);
    } else if (st.nearby.kind === "shield") {
      st.toggleDraftShield(st.nearby.sourceId);
    } else if (st.nearby.kind === "desiccator") {
      st.placeInDesiccator(st.nearby.sourceId, st.nearby.targetId);
    } else if (st.nearby.kind === "furnace") {
      st.loadFurnace(st.nearby.sourceId, st.nearby.targetId);
    } else if (st.nearby.kind === "crucible_lid") {
      st.cycleCrucibleLid(st.nearby.sourceId);
    } else if (st.nearby.kind === "desiccator_lid") {
      st.toggleDesiccatorLid(st.nearby.sourceId);
    } else if (st.nearby.kind === "furnace_door") {
      st.toggleFurnaceDoor(st.nearby.sourceId);
    } else if (st.nearby.kind === "bottle_cap") {
      st.toggleBottleCap(st.nearby.sourceId);
    } else if (st.nearby.kind === "tongs") {
      st.toggleTongsGrip(st.nearby.sourceId, st.nearby.targetId);
    } else st.beginPour(st.nearby.sourceId, st.nearby.targetId);
  }, []);

  /** 接合动词：按接口类型说人话，不写「连接」这种抽象词。 */
  const connectVerb = (kind?: string): string => {
    switch (kind) {
      case "stopper_in_neck": return "塞入";
      case "tube_in_stopper": return "穿入";
      case "tubing_over_tube": return "套上";
      case "plate_on_jar": return "盖上";
      case "paper_in_funnel": return "垫上";
      default: return "接上";
    }
  };

  /**
   * 浮标文案：动作名说人话，title 说清**这一下会发生什么**。
   * 集气链（入水→提出→验满）的每一步都必须能被看懂——玩家看不懂就不会去做，
   * 而这条链正是 011 想让人自己撞出来的东西。
   */
  const nearbySpec = (n: NearbyAction): { icon: ReactNode; label: string; title: string; cls: string } => {
    switch (n.kind) {
      case "heat": {
        const src = useLab.getState().items.find((i) => i.instance_id === n.sourceId);
        const selfHeat = n.sourceId === n.targetId;
        return {
          icon: ICON_HEAT,
          label: selfHeat ? (src?.lit ? "断电" : "通电") : (src?.lit ? "熄火" : "点火"),
          title: selfHeat
            ? "接通电源：浴温/炉温由加热功率、散热与浸湿面积按能量守恒逐拍演化，不是恒温器"
            : "点火：持续加热，温度实时演化",
          cls: "nearby-action--heat",
        };
      }
      case "weigh":
        return {
          icon: ICON_ADD, label: "称量", cls: "",
          title: "0.5 mg 分度读数：连续两次差 <0.3 mg 即恒重；热坩埚直接称会受上升气流托举而偏低",
        };
      case "shield": {
        const bal = useLab.getState().items.find((i) => i.instance_id === n.sourceId);
        return {
          icon: ICON_CONNECT, label: bal?.draft_shield_open ? "关防风罩" : "开防风罩", cls: "",
          title: "防风罩：关上抑制热气流对称量盘面的托举，读数才稳",
        };
      }
      case "desiccator":
        return {
          icon: ICON_SINK, label: "入干燥器", cls: "",
          title: "在硅胶干燥器内冷却并继续失水；热坩埚直接入内会因热震损坏器壁",
        };
      case "furnace":
        return {
          icon: ICON_HEAT, label: "装炉", cls: "nearby-action--heat",
          title: "放入马弗炉炉膛灼烧：炉温由功率与散热演化，冷坩埚遇红热炉膛会热震开裂",
        };
      case "crucible_lid": {
        const c = useLab.getState().items.find((i) => i.instance_id === n.sourceId);
        const label = c?.crucible_lid_state === "open" ? "盖上留缝"
          : c?.crucible_lid_state === "ajar" ? "盖严坩埚" : "揭开坩埚盖";
        return {
          icon: ICON_CONNECT, label, cls: "",
          title: "瓷盖三档：灼烧留缝排气，冷却与称量盖严抑制生石灰吸 H₂O/CO₂；缝隙宽度连续决定气体交换",
        };
      }
      case "desiccator_lid": {
        const d = useLab.getState().items.find((i) => i.instance_id === n.sourceId);
        return {
          icon: ICON_CONNECT, label: d?.desiccator_lid_open ? "滑合干燥器盖" : "滑开干燥器盖", cls: "",
          title: "滑开时水汽分压向环境 RH 混合、硅胶被环境加湿；滑合后恢复低水汽分压",
        };
      }
      case "furnace_door": {
        const f = useLab.getState().items.find((i) => i.instance_id === n.sourceId);
        return {
          icon: ICON_CONNECT, label: f?.furnace_door_open ? "关炉门保温" : "开炉门", cls: "",
          title: "炉门敞开时炉口按空腔发射率辐射与对流散热，忘关门炉温上不去",
        };
      }
      case "bottle_cap": {
        const b = useLab.getState().items.find((i) => i.instance_id === n.sourceId);
        return {
          icon: ICON_CONNECT, label: b?.cap_open ? "盖回瓶塞" : "拔开瓶塞", cls: "",
          title: "敞口后按蒸气压自然蒸发或吸湿；盖回即停止",
        };
      }
      case "tongs": {
        const tongs = useLab.getState().items.find((i) => i.instance_id === n.sourceId);
        return {
          icon: ICON_CONNECT, label: tongs?.tongs_of ? "松开坩埚" : "夹取坩埚", cls: "",
          title: "坩埚钳夹住热坩埚移入干燥器或天平；夹具可选，徒手接触红热坩埚不受阻拦",
        };
      }
      case "add_solid":
        return { icon: ICON_ADD, label: "加入", title: "把这勺固体加进容器（未溶部分会沉底）", cls: "" };
      case "connect":
        return {
          icon: ICON_CONNECT, label: connectVerb(n.joint), cls: "",
          title: "接上：塞得正不正、深不深由这一次的手感决定（每接一次都是新的抽样）",
        };
      case "submerge":
        return {
          icon: ICON_SINK, label: "按入水", cls: "",
          title: "倒扣着按进水里：瓶里灌满水，之后进来的每口气都把水顶出去（排水集气）",
        };
      case "lift":
        return {
          icon: ICON_LIFT, label: "提出", cls: "",
          title: "提出水面：先在水下盖好毛玻璃片，气才留得住；没盖就提，气跑了、水流回去",
        };
      case "ignite":
        return { icon: ICON_HEAT, label: "点燃", title: "把木条凑到火焰上点燃（火只能从有火的地方来）", cls: "nearby-action--heat" };
      case "ember":
        return {
          icon: ICON_EMBER, label: "验满", cls: "nearby-action--heat",
          title: "把燃着的木条伸到瓶口：熄灭=满了（CO₂）；爆鸣=氢气；烧得更旺=氧气；没变化=没集到",
        };
      default:
        return { icon: ICON_POUR, label: "倾倒", title: "倾倒：进入倾角控制", cls: "" };
    }
  };

  return (
    <div className="scene-root" ref={rootRef} aria-label="正立面实验台主视图"
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }}
      onDrop={(e) => {
        // 从器材柜拖到台面（与「点一下取出」并存）：落点就是指针下的台面点，
        // 不是固定中央——玩家拖到哪儿就放在哪儿（011 复审 P1-15）。
        const item = e.dataTransfer.getData("application/x-st-item");
        let kind: "reagent" | "apparatus" | "solid" | null = null;
        let id = "";
        if (item) {
          try {
            const parsed = JSON.parse(item) as { kind?: string; id?: string };
            if (parsed.id && (parsed.kind === "reagent" || parsed.kind === "apparatus" || parsed.kind === "solid")) {
              kind = parsed.kind;
              id = parsed.id;
            }
          } catch { /* 旧格式继续走下面的分支 */ }
        }
        if (!kind) {
          id = e.dataTransfer.getData("application/x-st-apparatus");
          if (id) kind = "apparatus";
          else { id = e.dataTransfer.getData("application/x-st-solid"); if (id) kind = "solid"; }
        }
        if (!kind || !id) return;
        e.preventDefault();
        const p = stageRef.current?.benchPointFromClient(e.clientX, e.clientY);
        const st = useLab.getState();
        const made = st.placeFromShelf(kind, id, p?.x_mm, p?.z_mm);
        if (!made) return;
        st.endDrag();
      }}>
      <header className="hud-top">
        <div className="hud-brand">
          <span className="hud-brand__mark" aria-hidden="true">ST</span>
          <span className="hud-brand__name">Crucible · ST实验室</span>
        </div>
        <div className="hud-meta">
          <span className={`hud-dot hud-dot--${wsStatus}`} title={wsLabel(wsStatus)} aria-label={wsLabel(wsStatus)} />
          <button type="button" className="hud-icon" title="台面快照：汇编当前状态并导出 JSON"
            aria-label="台面快照"
            onClick={() => {
              setSnapshotOpen(true);
              void useLab.getState().takeSnapshot();
            }}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M4 8h3l1.5-2h7L17 8h3v11H4V8z" />
              <circle cx="12" cy="13" r="3.2" />
            </svg>
          </button>
          <button type="button" className="hud-icon" title="清空台面：移走全部器材、碎片与接合"
            aria-label="清空台面"
            onClick={() => {
              if (useLab.getState().items.length === 0) return;
              if (!window.confirm("清空台面？台面上的器材、碎片与接合都会消失。")) return;
              useLab.getState().clearBench();
            }}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v6M14 11v6" />
            </svg>
          </button>
          <button type="button" className="hud-icon" onClick={() => setAboutOpen(true)}
            aria-label="关于" title="关于与许可">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8">
              <circle cx="12" cy="12" r="8.2" />
              <path d="M9.7 9.2a2.4 2.4 0 114 1.8c-.8.6-1.7 1-1.7 2.2" />
              <path d="M12 16.6v.2" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </header>

      {/* 场景内贴标（04 §八：显示名称 / 体积 / pH / 温度）。
          与 stage.ts 的 3D `badgeMesh` 互斥（P2-5）：本贴标可见时徽章隐藏，
          贴标因 dragging / pouring 隐藏时徽章补位——同一标签只显示一处。 */}
      {label && labelVisible && (
        <div className="scene-label" ref={labelRef}>
          <span className="scene-label__line" aria-hidden="true" />
          <strong>{label.title}</strong>
          <span className="scene-label__meta">{label.meta}</span>
          {label.hint && <span className="scene-label__hint">{label.hint}</span>}
        </div>
      )}

      {nearby && mode === "idle" && (() => {
        const spec = nearbySpec(nearby);
        return (
          <button type="button" ref={nearbyRef}
            className={`nearby-action ${spec.cls}`}
            onClick={onNearby}
            title={spec.title}>
            {spec.icon}
            <span>{spec.label}</span>
          </button>
        );
      })()}

      {/* 选中件就近浮标（04 §八：操作按钮只在手指/选中件附近出现）：
          取代旧版底部常驻「已选中 · … / 移除（Delete）」条；接口抹肥皂水 / 装配拔下 /
          天平去皮这些上下文动作也收进来，空闲时底部零占位。 */}
      {mode === "idle" && selectedId && (() => {
        const sel = useLab.getState().items.find((i) => i.instance_id === selectedId);
        if (!sel) return null;
        const seen = selJointId && soap?.jointId === selJointId ? soap : null;
        return (
          <div className="select-float" ref={selFloatRef} role="group" aria-label={`${sel.label} 的操作`}>
            {selJointId && (
              <button type="button"
                title="抹点肥皂水：接口在冒泡=在漏；肥皂膜鼓起没破=不漏"
                onClick={() => {
                  const r = useLab.getState().soapJoint(selJointId);
                  setSoap({ jointId: selJointId, bubbles: r.bubbles });
                  window.setTimeout(() => setSoap(null), 3200);
                }}>
                {seen ? (seen.bubbles ? "接口在冒泡" : "肥皂膜没破") : "抹肥皂水"}
              </button>
            )}
            {selGuestJointId && (
              <button type="button"
                title="位置松动就拔出来重塞（每次接合都是新的抽样）"
                onClick={() => useLab.getState().disconnectJoint(selGuestJointId)}>拔下</button>
            )}
            {selIsBalance && (
              <button type="button" title="天平去皮：把托盘上容器的质量归零"
                onClick={() => useLab.getState().tareBalance(selectedId)}>去皮</button>
            )}
            <button type="button" className="select-float__remove"
              title="移开：把这件从台面拿走（也可按 Delete）"
              onClick={() => useLab.getState().closeItem(selectedId)}>
              移开<kbd>Del</kbd>
            </button>
          </div>
        );
      })()}

      <div className="hud-bottom">
        {notice && <div className="hud-hint hud-hint--warn">{notice.text}</div>}
        {mode === "pouring" && (
          <div className="hud-hint">
            <span>倾倒中 · 移动指针改变倾角，液面保持世界水平</span>
            <button type="button" onClick={() => { void useLab.getState().endPour(); }}>结束倾倒</button>
          </div>
        )}
        {mode === "heating" && (
          <div className="hud-hint hud-hint--heat">
            <span>
              {useLab.getState().heatings.length > 1
                ? `${useLab.getState().heatings.length} 套装置在加热 · 每盏灯各自演化`
                : "加热中 · 温度实时演化，达沸点后沸腾蒸发"}
            </span>
            <button type="button" onClick={() => {
              const all = [...useLab.getState().heatings];
              for (const h of all) void useLab.getState().toggleHeat(h.heaterId, h.vesselId);
            }}>{useLab.getState().heatings.length > 1 ? "全部熄火" : "熄火"}</button>
          </div>
        )}
        {scoopHold && (
          <div className="hud-hint">
            <span>药匙取粉中 · 按住越久勺里越满（松开取走）</span>
            <progress max={1} value={scoopHold.ratio} />
          </div>
        )}
        {dropperHold && (
          <div className="hud-hint">
            {dropperHold.mode === "suck" ? (
              <span>吸液中 · 管里液柱在涨，松手即停（有液后按住就是滴）</span>
            ) : (
              <span>
                滴出 {dropperHold.drops} 滴 · 单滴 {dropperHold.dropVolumeMl.toFixed(4)} mL
                （Tate：尖端孔径 × 表面张力 ÷ 密度 × g）
              </span>
            )}
          </div>
        )}
        {heldSolid && !scoopHold && (
          <div className="hud-hint">
            <span>勺里 {heldSolid.mass_g.toFixed(3)} g · 靠近容器点「加入」</span>
          </div>
        )}
        {error && <div className="hud-error">{humanError(error)}</div>}
      </div>

      <aside className={`drawer ${drawerOpen ? "drawer--open" : ""}`} aria-label="物种与读数">
        <button type="button" className="drawer__tab" onClick={() => setDrawerOpen((v) => !v)}
          aria-expanded={drawerOpen} title={drawerOpen ? "收起" : "展开物种面板"}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="M9 4h6M12 4v10M8 14h8l-1 6H9l-1-6z" />
          </svg>
          <span>读数</span>
        </button>
        <div className="drawer__panel">
          {selectedId ? (
            <>
              <TemperatureAxis containerId={selectedId} />
              <SpeciesPanel
                data={selectedPanel}
                systemLabel={label ? `${label.title} · 实时求解` : "点选容器查看"}
                loading={loading}
                error={error}
                timestamp={selectedPanel?.timestampMs ?? null}
              />
            </>
          ) : (
            /* 未选容器时的空态：抽屉面板高度随内容收缩，给一句明确的下一步，
               不留一张撑满整屏的空白面板（续跑规格 P2-3 / 04 §八）。 */
            <section className="panel panel--empty" aria-label="读数面板空态">
              <h2>读数</h2>
              <p>点选台面上的容器，这里显示温度演化与物种分布。</p>
              <ul className="drawer__tips">
                <li>温度曲线 · 本生灯加热时每个实时求解点都会落到曲线上</li>
                <li>物种分布 · pH、离子强度、各物种浓度与活度</li>
                <li>现象溯源 · 每条可见现象都回到触发它的物理量</li>
              </ul>
            </section>
          )}
        </div>
      </aside>

      <Cabinet open={cabOpen} onOpenChange={setCabOpen} />

      {aboutOpen && (
        <div className="about" role="dialog" aria-modal="true" aria-label="关于">
          <div className="about__card">
            <button type="button" className="about__close" onClick={() => setAboutOpen(false)} aria-label="关闭">×</button>
            <h2>ST Crucible · ST实验室</h2>
            <p className="about__lead">自由的、真实的、涌现的、对标真实实验室的化学实验室。</p>
            <dl>
              <dt>规则集</dt><dd className="mono">{rulesetVersion || "未连接"}</dd>
              <dt>许可</dt><dd>主工程 LGPL-3.0-only；素材许可见下</dd>
              <dt>技术栈</dt><dd>React · Three.js · rapier2d · TypeScript</dd>
            </dl>
            <details>
              <summary>资产与许可</summary>
              <ul>
                <li>程序化线稿：本项目生成（CC0-1.0）</li>
                <li>器皿缩略图：@itkdm/open-lab-components（MIT）</li>
                <li>刚体：@dimforge/rapier2d（Apache-2.0）</li>
                <li>逐项署名：assets/attribution/ASSETS.csv</li>
              </ul>
            </details>
            <p className="about__warn">现实操作勿模仿。本作只演示可计算的化学，不提供实验指导。</p>
          </div>
        </div>
      )}

      {snapshotOpen && (
        <SnapshotPanel
          snapshot={snapshot}
          busy={snapshotBusy}
          onClose={() => setSnapshotOpen(false)}
        />
      )}

      {zoom !== 1 && <div className="hud-zoom">{zoom.toFixed(2)}×</div>}
    </div>
  );
}
