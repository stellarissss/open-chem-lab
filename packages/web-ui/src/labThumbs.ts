/**
 * labThumbs.ts — 缩略图的唯一来源（04 §六）
 *
 * 缩略图不是「前端画的小图标」，而是 `@itkdm/open-lab-components`（MIT）里
 * 对应器皿的 HTML/CSS 片段原样渲染：同一件器材在主视图是 3D、在柜里是组件图，
 * 两处的器型与配色口径必须一致，否则玩家会以为柜里拿出来的不是同一件东西。
 *
 * 实现选择：**运行时 iframe + srcdoc**。组件靠内联脚本按 `data-props` 画液面/
 * 刻度/固体堆（纯 HTML 注入不会执行脚本），iframe 是唯一既能隔离组件样式、
 * 又能让脚本正常跑、还能按每瓶真实液位与颜色参数化的做法。
 * 只在可见页渲染（最多 18 张），收起时整棵子树卸载。
 */
import bottleHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.narrow-mouth-bottle.basic.html?raw";
import wideBottleHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.wide-mouth-bottle.basic.html?raw";
import beakerHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.beaker.graduated.basic.html?raw";
import burnerHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.bunsen-burner.basic.html?raw";
import cylinderHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.graduated-cylinder.basic.html?raw";
import flaskHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.erlenmeyer-flask.basic.html?raw";
import roundFlaskHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.round-bottom-flask.basic.html?raw";
import testTubeHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.test-tube.basic.html?raw";
import gasJarHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.gas-jar.basic.html?raw";
import funnelHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.funnel.basic.html?raw";
import evapDishHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.evaporating-dish.basic.html?raw";
import dropperHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.dropper.basic.html?raw";
import spatulaHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.spatula.basic.html?raw";
import glassRodHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.glass-rod.basic.html?raw";
import standHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.stand.basic.html?raw";
import tripodHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.tripod.basic.html?raw";
import wireGauzeHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.wire-gauze.basic.html?raw";
import washBottleHtml from "@itkdm/open-lab-components/components/chemistry/labware/chem.labware.wash-bottle.basic.html?raw";

/** 器材 id → 组件 HTML。没有对应组件的件回落到现有 CC0 线稿（`apparatusThumbs.generated`）。 */
export const APPARATUS_COMPONENTS: Record<string, string> = {
  beaker_250ml: beakerHtml,
  bunsen_burner: burnerHtml,
  graduated_cylinder_100ml: cylinderHtml,
  flask_250ml: flaskHtml,
  round_bottom_flask_250ml: roundFlaskHtml,
  test_tube: testTubeHtml,
  gas_jar_250ml: gasJarHtml,
  funnel_60mm: funnelHtml,
  evaporating_dish_90mm: evapDishHtml,
  dropper: dropperHtml,
  spatula: spatulaHtml,
  stirring_rod: glassRodHtml,
  retort_stand: standHtml,
  tripod_stand: tripodHtml,
  wire_gauze: wireGauzeHtml,
  soap_bottle: washBottleHtml,
  // 广口/细口瓶不是「器材」：试剂卡片由瓶型参数化（见 reagentDoc）
};

/** 液体色为空时**不伪造溶质色**（04 §5.3：无色物种 ε≡0，颜色只能来自吸收）。 */
export const TRANSPARENT = "rgba(255,255,255,0)";

/**
 * 无色溶液仍然有液面：玻璃折射 + 弯月面会给一点点冷灰高光。
 * 这不是给物种编色 —— B − R = 3（≤ 5，门禁 `thumb-coverage` 的判据），
 * 世界层瓶内液体用同一个值，两处口径一致。
 */
export const CLEAR_LIQUID = "#e4e8e7";

/**
 * 事实层的 `solution_color` 是混合口径：既有 `#2f6fb5`，也有「无色」「蓝绿色」这类
 * **给人看的描述**。后者不是 CSS 颜色字面量，直接塞进 `--cmp-liquid` 会被浏览器丢弃，
 * 组件随即回落到自带的深色液体 —— 浓硫酸于是渲染成一只墨水瓶。
 *
 * 只接受真正的颜色字面量；描述性文字一律按「无色」处理（透明），与世界层的
 * 「统一近无色玻璃感」保持同一口径（04 §六：两处配色口径必须一致）。
 */
