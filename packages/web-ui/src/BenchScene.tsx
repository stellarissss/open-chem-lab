/**
 * BenchScene.tsx — 实验台主视图：Three.js 舞台 + React DOM HUD（spec-013）
 *
 * HUD 只承载信息与操作入口；一切场景内容在 WebGL 中渲染。
 * 场景内贴标仅选中容器显示，不遮挡器材主体（04 §八）；位置在 rAF 中直接改 DOM，避免逐帧重渲染。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import SpeciesPanel from "./SpeciesPanel";
import TemperatureAxis from "./TemperatureAxis";
import { shapeOf, useLab } from "./lab";
import { LabStage, type StageStats } from "./scene/stage";
import type { ShelfReagent } from "./scene/bench";

const ICON_POUR = (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 5h6l1.5 9H3.5L4 5z" />
    <path d="M4 5l-1-2h8l-1 2" />
    <path d="M13.5 12c3 2.2 4.2 4.4 4.2 6.6" strokeDasharray="2 2.4" />
    <path d="M17.7 18.6v2.8" />
  </svg>
);
const ICON_HEAT = (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3c2.6 3.4 4 5.8 4 8a4 4 0 11-8 0c0-2.2 1.4-4.6 4-8z" />
    <path d="M10 21h4" />
  </svg>
);

interface LabelInfo {
  id: string;
  title: string;
  meta: string;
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
  const selectedPanel = useLab((s) => s.selectedPanel);
  const loading = useLab((s) => s.loading);
  const wsStatus = useLab((s) => s.wsStatus);
  const rulesetVersion = useLab((s) => s.rulesetVersion);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<LabStage | null>(null);
  const [booted, setBooted] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [label, setLabel] = useState<LabelInfo | null>(null);

  useEffect(() => { void loadCatalog(); return connectWs(); }, [loadCatalog, connectWs]);

  useEffect(() => {
    if (catalogLoaded || error) setBooted(true);
  }, [catalogLoaded, error]);

  // 舞台创建：货架试剂来自 ruleset（前端零硬编码）；失败时仍渲染空场景。
  useEffect(() => {
    if (!booted || !rootRef.current || stageRef.current) return;
    const shelf: ShelfReagent[] = reagents.map((r) => ({
      compound_id: r.compound_id,
      label: r.label,
      formula: r.formula,
      hazard: r.hazard,
      solutionColor: r.solution_color,
    }));
    const stage = new LabStage(rootRef.current, {
      onDragStart: (id) => useLab.getState().startDrag(id),
      onDragTo: (x, z) => useLab.getState().dragTo(x, z),
      onDragEnd: () => useLab.getState().endDrag(),
      onShelfPlace: (kind, id, x, z) => { useLab.getState().placeFromShelf(kind, id, x, z); },
      onPourTilt: (deg) => useLab.getState().setPourTilt(deg),
      onEndPour: () => { void useLab.getState().endPour(); },
      onSelect: (id) => useLab.getState().select(id),
      onHover: (id) => useLab.getState().setHover(id),
      // 统计只写调试出口，不进 React 状态：否则每 500 ms 触发一次整树重渲染，破坏渲染与 React 解耦
      onStats: (s) => { (window as unknown as { __stStats?: StageStats }).__stStats = s; },
      onZoom: (z) => setZoom(z),
    }, shelf);
    stageRef.current = stage;
    if (import.meta.env.DEV) {
      (window as unknown as { __stStage?: unknown }).__stStage = {
        measure: (id: string) => stage.measure(id),
        screenOf: (x: number, y: number, z: number) => stage.screenOf(x, y, z),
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
    return () => { stage.dispose(); stageRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booted]);

  // 临近交互检测：100 ms 轮询一次（不随拖拽逐帧重渲染）。
  useEffect(() => {
    const id = window.setInterval(() => useLab.getState().refreshNearby(), 120);
    return () => window.clearInterval(id);
  }, []);

  // 加热驱动：点火后按真实经过时间推进热演化（每次请求返回后再次排期，避免堆积）。
  useEffect(() => {
    let inflight = false;
    let last = performance.now();
    const id = window.setInterval(async () => {
      const st = useLab.getState();
      if (st.mode !== "heating" || !st.heating) { last = performance.now(); return; }
      if (inflight) return;
      const now = performance.now();
      const dt = Math.max(0.2, Math.min(3, (now - last) / 1000));
      last = now;
      inflight = true;
      try { await st.tickHeat(dt); } finally { inflight = false; }
    }, 900);
    return () => window.clearInterval(id);
  }, []);

  // 贴标/浮标：rAF 直接写 DOM 变换；文案变化时才 setState。
  const nearbyRef = useRef<HTMLButtonElement | null>(null);
  const labelRef = useRef<HTMLDivElement | null>(null);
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
          // 贴标挂在容器顶部之上：固定 150 mm 会压在量筒（250 mm）瓶身上（04 §八）
          const top = sel.kind === "heater" ? 200 : shapeOf(sel).height_mm + 32;
          const p = stage.screenOf(sel.x_mm, top, sel.z_mm);
          labelRef.current.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) translate(-50%, -100%)`;
        }
        const panel = st.selectedPanel;
        const key = sel
          ? `${sel.instance_id}|${sel.label}|${(sel.volume_mL ?? 0).toFixed(1)}|${Number.isFinite(panel?.ph) ? panel!.ph!.toFixed(2) : "-"}|${(sel.temperature_K ?? 0).toFixed(1)}`
          : "";
        if (key !== lastKey) {
          lastKey = key;
          setLabel(sel ? {
            id: sel.instance_id,
            title: sel.label,
            meta: `${(sel.volume_mL ?? 0) > 0 ? `${sel.volume_mL.toFixed(1)} mL` : "空"}`
              + (panel && Number.isFinite(panel.ph) ? ` · pH ${panel.ph.toFixed(2)}` : "")
              + ` · ${((sel.temperature_K ?? 273.15) - 273.15).toFixed(1)} °C`,
          } : null);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const onNearby = useCallback(() => {
    const st = useLab.getState();
    if (!st.nearby) return;
    if (st.nearby.kind === "heat") void st.toggleHeat(st.nearby.sourceId, st.nearby.targetId);
    else st.beginPour(st.nearby.sourceId, st.nearby.targetId);
  }, []);

  return (
    <div className="scene-root" ref={rootRef} aria-label="正立面实验台主视图">
      <header className="hud-top">
        <div className="hud-brand">
          <span className="hud-brand__mark" aria-hidden="true">ST</span>
          <span className="hud-brand__name">Crucible · ST实验室</span>
        </div>
        <div className="hud-meta">
          <span className="hud-chip" title="当前规则集版本">ruleset {rulesetVersion}</span>
          <span className={`hud-dot hud-dot--${wsStatus}`} title={`实时连接：${wsStatus}`} />
          <button type="button" className="hud-icon" onClick={() => setDrawerOpen((v) => !v)}
            aria-label={drawerOpen ? "收起面板" : "展开面板"} title={drawerOpen ? "收起面板" : "展开面板"}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
        </div>
      </header>

      {label && selectedId === label.id && mode !== "dragging" && mode !== "pouring" && (
        <div className="scene-label" ref={labelRef}>
          <span className="scene-label__line" aria-hidden="true" />
          <strong>{label.title}</strong>
          <span className="scene-label__meta">{label.meta}</span>
        </div>
      )}

      {nearby && mode === "idle" && (
        <button type="button" ref={nearbyRef}
          className={`nearby-action ${nearby.kind === "heat" ? "nearby-action--heat" : ""}`}
          onClick={onNearby}
          title={nearby.kind === "heat" ? "点火：持续加热，温度实时演化" : "倾倒：进入倾角控制"}>
          {nearby.kind === "heat" ? ICON_HEAT : ICON_POUR}
          <span>{nearby.kind === "heat" ? "点火" : "倾倒"}</span>
        </button>
      )}

      <div className="hud-bottom">
        {mode === "pouring" && (
          <div className="hud-hint">
            <span>倾倒中 · 移动指针改变倾角，液面保持世界水平</span>
            <button type="button" onClick={() => { void useLab.getState().endPour(); }}>结束倾倒</button>
          </div>
        )}
        {mode === "heating" && (
          <div className="hud-hint hud-hint--heat">
            <span>加热中 · 温度实时演化，达沸点后沸腾蒸发</span>
            <button type="button" onClick={() => {
              const h = useLab.getState().heating;
              if (h) void useLab.getState().toggleHeat(h.heaterId, h.vesselId);
            }}>熄火</button>
          </div>
        )}
        {mode === "idle" && (
          <div className="hud-tip">
            从架上拖出器材与试剂 · 拖到台面空位 · 容器靠近后点「倾倒」· 滚轮缩放 / 拖动空白平移
          </div>
        )}
        {error && <div className="hud-error">{error}</div>}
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
          <TemperatureAxis containerId={selectedId} />
          <SpeciesPanel
            data={selectedPanel}
            systemLabel={label ? `${label.title} · 实时求解` : "点选容器查看"}
            loading={loading}
            error={error}
            timestamp={selectedPanel?.timestampMs ?? null}
          />
        </div>
      </aside>

      {zoom !== 1 && <div className="hud-zoom">{zoom.toFixed(2)}×</div>}
    </div>
  );
}
