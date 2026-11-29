import { useEffect, useRef } from "react";
import {
  BENCH_RIGHT, SCENE_H, SCENE_W,
  detectHeatingNearby, detectNearby, geometryOf, itemFill, liquidRotation,
  pourTick, useLab, type ApparatusOption, type BenchItem, type ReagentOption,
} from "./lab";
// 写实 SVG 经 ?url 导入（Vite dev 与 Docker build 都拷入产物，避免 008 的 /assets 运行时 404 坑）。
import benchSceneSvg from "../../../assets/scene/lab_bench.svg?url";
import beakerSvg from "../../../assets/apparatus/beaker_250ml.svg?url";
import cylinderSvg from "../../../assets/apparatus/graduated-cylinder.svg?url";
import dropperSvg from "../../../assets/apparatus/dropper.svg?url";
import bunsenSvg from "../../../assets/apparatus/bunsen_burner.svg?url";
// 内联 SVG（?raw）：移除 tikz-chemlab 资产内嵌的写死示意液体层，改由求解状态驱动。
import beakerRaw from "../../../assets/apparatus/beaker_250ml.svg?raw";
import cylinderRaw from "../../../assets/apparatus/graduated-cylinder.svg?raw";
import dropperRaw from "../../../assets/apparatus/dropper.svg?raw";
import flaskRaw from "../../../assets/apparatus/round-flask.svg?raw";
import bunsenRaw from "../../../assets/apparatus/bunsen_burner.svg?raw";
import { visualOf } from "./lab";
import { cssRgba } from "./phenomenaVisual";