export function cssColorOf(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  return /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\()/i.test(s) ? s : null;
}

const CAP_BY_CATEGORY: Record<string, string> = {
  acid: "#c0392b",
  base: "#2f6b7f",
  salt: "#8a8272",
  indicator: "#7a4f9e",
  solvent: "#2f6b4f",
};

export function capColorOf(category: string): string {
  return CAP_BY_CATEGORY[category] ?? "#8a8272";
}

/** 把 `data-props` 注入组件根节点：组件脚本只认这个属性（纯 CSS var 不够）。 */
function withProps(html: string, props: Record<string, unknown>): string {
  const json = JSON.stringify(props).replace(/'/g, "&apos;");
  return html.replace(/<div class="cmp"/, `<div class="cmp" data-props='${json}'`);
}

interface DocOptions {
  /** 组件根高度（px）。卡片缩略图区 72 px，按规格用满 72。 */
  size?: number;
  vars?: Record<string, string>;
  props?: Record<string, unknown>;
}

/** 组装 iframe srcdoc：透明底、居中、组件尺寸固定，禁止滚动条。 */
export function componentDoc(html: string, opts: DocOptions = {}): string {
  const size = opts.size ?? 72;
  const vars = Object.entries({ "--cmp-size": `${size}px`, ...(opts.vars ?? {}) })
    .map(([k, v]) => `${k}:${v}`).join(";");
  const body = opts.props ? withProps(html, opts.props) : html;
  return `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden}
body{display:flex;align-items:center;justify-content:center}
:root{${vars}}
/* 组件按 size 等比绘制；宽扁件（石棉网、三脚架）靠 max-width 收住，
   svg 默认 preserveAspectRatio=meet，只会留白，不会压扁。 */
.cmp{max-height:100%;max-width:calc(100vw - 6px)}
</style>${body}`;
}

/** 细口瓶（溶液试剂）：液位 = 实际体积 / 容量，颜色只来自事实层。 */
export function reagentDoc(opts: {
  capacityMl: number;
  volumeMl: number;
  /** `presentation.solution_color`；非色值/空 = 无色 → 透明，不伪造 */
  color: string | null;
  category: string;
  size?: number;
}): string {
  const level = opts.capacityMl > 0 ? Math.max(0, Math.min(0.9, opts.volumeMl / opts.capacityMl)) : 0;
  return componentDoc(bottleHtml, {
    size: opts.size ?? 72,
    vars: {
      "--cmp-liquid": cssColorOf(opts.color) ?? CLEAR_LIQUID,
      "--cmp-cap": capColorOf(opts.category),
      "--cmp-stroke": "#35586a",
      "--cmp-stroke-width": "1.8",
      "--cmp-glow": "0",
    },
    props: { liquidLevel: level, showCap: true },
  });
}

/** 广口瓶（固体试剂）：固体堆固定 0.35，颜色来自 `solid.color`。 */
export function solidDoc(opts: { color: string; size?: number }): string {
  return componentDoc(wideBottleHtml, {
    size: opts.size ?? 72,
    vars: {
      // 固体粉末默认就是白/灰；只有事实层给了色值才上色（不按物种编色）
      "--cmp-solid": cssColorOf(opts.color) ?? "#e4e1d8",
      "--cmp-cap": capColorOf("salt"),
      "--cmp-stroke": "#35586a",
      "--cmp-stroke-width": "1.8",
      "--cmp-glow": "0",
    },
    props: { solidLevel: 0.35, showCap: true },
  });
}

/** 器材：对应组件默认参数，线宽 1.8、glow 0（04 §3.12）。 */
export function apparatusDoc(apparatusId: string, size = 72): string | null {
  const html = APPARATUS_COMPONENTS[apparatusId];
  if (!html) return null;
  return componentDoc(html, {
    size,
    vars: { "--cmp-stroke-width": "1.8", "--cmp-glow": "0" },
    props: { liquidLevel: 0 },
  });
}
