/**
 * Cabinet.tsx — 一个柜、两个页签（04 §3.2）
 *
 * 场景负责「物理存在」，柜负责「查找与取用」。器材与试剂都不再常驻台面：
 * 件数与物种会持续增长，陈列必然重叠，还会挤掉真正的操作区。
 *
 * 取件两条路：点卡片看详情 → `取出到台面`（落点自动找空位）；
 * 或把卡片直接拖到台面（`application/x-st-item`，落点用松手时的指针位置）。
 * 检索支持中文名/英文名/化学式（含下标归一）/别名/CAS/类别 + 拼音首字母，
 * 这些都是 `cabinetCatalog.ts` 里的纯函数，门禁可无头断言。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useLab, type ReagentOption } from "./lab";
import {
  APPARATUS_GROUPS, SOLID_GROUP, buildEntries, highlightParts, matchesEntry,
  recommendationsFor, sortEntries, type CabinetEntry,
} from "./cabinetCatalog";
import { apparatusDoc, reagentDoc, solidDoc } from "./labThumbs";
import { apparatusThumb, reagentThumb, solidThumb } from "./scene/thumbRenderer";
import LabThumb from "./LabThumb";
import { apparatusThumbOf } from "./apparatusThumbs.generated";

type Tab = "apparatus" | "reagent";
const PAGE_SIZE = 18;

function take(entry: CabinetEntry, onDone: () => void): void {
  const st = useLab.getState();
  const made = entry.kind === "reagent"
    ? st.placeFromShelf("reagent", entry.key)
    : entry.kind === "solid"
      ? st.placeFromShelf("solid", entry.key)
      : st.placeFromShelf("apparatus", entry.key);
  if (made) {
    st.endDrag();
    onDone();
  }
}

function Thumb({ entry }: { entry: CabinetEntry }) {
  // 同源 3D 离屏渲染：与主场景共用器材工厂、PBR 材质与光照
  if (entry.kind === "reagent") {
    const r = entry.reagent as ReagentOption;
    const src = reagentThumb({
      capacityMl: entry.capacityMl ?? 250,
      volumeMl: entry.capacityMl ?? 250,
      color: r.solution_color,
      category: entry.category,
    });
    if (src) return <img className="cab__fallback" src={src} alt="" draggable={false} />;
    return <LabThumb title={`${entry.name} 缩略图`} doc={reagentDoc({
      capacityMl: entry.capacityMl ?? 250, volumeMl: entry.capacityMl ?? 250,
      color: r.solution_color, category: entry.category,
    })} />;
  }
  if (entry.kind === "solid") {
    const color = entry.color ?? "#e0e0e0";
    const src = solidThumb({ color });
    if (src) return <img className="cab__fallback" src={src} alt="" draggable={false} />;
    return <LabThumb title={`${entry.name} 缩略图`} doc={solidDoc({ color })} />;
  }
  const src = apparatusThumb(entry.key);
  if (src) return <img className="cab__fallback" src={src} alt="" draggable={false} />;
  const doc = apparatusDoc(entry.key);
  if (doc) return <LabThumb title={`${entry.name} 缩略图`} doc={doc} />;
  const svg = apparatusThumbOf(entry.key);
  if (svg) return <img className="cab__fallback" src={svg} alt="" draggable={false} />;
  return <span className="cab__glyph" aria-hidden="true">{entry.name.slice(0, 1)}</span>;
}

export default function Cabinet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const reagents = useLab((s) => s.reagents);
  const solids = useLab((s) => s.solids);
  const apparatus = useLab((s) => s.apparatus);
  const favorites = useLab((s) => s.favorites);

  const [tab, setTab] = useState<Tab>("apparatus");
  const [q, setQ] = useState("");
  const [group, setGroup] = useState("all");
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [favMsg, setFavMsg] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const all = useMemo(() => buildEntries(reagents, solids, apparatus), [reagents, solids, apparatus]);

  const tabEntries = useMemo(
    () => all.filter((e) => (tab === "reagent" ? e.kind === "reagent" : e.kind !== "reagent")),
    [all, tab],
  );

  /** 页签内的分类条：试剂按酸/碱/盐/指示剂/溶剂，器材按柜格 + 固体罐。 */
  const chips = useMemo(() => {
    if (tab === "reagent") {
      const keys = ["acid", "base", "salt", "indicator", "solvent"];
      return keys.map((k) => ({
        key: k,
        label: all.find((e) => e.category === k)?.categoryLabel ?? k,
        n: tabEntries.filter((e) => e.category === k).length,
      })).filter((c) => c.n > 0);
    }
    return [
      ...APPARATUS_GROUPS.map((g) => ({
        key: g.key as string, label: g.label as string,
        n: tabEntries.filter((e) => e.category === g.key).length,
      })),
      {
        key: SOLID_GROUP.key, label: SOLID_GROUP.label,
        n: tabEntries.filter((e) => e.category === SOLID_GROUP.key).length,
      },
    ].filter((c) => c.n > 0);
  }, [all, tab, tabEntries]);

  const list = useMemo(() => {
    const filtered = tabEntries.filter((e) => (group === "all" || e.category === group) && matchesEntry(e, q));
    return sortEntries(filtered, favorites);
  }, [tabEntries, group, q, favorites]);

  const pageCount = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const slice = list.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);

  useEffect(() => { setPage(0); }, [q, group, tab]);
  useEffect(() => { setGroup("all"); setPicked(null); }, [tab]);
  useEffect(() => { if (open) window.setTimeout(() => searchRef.current?.focus(), 160); }, [open]);
  useEffect(() => {
    if (!favMsg) return;
    const id = window.setTimeout(() => setFavMsg(null), 2600);
    return () => window.clearTimeout(id);
  }, [favMsg]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const inInput = e.target instanceof HTMLInputElement;
      if (e.key === "Escape") {
        if (inInput && q) { setQ(""); return; }
        onOpenChange(false);
        (document.activeElement as HTMLElement | null)?.blur?.();
        return;
      }
      if (inInput) {
        if (e.key === "Enter") {
          const first = list[0];
          if (first) { e.preventDefault(); take(first, () => onOpenChange(false)); }
        }
        return;
      }
      if (e.key === "ArrowLeft") setPage((p) => Math.max(0, p - 1));
      if (e.key === "ArrowRight") setPage((p) => Math.min(pageCount - 1, p + 1));
      if (e.key === "Enter" && picked) {
        const e0 = list.find((x) => x.key === picked);
        if (e0) take(e0, () => onOpenChange(false));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, q, pageCount, picked, list, onOpenChange]);

  const pickedEntry = list.find((e) => e.key === picked)
    ?? all.find((e) => e.key === picked) ?? null;

  const toggleFav = (id: string): void => {
    const ok = useLab.getState().toggleFavorite(id);
    if (!ok) setFavMsg("常用架已满（6 瓶）——先取消一个再收藏");
  };

  const emptyTips = useMemo(
    () => (list.length === 0 ? recommendationsFor(tabEntries, group, favorites) : []),
    [list.length, tabEntries, group, favorites],
  );

  return (
    <section className={`cab ${open ? "cab--open" : ""}`} aria-label="柜">
      <button
        type="button"
        className="cab__handle"
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        title={open ? "收起柜（Esc）" : "拉开柜：器材与试剂都从这里取"}
      >
        <span className="cab__grip" aria-hidden="true" />
        <span className="cab__label">柜</span>
        <span className="cab__count mono">{all.length} 件</span>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
          className="cab__chev">
          <path d="M6 15l6-6 6 6" />
        </svg>
      </button>

      <div className="cab__body">
        <div className="cab__tabs" role="tablist" aria-label="柜页签">
          <button type="button" role="tab" aria-selected={tab === "apparatus"}
            className={`cab__tab ${tab === "apparatus" ? "is-on" : ""}`}
            onClick={() => setTab("apparatus")}>器材</button>
          <button type="button" role="tab" aria-selected={tab === "reagent"}
            className={`cab__tab ${tab === "reagent" ? "is-on" : ""}`}
            onClick={() => setTab("reagent")}>试剂</button>
          {favMsg && <span className="cab__favmsg" role="status">{favMsg}</span>}
        </div>

        <div className="cab__bar">
          <div className="cab__chips">
            <button type="button" className={`cab__chip ${group === "all" ? "is-on" : ""}`}
              onClick={() => setGroup("all")}>全部</button>
            {chips.map((c) => (
              <button key={c.key} type="button" className={`cab__chip ${group === c.key ? "is-on" : ""}`}
                onClick={() => setGroup(c.key)}>
                {c.label}<span className="cab__chip-n mono">{c.n}</span>
              </button>
            ))}
          </div>
          <div className="cab__search">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"
              strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5" />
              <path d="M16 16l4.5 4.5" />
            </svg>
            <input
              ref={searchRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={tab === "reagent" ? "名称 / 化学式 / 拼音首字母 / CAS" : "名称 / 编号 / 规格"}
              aria-label={tab === "reagent" ? "搜索试剂" : "搜索器材"}
            />
            {q && <button type="button" className="cab__clear" onClick={() => setQ("")} aria-label="清空搜索">×</button>}
          </div>
        </div>

        <div className="cab__main">
          <div className="cab__grid" role="list">
            {slice.map((e) => {
              const parts = highlightParts(e.name, q);
              const fav = favorites.includes(e.key);
              return (
                <div
                  key={`${e.kind}:${e.key}`}
                  role="listitem"
                  tabIndex={0}
                  className={`cab__item ${picked === e.key ? "is-picked" : ""}`}
                  onClick={() => setPicked(e.key)}
                  onDoubleClick={() => take(e, () => onOpenChange(false))}
                  onKeyDown={(ev) => { if (ev.key === "Enter") { ev.preventDefault(); setPicked(e.key); } }}
                  draggable
                  onDragStart={(ev) => {
                    ev.dataTransfer.setData("application/x-st-item", JSON.stringify({ kind: e.kind, id: e.key }));
                    ev.dataTransfer.setData(
                      e.kind === "reagent" ? "application/x-st-reagent"
                        : e.kind === "solid" ? "application/x-st-solid" : "application/x-st-apparatus",
                      e.key,
                    );
                    ev.dataTransfer.effectAllowed = "copy";
                    window.setTimeout(() => onOpenChange(false), 120);
                  }}
                  title={`${e.name}\n${e.spec}${e.hazardNotes ? `\n${e.hazardNotes}` : ""}`}
                >
                  <span className="cab__thumb"><Thumb entry={e} /></span>
                  {e.hazard && <span className="cab__hazard" aria-label="危险品" />}
                  {e.kind === "reagent" && (
                    <button
                      type="button"
                      className={`cab__star ${fav ? "is-on" : ""}`}
                      aria-label={fav ? "取消收藏" : "加入常用架"}
                      aria-pressed={fav}
                      onClick={(ev) => { ev.stopPropagation(); toggleFav(e.key); }}
                    >{fav ? "★" : "☆"}</button>
                  )}
                  <span className="cab__name">
                    {parts.map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
                  </span>
                  <span className="cab__spec mono">{e.spec}</span>
                </div>
              );
            })}
            {slice.length === 0 && (
              <div className="cab__empty">
                <p>没有匹配「{q}」的物质</p>
                <button type="button" onClick={() => { setQ(""); setGroup("all"); }}>清空筛选</button>
                <div className="cab__recos">
                  {emptyTips.map((e) => (
                    <button key={e.key} type="button" onClick={() => { setQ(""); setGroup(e.category); setPicked(e.key); }}>
                      {e.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {pickedEntry && (
            <aside className="cab__detail" aria-label="详情">
              <button type="button" className="cab__detail-close" onClick={() => setPicked(null)} aria-label="关闭详情">×</button>
              {/* 信息区可滚动、动作区固定在卡底：底部按钮永远完整可见（V30 / P2-2） */}
              <div className="cab__detail-body">
                <div className="cab__detail-thumb"><Thumb entry={pickedEntry} /></div>
                <h3>{pickedEntry.name}</h3>
                <p className="cab__detail-formula mono">{pickedEntry.formula ?? "—"}</p>
                <dl>
                  <dt>类别</dt><dd>{pickedEntry.categoryLabel}</dd>
                  {/* 危险提示排在浓度/装量之前：它是操作前必须先看到的一条，
                      长文案在自己那格里截断（3 行 + title 全量），不把下面的动作按钮顶出卡外 */}
                  {pickedEntry.hazard && (
                    <>
                      <dt>危险</dt>
                      <dd className="cab__danger cab__clamp cab__clamp--3"
                        title={pickedEntry.hazardNotes ?? "按 GHS 标识操作"}>
                        {pickedEntry.hazardNotes ?? "按 GHS 标识操作"}
                      </dd>
                    </>
                  )}
                  {pickedEntry.kind === "reagent" && (
                    <>
                      <dt>浓度</dt><dd>{pickedEntry.concentration} mol/L</dd>
                      <dt>装量</dt><dd>{pickedEntry.capacityMl} mL / 瓶</dd>
                      <dt>用途</dt>
                      <dd className="cab__clamp" title={pickedEntry.reagent?.applicability ?? "常规试剂"}>
                        {pickedEntry.reagent?.applicability ?? "常规试剂"}
                      </dd>
                    </>
                  )}
                  {pickedEntry.kind === "solid" && (
                    <><dt>形态</dt><dd>固体粉末 · 瓶装</dd></>
                  )}
                  {pickedEntry.kind === "apparatus" && (
                    <><dt>规格</dt><dd>{pickedEntry.spec}</dd></>
                  )}
                </dl>
              </div>
              <div className="cab__detail-actions">
                <button type="button" className="cab__take" onClick={() => take(pickedEntry, () => onOpenChange(false))}>
                  取出到台面
                </button>
                {pickedEntry.kind === "reagent" && (
                  <button type="button" className="cab__fav"
                    title={favorites.includes(pickedEntry.key) ? "已在常用架（点一下取消）" : "加入常用架（最多 6 瓶）"}
                    aria-pressed={favorites.includes(pickedEntry.key)}
                    onClick={() => toggleFav(pickedEntry.key)}>
                    {favorites.includes(pickedEntry.key) ? "已在常用架" : "加入常用架"}
                  </button>
                )}
                {pickedEntry.kind !== "reagent" && (
                  <button type="button" className="cab__fav" disabled title="常用架只放试剂瓶（04 §3.2）">
                    常用架只放试剂
                  </button>
                )}
              </div>
            </aside>
          )}
        </div>

        <div className="cab__foot">
          <button type="button" className="cab__pg" disabled={safePage === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))} aria-label="上一页">‹</button>
          <span className="cab__pgnum mono">{safePage + 1} / {pageCount}</span>
          <button type="button" className="cab__pg" disabled={safePage >= pageCount - 1}
            onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))} aria-label="下一页">›</button>
          <span className="cab__foot-hint">
            {list.length} 件 · 单击详情 / 双击取出 / 拖到台面 · ←→ 翻页 · Esc 收起
          </span>
        </div>
      </div>
    </section>
  );
}
