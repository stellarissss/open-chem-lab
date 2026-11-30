/**
 * TemperatureAxis — 选中容器的温度实时演化轴（spec-009）
 *
 * 数据来自 tickHeat 的实时求解历史（非预计算回放）：每个点是一次热演化 tick 的
 * 求解结果温度。曲线是表现层对已算点的呈现，不生成任何温度数值。
 */
import { useLab } from "./lab";

const EMPTY_HISTORY: Array<{ t: number; T_K: number }> = [];

export default function TemperatureAxis({ containerId }: { containerId: string | null }) {
  // 细粒度选择器：只有该容器的历史/实例变化时才重渲染（拖拽时逐帧更新 state 也不拖垮 HUD）。
  // 选择器必须返回稳定引用（空数组用模块常量），否则 zustand 会判定快照变化导致无限重渲染。
  const rawHistory = useLab((s) => (containerId ? s.temperatureHistory[containerId] : undefined));
  const history = rawHistory ?? EMPTY_HISTORY;
  const item = useLab((s) => s.items.find((i) => i.instance_id === containerId));
  const W = 260, H = 68, PAD = 6;

  if (!containerId || !item || item.kind === "heater") {
    return <div className="temp-axis temp-axis--empty">选中容器查看温度演化（本生灯加热时实时更新）</div>;
  }

  const temps = history.map((p) => p.T_K - 273.15);
  const curC = item.temperature_K - 273.15;
  const shown = temps.length ? temps : [curC];
  const min = Math.min(...shown, 20) - 2;
  const max = Math.max(...shown, 110) + 2;
  const span = Math.max(1, max - min);
  const pts = shown.map((v, i) => {
    const x = PAD + (shown.length === 1 ? 0 : (i / (shown.length - 1)) * (W - 2 * PAD));
    const y = H - PAD - ((v - min) / span) * (H - 2 * PAD);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  const bpLineY = H - PAD - ((100 - min) / span) * (H - 2 * PAD); // 沸点参考线（标准大气压 100°C）

  return (
    <div className="temp-axis">
      <div className="temp-axis__head">
        <strong>温度演化</strong>
        <span className="mono">{curC.toFixed(1)} °C{(item.temperature_K - 273.15) >= 99.5 ? " · 沸腾" : ""}</span>
      </div>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="温度演化曲线">
        {/* 沸点参考线（100°C，标准大气压） */}
        <line x1={PAD} y1={bpLineY} x2={W - PAD} y2={bpLineY} stroke="#c46a28" strokeWidth="1" strokeDasharray="3 3" />
        <text x={W - PAD - 30} y={bpLineY - 3} fontSize="9" fill="#a3521c">沸点 100°C</text>
        {shown.length > 1 && <polyline points={pts} fill="none" stroke="#2f6b4f" strokeWidth="1.6" />}
        <circle cx={PAD + (shown.length === 1 ? 0 : W - 2 * PAD)} cy={H - PAD - ((shown[shown.length - 1]! - min) / span) * (H - 2 * PAD)} r="2.5" fill="#2f6b4f" />
      </svg>
      <div className="muted tiny">曲线由每次实时求解的温度点连成 · 非预计算回放</div>
    </div>
  );
}
