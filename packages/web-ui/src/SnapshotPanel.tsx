/**
 * SnapshotPanel.tsx — 台面快照摘要（spec-010）
 *
 * 快照是「此刻台面上有什么、每个数从哪来」的汇编投影（arch/entities.md 投影层），不是实验报告：
 * 这里只呈现汇编结果（快照 ID、容器状态、来源条数）与原样导出，不做结论摘要、
 * 不生成过程叙事、不重算任何数值。
 */
import type { BenchSnapshot } from "@st/protocol";
import { useLab } from "./lab";

interface Props {
  snapshot: BenchSnapshot | null;
  busy: boolean;
  onClose: () => void;
}

function fmt(n: number | undefined, digits = 1): string {
  return typeof n === "number" && Number.isFinite(n) ? n.toFixed(digits) : "—";
}

export default function SnapshotPanel({ snapshot, busy, onClose }: Props) {
  const exportJson = () => {
    if (!snapshot) return;
    // 原样导出：快照里是什么就写什么，不在导出时改写数值
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `bench-snapshot-${snapshot.snapshot_id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <aside className="snapshot" aria-label="台面快照摘要">
      <header className="snapshot__head">
        <strong>台面快照</strong>
        <button type="button" className="snapshot__close" onClick={onClose} aria-label="关闭快照">×</button>
      </header>

      {busy && <p className="muted">正在汇编台面状态…</p>}

      {!busy && !snapshot && <p className="muted">尚未生成。点「快照」把当前台面状态汇编成一份可留档的投影。</p>}

      {snapshot && (
        <>
          <div className="metrics">
            <div className="metric">
              <span>容器</span><strong>{snapshot.containers.length}</strong>
            </div>
            <div className="metric">
              <span>操作</span><strong>{snapshot.operation_count ?? 0}</strong>
            </div>
            <div className="metric">
              <span>来源</span><strong>{snapshot.source_refs.length}</strong>
            </div>
          </div>

          <p className="mono tiny">id {snapshot.snapshot_id}</p>
          <p className="mono tiny">ruleset {snapshot.ruleset_version}</p>

          <table className="species-table">
            <thead>
              <tr><th>容器</th><th className="num">mL</th><th className="num">g</th><th className="num">°C</th><th className="num">pH</th></tr>
            </thead>
            <tbody>
              {snapshot.containers.map((c) => (
                <tr key={c.instance_id}>
                  <td title={c.instance_id}>{c.label ?? c.apparatus_id}</td>
                  <td className="num">{fmt(c.volume_mL)}</td>
                  <td className="num">{fmt(c.mass_g, 2)}</td>
                  <td className="num">{fmt((c.temperature_K ?? 273.15) - 273.15)}</td>
                  <td className="num">{fmt(c.speciation?.ph, 2)}</td>
                </tr>
              ))}
              {snapshot.containers.length === 0 && (
                <tr><td colSpan={5} className="muted">台面为空——空态同样如实记录</td></tr>
              )}
            </tbody>
          </table>

          <div className="snapshot__actions">
            <button type="button" onClick={exportJson}>导出 JSON</button>
            <button type="button" onClick={() => { void useLab.getState().takeSnapshot(); }}>重新汇编</button>
          </div>
        </>
      )}
    </aside>
  );
}
