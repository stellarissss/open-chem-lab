/**
 * ApparatusDrawer.tsx — 器材柜抽屉（spec-011 §2）
 *
 * 为什么是抽屉而不是台面陈列：装置类的件数会持续增长（011 起 29 件，后续每片都会加），
 * 台面前沿那一带再宽也放不下，且「摊一地」会挤压真正的操作区。
 * 柜体在正立面视图下方，从柜子里拉出抽屉取件在物理上是同构的——
 * 玩家的心智模型就是「这东西收在柜子里」，而不是「台面边缘一直摆着」。
 *
 * 翻页 + 检索是这条设计的前提：一个能装下几十件器材的柜子，必须有找东西的手段。
 * 点一下卡片 = 取出并交给台面（`placeFromShelf`），随后跟手拖动落位。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useLab, type ApparatusOption } from "./lab";

/**
 * 缩略图复用 `assets/apparatus/*.svg`——这些线稿本来就按器材卡的毫米尺寸程序化生成
 * （viewBox 即真实外形），放进抽屉正好当实验手册式插图。
 * 大件在格子里就是比小件大，这个差异是真实感的来源，不强行拉平。
 *
 * 图由 `tools/sync-apparatus-thumbs.mjs` 复制进 `public/apparatus/`：
 * 器材 SVG 在 vite project root 之外，用 `import.meta.glob` 越界扫描会静默漏文件
 * （实测 41 个只匹配到 7 个），改成显式同步 + 生成清单，行为确定。
 */
import { apparatusThumbOf } from "./apparatusThumbs.generated";

interface Group {
  key: string;
  label: string;
  types: string[];
}

/** 分类按「在实验室里它归哪个柜格」划，不按数据字段划。 */
const GROUPS: Group[] = [
  { key: "glass", label: "玻璃器皿", types: ["beaker", "flask", "test_tube", "graduated_cylinder", "burette", "pipette", "gas_jar", "funnel", "pneumatic_trough"] },
  { key: "support", label: "支架夹持", types: ["retort_stand", "stand", "clamp", "iron_ring", "tripod", "wire_gauze"] },
  { key: "seal", label: "连接密封", types: ["stopper", "glass_tube", "tube", "rubber_tubing", "glass_plate"] },
  { key: "heat", label: "加热", types: ["burner", "hot_plate"] },
  { key: "measure", label: "测量读数", types: ["balance", "thermometer", "ph_meter"] },
  { key: "tool", label: "工具耗材", types: ["spatula", "stirrer", "dropper", "filter_paper", "soap_bottle", "cleaning_cloth"] },
];

const OTHER: Group = { key: "other", label: "其他", types: [] };
  /** 每页 24 件：1600 px 宽下一行 12 格、两行铺满抽屉的可见高度（一页 12 件会让下半截空着） */
const PAGE_SIZE = 24;

function groupOf(type: string): string {
  for (const g of GROUPS) if (g.types.includes(type)) return g.key;
  return OTHER.key;
}

/** 卡片上的规格行：优先容量，其次外形尺寸——都是卡里真实存在的字段。 */
function specOf(ap: ApparatusOption): string {
  if (ap.capacity_mL) return `${ap.capacity_mL} mL`;
  const w = ap.render?.width_mm;
  const h = ap.render?.height_mm;
  if (w && h) return `${Math.round(w)}×${Math.round(h)} mm`;
  if (ap.physics?.neck_inner_mm) return `颈内径 ${ap.physics.neck_inner_mm} mm`;
  if (ap.heating?.power_W) return `${ap.heating.power_W} W`;
  return ap.names.en;
}