/** 正立面 2D 实验台主视图（spec-012）：柜体+台面+两层试剂架，器材立于台面基线、重力竖直向下。 */
export default function BenchView() {
  const {
    items, reagents, apparatus, mode, nearby, pourSourceId, pourTargetId, heating,
    placeFromRack, startDrag, moveDrag, endDrag, select, beginPour,
    updatePourTilt, endPour, toggleHeat, tickHeat, reportFocus,
    closeItem, clearBench, loadCatalog, connectWs,
  } = useLab();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastTsRef = useRef<number>(0);
  const heatRafRef = useRef<number | null>(null);
  const heatLastTsRef = useRef<number>(0);
  const heatInFlightRef = useRef<boolean>(false);

  useEffect(() => { void loadCatalog(); }, [loadCatalog]);
  useEffect(() => connectWs(), [connectWs]);

  // 场景缩放：把 1200×660 的 viewBox 坐标映射到实际显示宽度。
  const scaleRef = useRef(1);
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => { scaleRef.current = el.clientWidth / SCENE_W; };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const onStageMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    const s = scaleRef.current || 1;
    const px = (e.clientX - rect.left) / s;
    const py = (e.clientY - rect.top) / s;
    const st = useLab.getState();
    if (st.mode === "dragging") st.moveDrag(px, py);
    else if (st.mode === "pouring") st.updatePourTilt(px, py);
  };

  const pointerScene = (e: React.PointerEvent): { x: number; y: number } => {
    const rect = stageRef.current?.getBoundingClientRect();
    const s = scaleRef.current || 1;
    return rect ? { x: (e.clientX - rect.left) / s, y: (e.clientY - rect.top) / s } : { x: 0, y: 0 };
  };

  // 倾倒帧循环：按倾角流速积分（重力竖直向下，液面世界水平）。
  useEffect(() => {
    if (mode !== "pouring" || !pourSourceId || !pourTargetId) {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      return;
    }
    lastTsRef.current = performance.now();
    const frame = (ts: number) => {
      const dt = (ts - lastTsRef.current) / 1000;
      lastTsRef.current = ts;
      const s = useLab.getState();
      if (s.mode !== "pouring" || !s.pourSourceId || !s.pourTargetId) return;
      const src = s.items.find((i) => i.instance_id === s.pourSourceId);
      const dst = s.items.find((i) => i.instance_id === s.pourTargetId);
      if (!src || !dst || src.contents.length === 0) { rafRef.current = requestAnimationFrame(frame); return; }
      const flow = pourTick(
        { volume_mL: src.volume_mL, tilt_deg: src.rotation },
        geometryOf(src), dt,
      );
      if (flow.transferred_mL > 0) {
        const ratio = flow.transferred_mL / src.volume_mL;
        const moved = src.contents.map((c) => ({ ...c, volume_L: c.volume_L * ratio }));
        const remaining = src.contents.map((c) => ({ ...c, volume_L: c.volume_L * (1 - ratio) }));
        useLab.setState({
          items: s.items.map((it) => {
            if (it.instance_id === src.instance_id) {
              return { ...it, volume_mL: it.volume_mL - flow.transferred_mL, contents: remaining };
            }
            if (it.instance_id === dst.instance_id) {
              return { ...it, volume_mL: it.volume_mL + flow.transferred_mL, contents: mergeContents(it.contents, moved) };
            }
            return it;
          }),
        });
      }
      rafRef.current = requestAnimationFrame(frame);
    };
    rafRef.current = requestAnimationFrame(frame);
    return () => { if (rafRef.current != null) cancelAnimationFrame(rafRef.current); };
  }, [mode, pourSourceId, pourTargetId]);

  // 加热帧循环：按真实帧间隔驱动热演化求解。
  useEffect(() => {
    if (!heating || mode !== "heating") {
      if (heatRafRef.current != null) cancelAnimationFrame(heatRafRef.current);
      heatRafRef.current = null;
      heatInFlightRef.current = false;
      return;
    }
    heatLastTsRef.current = performance.now();
    let accum = 0;
    const frame = (ts: number) => {
      const dt = Math.min((ts - heatLastTsRef.current) / 1000, 0.1);
      heatLastTsRef.current = ts;
      accum += dt;
      const s = useLab.getState();
      if (!s.heating || s.mode !== "heating") return;
      if (accum >= 0.08 && !heatInFlightRef.current) {
        const step = accum;
        accum = 0;
        heatInFlightRef.current = true;
        void s.tickHeat(step).finally(() => { heatInFlightRef.current = false; });
      }
      heatRafRef.current = requestAnimationFrame(frame);
    };
    heatRafRef.current = requestAnimationFrame(frame);
    return () => { if (heatRafRef.current != null) cancelAnimationFrame(heatRafRef.current); };
  }, [heating, mode]);

  const nearbyAction = nearby ?? deriveNearby(items) ?? deriveHeatNearby(items);
  const shelfReagents = shelfSlots(reagents, 1); // 上层试剂架：试剂瓶陈列
  const shelfApparatus = apparatus.filter((a) => ["beaker", "graduated_cylinder", "dropper", "burner", "hot_plate"].includes(a.type));

  return (
    <section className="panel panel--bench" aria-label="正立面实验台主视图">
      <div className="panel__head">
        <div>
          <h2>正立面实验台</h2>
          <p className="muted tiny">
            从场景内试剂架/器材柜取用（无限源）→ 拖到台面立于基线 → 靠近容器点「倾倒」控制倾角、点「点火」加热。WS {useLab.getState().wsStatus} · 规则集 {useLab.getState().rulesetVersion}
          </p>
        </div>
        <button type="button" onClick={clearBench}>清空台面</button>
      </div>

      <div className="bench-scene" ref={stageRef}
        onPointerMove={onStageMove}
        onPointerUp={() => { if (useLab.getState().mode === "dragging") endDrag(); }}
        onPointerLeave={() => { if (useLab.getState().mode === "dragging") endDrag(); }}
        style={{ aspectRatio: `${SCENE_W} / ${SCENE_H}` }}
      >
        <div className="bench-scene__canvas" style={{ width: SCENE_W, height: SCENE_H }}>
          <img className="bench-scene__bg" src={benchSceneSvg} alt="" draggable={false} />

          {/* 上部两层试剂架：陈列试剂瓶，点击即从架上无限取用（架上不减少） */}
          {shelfReagents.map((slot) => (
            <button key={`shelf-${slot.row}-${slot.reagent.compound_id}`} type="button"
              className="shelf-bottle" style={{ left: slot.x, top: slot.y }}
              title={`${slot.reagent.label} · ${slot.reagent.concentration_mol_L} mol/L · 点击取用（无限）`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => placeFromRack("reagent", slot.reagent.compound_id)}>
              <span className="shelf-bottle__neck" />
              <span className="shelf-bottle__body" style={{ background: hexColor(slot.reagent.solution_color) }} />
              <span className="shelf-bottle__label">{slot.reagent.label}</span>
            </button>
          ))}

          {/* 下层试剂架：器材陈列（写实缩略图），点击无限取用 */}
          {shelfApparatus.map((ap, i) => (
            <button key={`cab-${ap.apparatus_id}`} type="button"
              className="cabinet-item" style={{ left: 200 + i * 180, top: 300 }}
              title={`${ap.names.zh}${ap.heating ? ` · ${ap.heating.power_W}W 热源` : ` · ${ap.capacity_mL ?? "—"}mL`} · 点击取用`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => placeFromRack("apparatus", ap.apparatus_id)}>
              <img src={assetUrlOf(ap)} alt="" draggable={false} />
              <span>{ap.names.zh}</span>
            </button>
          ))}

          {/* 台面器材实例：底部对齐 GROUND_Y，倾倒时容器旋转（重力竖直、液面水平由现象层处理） */}
          {items.map((item) => (
            <BenchPiece
              key={item.instance_id}
              item={item}
              selected={useLab.getState().selectedId === item.instance_id}
              pouring={item.instance_id === pourSourceId}
              onPointerDown={(e) => {
                e.stopPropagation();
                const s = useLab.getState();
                if (s.mode === "pouring" || s.mode === "heating") return;
                if (s.heating?.heaterId === item.instance_id) void s.toggleHeat(item.instance_id, s.heating.vesselId);
                select(item.instance_id);
                void reportFocus(item.instance_id, true);
                const p = pointerScene(e);
                startDrag(item.instance_id, p.x, p.y);
              }}
              onClose={() => closeItem(item.instance_id)}
            />
          ))}

          {nearbyAction && mode === "idle" && (
            <button type="button"
              className={`nearby-action ${nearbyAction.kind === "heat" ? "nearby-action--heat" : ""}`}
              style={{ left: nearbyAction.x, top: nearbyAction.y }}
              title={nearbyAction.kind === "heat" ? "点火：持续加热，温度实时演化" : "倾倒：进入倾角控制"}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => nearbyAction.kind === "heat"
                ? void toggleHeat(nearbyAction.sourceId, nearbyAction.targetId)
                : beginPour(nearbyAction.sourceId, nearbyAction.targetId)}>
              <span aria-hidden="true">{nearbyAction.kind === "heat" ? "🔥" : "⤓"}</span>
              <small>{nearbyAction.kind === "heat" ? "点火" : "倾倒"}</small>
            </button>
          )}

          {mode === "pouring" && (
            <div className="scene-hint">
              倾倒中 · 移动鼠标改变倾角（液面保持世界水平） ·
              <button type="button" onClick={() => void endPour()}>结束倾倒并求解</button>
            </div>
          )}
          {mode === "heating" && heating && (
            <div className="scene-hint scene-hint--heat">
              加热中 · 温度实时演化 ·
              <button type="button" onClick={() => void toggleHeat(heating.heaterId, heating.vesselId)}>熄火</button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/** tikz-chemlab 资产内嵌的写死液位示意色（表现层，012 起一律移除，改由求解状态驱动）。 */
const HARDCODED_LIQUID_COLORS = ["#00adef", "#fff200", "#ec008c", "#c8dff5", "#c6d382", "#d3d2d2", "#b6cee1"];
function stripLiquidFill(svg: string): string {
  let out = svg;
  for (const color of HARDCODED_LIQUID_COLORS) {
    // 移除 fill="<色>" 的 path（液位示意层）；保留 stroke 描边与刻度线。
    out = out.replace(new RegExp(`<path[^>]*fill="${color}"[^>]*/>`, "gi"), "");
  }
  return out;
}
const VESSEL_SVG: Record<string, string> = {
  beaker_250ml: stripLiquidFill(beakerRaw),
  graduated_cylinder_100ml: stripLiquidFill(cylinderRaw),
  dropper: stripLiquidFill(dropperRaw),
  reagent_bottle: stripLiquidFill(flaskRaw),
};
/** 内联写实器材 SVG（已去写死液体层），液体与现象由容器本体动态图层承担。 */
function VesselGraphic({ item }: { item: BenchItem }) {
  const raw = VESSEL_SVG[item.apparatus_id];
  if (raw) return <span className="bench-piece__svg" dangerouslySetInnerHTML={{ __html: raw }} />;
  return <img src={item.asset} alt="" draggable={false} />;
}

/** 单件器材：容器倾斜 rotate(θ)；液体与现象在容器本体渲染（重力竖直向下）。 */
function BenchPiece({ item, selected, pouring, onPointerDown, onClose }: {
  item: BenchItem;
  selected: boolean;
  pouring: boolean;
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onClose: () => void;
}) {
  const fill = itemFill(item);
  const visual = visualOf(item);
  const counterRot = liquidRotation(item);
  const isHeater = item.kind === "heater";
  const hot = item.temperature_K > 310;
  const liquidH = Math.max(6, fill * 70);
  return (
    <div
      className={`bench-piece ${selected ? "bench-piece--selected" : ""} ${pouring ? "bench-piece--pouring" : ""} ${item.lit ? "bench-piece--lit" : ""} ${hot ? "bench-piece--hot" : ""}`}
      style={{ left: item.x, top: item.y, width: item.w, height: item.h }}
      onPointerDown={onPointerDown}
      data-instance={item.instance_id}
    >
      <div className="bench-piece__vessel" style={{ transform: `rotate(${item.rotation}deg)` }}>
        <VesselGraphic item={item} />
        {!isHeater && fill > 0 && (
          <div className="bench-piece__contents" style={{
            height: `${liquidH}%`,
            transform: `rotate(${counterRot}deg)`,
            transformOrigin: "center bottom",
          }}>
            {/* 溶液体色（透明）；连续混色已由 HH 强度插值。 */}
            {visual?.liquid && visual.liquid[3] > 0.01 && (
              <div className="vfx-liquid" style={{ background: cssRgba(visual.liquid, 0.75) }} />
            )}
            {visual?.overlays.map((c, i) => (
              <div key={i} className="vfx-liquid" style={{ background: cssRgba(c, 0.4) }} />
            ))}
            {/* 不相溶分层（密度自上而下，清晰界面）。 */}
            {visual && visual.layers.length > 0 && (
              <div className="vfx-layers">
                {visual.layers.map((l, i) => (
                  <div key={i} style={{ height: `${l.fraction * 100}%`, background: cssRgba(l.color, 0.85) }} />
                ))}
              </div>
            )}
            {/* 扩散局部色团（刚加入时的高浓度区，表现层近似）。 */}
            {visual && visual.diffusion > 0.05 && (
              <div className="vfx-diffusion" style={{ opacity: visual.diffusion * 0.5 }} />
            )}
            {/* 胶体：半透明丁达尔乳光。 */}
            {visual?.colloid && (
              <div className="vfx-colloid" style={{ background: cssRgba(visual.colloid.color, 0.35 * visual.colloid.amount) }} />
            )}
            {/* 沉淀：不透明、沉降至底部堆积。 */}
            {visual?.precipitate && (
              <div className="vfx-precipitate" style={{
                height: `${20 + visual.precipitate.amount * 55}%`,
                background: cssRgba(visual.precipitate.color, 0.92),
              }} />
            )}
            {/* 结晶析出。 */}
            {visual && visual.crystals > 0.05 && (
              <div className="vfx-crystals" style={{ opacity: visual.crystals }} />
            )}
            {/* 加热对流纹路。 */}
            {visual && visual.convection > 0.05 && (
              <div className="vfx-convection" style={{ opacity: visual.convection }} />
            )}
            {/* 气泡上升破裂 / 沸腾翻滚。 */}
            {(visual?.bubbles ?? 0) > 0.05 && (
              <div className={`vfx-bubbles ${visual?.boiling ? "vfx-bubbles--boil" : ""}`} style={{ opacity: Math.max(visual?.bubbles ?? 0, visual?.boiling ?? 0) }} />
            )}
            {/* 温热辉光。 */}
            {visual?.thermal && visual.thermal.intensity > 0.05 && (
              <div className="vfx-thermal" style={{
                background: visual.thermal.hot ? "rgba(220,80,50,0.18)" : "rgba(70,130,215,0.15)",
                opacity: visual.thermal.intensity,
              }} />
            )}
          </div>
        )}
        {/* 飞溅：容器外短时动画（表现层近似）。 */}
        {visual && visual.splash > 0.05 && (
          <div className="vfx-splash" style={{ opacity: visual.splash }} />
        )}
      </div>
      <div className="bench-piece__meta">
        <span className="bench-piece__label">{item.label}</span>
        {isHeater && <span className="mono tiny">{item.lit ? "🔥点燃" : `${item.power_W ?? "—"} W`}</span>}
        {!isHeater && item.volume_mL > 0 && <span className="mono tiny">{item.volume_mL.toFixed(0)} mL</span>}
        {!isHeater && <span className="mono tiny">{(item.temperature_K - 273.15).toFixed(1)}°C</span>}
        <button type="button" className="bench-piece__close" onPointerDown={(e) => e.stopPropagation()} onClick={onClose} title="移走">×</button>
      </div>
    </div>
  );
}

/** 货架槽位：两种试剂架层，各陈列全部试剂瓶（点击无限取用）。 */
function shelfSlots(reagents: ReagentOption[], rows: number): Array<{ row: number; x: number; y: number; reagent: ReagentOption }> {
  const out: Array<{ row: number; x: number; y: number; reagent: ReagentOption }> = [];
  const perRow = Math.ceil(reagents.length / rows);
  reagents.forEach((r, i) => {
    const row = Math.floor(i / perRow);
    const col = i % perRow;
    const countInRow = Math.min(perRow, reagents.length - row * perRow);
    const span = (BENCH_RIGHT - 140) / Math.max(1, countInRow);
    out.push({ row, x: 100 + col * span, y: row === 0 ? 150 : 300, reagent: r });
  });
  return out;
}

function assetUrlOf(ap: ApparatusOption): string {
  // 货架缩略图用已去写死液体层的内联 SVG（data URI），与主视图一致——避免货架上残留示意蓝色。
  const cleaned = VESSEL_SVG[ap.apparatus_id];
  if (cleaned) return `data:image/svg+xml,${encodeURIComponent(cleaned)}`;
  const map: Record<string, string> = {
    beaker_250ml: beakerSvg,
    graduated_cylinder_100ml: cylinderSvg,
    dropper: dropperSvg,
    bunsen_burner: bunsenSvg,
  };
  return map[ap.apparatus_id] ?? beakerSvg;
}

function mergeContents(base: BenchItem["contents"], moved: BenchItem["contents"]): BenchItem["contents"] {
  const out = base.map((c) => ({ ...c }));
  for (const m of moved) {
    const found = out.find((c) => c.compound_id === m.compound_id);
    if (found) {
      const n1 = found.concentration_mol_L * found.volume_L;
      const n2 = m.concentration_mol_L * m.volume_L;
      const total = found.volume_L + m.volume_L;
      found.concentration_mol_L = total > 0 ? (n1 + n2) / total : found.concentration_mol_L;
      found.volume_L = total;
    } else {
      out.push({ ...m });
    }
  }
  return out;
}

function deriveNearby(items: BenchItem[]) {
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const action = detectNearby(items[i]!, items[j]!);
      if (action) return { ...action, kind: "pour" as const };
    }
  }
  return null;
}

function deriveHeatNearby(items: BenchItem[]) {
  const action = detectHeatingNearby(items);
  return action ? { ...action, kind: "heat" as const } : null;
}

function hexColor(name: string | null): string {
  if (!name || name === "无色" || name.startsWith("无色")) return "rgba(255,255,255,0.55)";
  if (/red|红|pink|粉/.test(name)) return "#e8a0a8";
  if (/yellow|黄|橙/.test(name)) return "#e8d48a";
  return "rgba(210,230,220,0.7)";
}
