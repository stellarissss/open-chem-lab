import type { PanelData } from "./lab";

const OUTCOME_LABEL: Record<string, string> = {
  solved: "已求解",
  no_significant_change: "无明显变化",
  degraded: "降级结果",
};

/** 017 氧化还原：出口枚举的中文标签（仅展示，不改数值）。 */
const DIRECTION_LABEL: Record<string, string> = {
  oxidant_reduced: "氧化剂被还原",
  none: "不反应",
};
const LIMIT_LABEL: Record<string, string> = {
  equilibrium: "达平衡限度",
  oxidant_depleted: "氧化剂耗尽",
  reductant_depleted: "还原剂耗尽",
  none: "—",
};

/** 电势尺：把 E_ox / E_red 两个条件电势放到同一条尺上，ΔE 就是两标记间的距离。 */
function PotentialScale({ eOx, eRed, deltaE }: { eOx: number; eRed: number; deltaE: number }) {
  const lo = Math.min(eOx, eRed) - 0.15;
  const hi = Math.max(eOx, eRed) + 0.15;
  const span = Math.max(0.05, hi - lo);
  const pct = (v: number) => Math.max(0, Math.min(100, ((v - lo) / span) * 100));
  const pOx = pct(eOx);
  const pRed = pct(eRed);
  const gapLeft = Math.min(pOx, pRed);
  const gapWidth = Math.abs(pOx - pRed);
  return (
    <div className="redox-scale" role="img"
      aria-label={`条件电势尺：氧化剂 ${eOx.toFixed(3)} V，还原剂 ${eRed.toFixed(3)} V，电势差 ${deltaE.toFixed(3)} V`}>
      <div className="redox-scale__track">
        {gapWidth > 0.5 && (
          <span className="redox-scale__gap" style={{ left: `${gapLeft}%`, width: `${gapWidth}%` }} />
        )}
        <span className="redox-scale__mark redox-scale__mark--red" style={{ left: `${pRed}%` }} />
        <span className="redox-scale__mark redox-scale__mark--ox" style={{ left: `${pOx}%` }} />
      </div>
      <div className="redox-scale__labels">
        <span className="mono">E_red {eRed.toFixed(3)} V</span>
        <span className="mono strong">ΔE {deltaE >= 0 ? "+" : "−"}{Math.abs(deltaE).toFixed(3)} V</span>
        <span className="mono">E_ox {eOx.toFixed(3)} V</span>
      </div>
    </div>
  );
}

function formatProtons(mmolPerL: number): string {
  if (Math.abs(mmolPerL) < 5e-4) return "0 mmol/L";
  return `${mmolPerL > 0 ? "+" : "−"}${Math.abs(mmolPerL).toFixed(3)} mmol/L（${mmolPerL > 0 ? "释放" : "消耗"}）`;
}

interface Props {
  data: PanelData | null;
  systemLabel: string;
  loading: boolean;
  error: string | null;
  timestamp: number | null;
}