/** 检索：中文名 / 英文名 / id / 分类名，任一命中即可（大小写与空格不敏感）。 */
function matches(ap: ApparatusOption, q: string, groupKey: string): boolean {
  if (groupKey !== "all" && groupOf(ap.type) !== groupKey) return false;
  if (!q) return true;
  const hay = `${ap.names.zh} ${ap.names.en} ${ap.apparatus_id} ${ap.type} ${specOf(ap)}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((t) => hay.includes(t));
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function ApparatusDrawer({ open, onOpenChange }: Props) {
  const apparatus = useLab((s) => s.apparatus);
  const [q, setQ] = useState("");
  const [group, setGroup] = useState("all");
  const [page, setPage] = useState(0);
  const searchRef = useRef<HTMLInputElement | null>(null);

  /** 试剂瓶/广口瓶走试剂架，不属于器材柜。 */
  const pool = useMemo(
    () => apparatus.filter((a) => a.type !== "reagent_bottle" && a.type !== "reagent_jar"),
    [apparatus],
  );

  const list = useMemo(() => {
    const filtered = pool.filter((a) => matches(a, q, group));
    // 排序：先按分组顺序，再按中文名（稳定、可预期——翻页时不会跳来跳去）
    const order = new Map(GROUPS.map((g, i) => [g.key, i]));
    return filtered.sort((a, b) => {
      const ga = order.get(groupOf(a.type)) ?? 99;
      const gb = order.get(groupOf(b.type)) ?? 99;
      return ga !== gb ? ga - gb : a.names.zh.localeCompare(b.names.zh, "zh");
    });
  }, [pool, q, group]);

  const pageCount = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const slice = list.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);

  // 过滤条件变了就回第一页（否则会停在一个空页上）
  useEffect(() => { setPage(0); }, [q, group]);

  // 打开时聚焦搜索框——「翻页 + 检索」里检索是主路径
  useEffect(() => {
    if (open) window.setTimeout(() => searchRef.current?.focus(), 160);
  }, [open]);

  // 键盘：← → 翻页，Esc 收起（输入框里按 Esc 先清空）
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
      if (inInput) return;
      if (e.key === "ArrowLeft") setPage((p) => Math.max(0, p - 1));
      if (e.key === "ArrowRight") setPage((p) => Math.min(pageCount - 1, p + 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, q, pageCount, onOpenChange]);

  const pick = (ap: ApparatusOption) => {
    // 先收起抽屉再落件：抽屉盖着台面下沿，不收的话玩家看不见东西被放到哪
    onOpenChange(false);
    const st = useLab.getState();
    // 落台面中央（占用则就近找空位）——从柜里取件是「放到台面上」，
    // 不是「跟着鼠标走」：抽屉点击没有 pointerdown 手势，进 dragging 会卡住不动。
    st.placeFromShelf("apparatus", ap.apparatus_id, 0, 40);
    st.endDrag();
  };

  return (
    <section className={`cab ${open ? "cab--open" : ""}`} aria-label="器材柜">
      <button
        type="button"
        className="cab__handle"
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        title={open ? "收起器材柜（Esc）" : "拉开器材柜（从柜里取装置）"}
      >
        <span className="cab__grip" aria-hidden="true" />
        <span className="cab__label">器材柜</span>
        <span className="cab__count mono">{pool.length} 件</span>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
          className="cab__chev">
          <path d="M6 15l6-6 6 6" />
        </svg>
      </button>

      <div className="cab__body">
        <div className="cab__bar">
          <div className="cab__tabs" role="tablist" aria-label="器材分类">
            <button type="button" role="tab" aria-selected={group === "all"}
              className={`cab__tab ${group === "all" ? "is-on" : ""}`} onClick={() => setGroup("all")}>
              全部
            </button>
            {GROUPS.map((g) => {
              const n = pool.filter((a) => groupOf(a.type) === g.key).length;
              if (n === 0) return null;
              return (
                <button key={g.key} type="button" role="tab" aria-selected={group === g.key}
                  className={`cab__tab ${group === g.key ? "is-on" : ""}`} onClick={() => setGroup(g.key)}>
                  {g.label}<span className="cab__tab-n mono">{n}</span>
                </button>
              );
            })}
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
              placeholder="搜索器材名 / 编号 / 规格"
              aria-label="搜索器材"
            />
            {q && (
              <button type="button" className="cab__clear" onClick={() => setQ("")} aria-label="清空搜索">×</button>
            )}
          </div>
        </div>

        <div className="cab__grid" role="list">
          {slice.length === 0 && (
            <p className="cab__empty">
              没有匹配「{q}」的器材
              <button type="button" onClick={() => { setQ(""); setGroup("all"); }}>清空筛选</button>
            </p>
          )}
          {slice.map((ap) => {
            const src = apparatusThumbOf(ap.apparatus_id);
            const hazards = ap.physics?.thermal_shock_limit_K != null && ap.physics.thermal_shock_limit_K < 80;
            return (
              <button
                key={ap.apparatus_id}
                type="button"
                role="listitem"
                className={`cab__item ${hazards ? "is-fragile" : ""}`}
                onClick={() => pick(ap)}
                title={`${ap.names.zh} · ${ap.names.en}\n${specOf(ap)}${hazards ? "\n注意：钠钙玻璃，热震易裂" : ""}`}
              >
                <span className="cab__thumb">
                  {src
                    ? <img src={src} alt="" draggable={false} />
                    : <span className="cab__glyph" aria-hidden="true">{ap.names.zh.slice(0, 1)}</span>}
                </span>
                <span className="cab__name">{ap.names.zh}</span>
                <span className="cab__spec mono">{specOf(ap)}</span>
              </button>
            );
          })}
        </div>

        <div className="cab__foot">
          <button type="button" className="cab__pg" disabled={safePage === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))} aria-label="上一页">‹</button>
          <span className="cab__pgnum mono">{safePage + 1} / {pageCount}</span>
          <button type="button" className="cab__pg" disabled={safePage >= pageCount - 1}
            onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))} aria-label="下一页">›</button>
          <span className="cab__foot-hint">
            {list.length} 件 · 点一下取出，拖到台面落位 · ←/→ 翻页
          </span>
        </div>
      </div>
    </section>
  );
}