/** 物种面板：定量 + 诚实提示。数值原样呈现，不加工、不美化。 */
export default function SpeciesPanel({ data, systemLabel, loading, error, timestamp }: Props) {
  if (loading && !data) {
    return <section className="panel panel--species"><p className="muted">正在读取求解数据…</p></section>;
  }
  if (error && !data) {
    return <section className="panel panel--species"><p className="error-text">读取失败：{error}</p></section>;
  }
  if (!data) {
    // 空态给下一步，而不是一句「尚无物种数据。」悬在空白面板里（续跑规格 P2-3）
    return (
      <section className="panel panel--species">
        <p className="muted">
          还没有求解结果：先往这只容器里加入试剂（或选中台面上已装液的容器），
          这里会显示 pH、离子强度与物种分布。
        </p>
      </section>
    );
  }

  const degraded = data.outcome === "degraded";
  const noChange = data.outcome === "no_significant_change";

  return (
    <section className="panel panel--species" aria-label="物种面板">
      <div className="panel__head">
        <div>
          <h2>物种面板</h2>
          {/* 实例 ID（vessel-1 / reagent-7）是开发信息，不上屏（04 §八）。
              仍留在 data 属性里供诊断与截图脚本定位，玩家只读得到容器名。 */}
          <p className="muted" data-container-id={data.containerId}>{systemLabel}</p>
        </div>
        <span className={`outcome outcome--${data.outcome}`}>
          {OUTCOME_LABEL[data.outcome] ?? data.outcome}
        </span>
      </div>

      {degraded && (
        <p className="notice notice--warn">
          数值或活度模型超出适用域，此为诚实降级结果
          {data.confidence != null && `（置信度 ${(data.confidence * 100).toFixed(0)}%）`}，
          不作为定量科学结论。
        </p>
      )}
      {noChange && (
        <p className="notice">当前条件下，事实层覆盖范围内无明显变化（合法结论）。</p>
      )}

      {degraded && data.reason && (
        <p className="muted tiny">降级原因：{data.reason}</p>
      )}
      <div className="metrics">
        <div className="metric"><span>pH（活度口径）</span><strong>{data.outcome === "solved" && Number.isFinite(data.ph) ? data.ph.toFixed(4) : "—"}</strong></div>
        <div className="metric"><span>离子强度</span><strong>{data.outcome === "solved" && Number.isFinite(data.ionicStrength) ? data.ionicStrength.toFixed(4) : "—"}</strong><small>mol/L</small></div>
        <div className="metric"><span>温度</span><strong>{Number.isFinite(data.temperatureK) ? data.temperatureK!.toFixed(2) : "—"}</strong><small>K</small></div>
        <div className="metric"><span>回放时刻</span><strong>{timestamp != null ? `${(timestamp / 1000).toFixed(0)}s` : "—"}</strong></div>
      </div>

      <h3>氧化还原 <span className="muted">· 电对条件电势（能斯特，vs SHE）</span></h3>
      {data.redox.length === 0 ? (
        <p className="muted">
          {data.outcome === "solved"
            ? "本帧没有已签核电对相遇（无氧化还原瞬时平衡记录）。"
            : "未求解，无氧化还原记录。"}
        </p>
      ) : (
        <ul className="redox-list">
          {data.redox.map((r) => (
            <li key={`${r.oxidantCouple}→${r.reductantCouple}`} className="redox-item"
              data-oxidant={r.oxidantCouple} data-reductant={r.reductantCouple}
              data-direction={r.direction} data-limit={r.limit}>
              <div className="redox-head">
                <span className="redox-pair">
                  <span className="mono">{r.oxidantCouple}</span>
                  <span className="redox-sep">氧化剂 → 还原剂</span>
                  <span className="mono">{r.reductantCouple}</span>
                </span>
                <span className={`redox-dir redox-dir--${r.direction}`}>
                  {DIRECTION_LABEL[r.direction] ?? r.direction}
                </span>
              </div>
              <PotentialScale eOx={r.eOx} eRed={r.eRed} deltaE={r.deltaE} />
              <div className="redox-meta">
                <span>限度：{LIMIT_LABEL[r.limit] ?? r.limit}</span>
                <span>转化量 ξ：{r.convertedMmolPerL.toFixed(3)} mmol/L</span>
                <span>净质子交换：{formatProtons(r.protonsExchanged)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="muted tiny redox-foot">
        方向由 ΔE = E_ox − E_red 的符号推出（&gt; 0 自发）；限度由能斯特方程与电子/质子守恒求到
        ΔE → 0 或反应物耗尽。净质子交换是半反应计量账（释放为正、消耗为负），不是游离 H⁺ 浓度差。
      </p>

      <h3>物种分布</h3>
      <table className="species-table">
        <thead>
          <tr><th>物种</th><th>浓度 (mol/L)</th><th>活度</th><th>相态</th></tr>
        </thead>
        <tbody>
          {data.species.length === 0 && (
            <tr><td colSpan={4} className="muted">无物种数据（{OUTCOME_LABEL[data.outcome] ?? data.outcome}）</td></tr>
          )}
          {data.species.map((s) => (
            <tr key={s.name}>
              <td className="mono">{s.name}</td>
              <td className="num">{s.concentration.toExponential(4)}</td>
              <td className="num">{s.activity != null ? s.activity.toExponential(4) : "—"}</td>
              <td>{s.phase ?? "aq"}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3>隐藏反应 <span className="muted">· 不可见但真实发生</span></h3>
      {data.hiddenReactions.length === 0 ? (
        <p className="muted">本帧无隐藏反应引用。</p>
      ) : (
        <ul className="chips">
          {data.hiddenReactions.map((id) => <li key={id} className="chip mono">{id}</li>)}
        </ul>
      )}

      <h3>现象成因溯源 <span className="muted">· st.phenomenon.v1 trigger</span></h3>
      {data.phenomena.length === 0 ? (
        <p className="muted">本帧未派生现象指令（无定量解时不编造现象）。</p>
      ) : (
        <ul className="trace">
          {data.phenomena.map((d) => (
            <li key={d.directive_id}>
              <span className="mono">{d.type}</span>
              <span className="muted">
                {d.trigger?.observable ?? "—"} · {d.trigger?.derivation ?? "—"}
                {d.physics?.ph != null && ` · pH=${Number(d.physics.ph).toFixed(4)}`}
                {d.physics?.pka != null && ` · pKa=${d.physics.pka}`}
                {d.physics?.indicator_ratio != null && ` · [In⁻]/[HIn]=${Number(d.physics.indicator_ratio).toFixed(3)}`}
                {d.physics?.temperature_K != null && ` · T=${d.physics.temperature_K}K`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
