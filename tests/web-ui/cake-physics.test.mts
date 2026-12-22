/**
 * 滤饼纯函数门禁（spec-018，验收 #1/#2）。
 * 每条断言都能失败；用 tsx 跑，与前端同源实现。
 */
import assert from "node:assert/strict";
import {
  cakeThicknessMm, wetFraction, wetCakeColor, colorLiteral, FUNNEL_CONE_AREA_MM2,
  cakeDrainageTimeS, thicknessHoldUpFactor, CAKE_DRAIN_OBS_S, CAKE_RETENTION_GAIN,
} from "../../packages/web-ui/src/cakePhysics.ts";

let passed = 0;
const ok = (cond: boolean, msg: string) => { assert.ok(cond, msg); passed++; };

// #1 厚度：12.6 g 饼（ρ_bulk≈0.55×晶体密度；取常见晶体 2.3→ρ_bulk≈1.27）在 φ60 漏斗
// A_cone=5655 mm²。h = (12.6/ρ_bulk)*1000/A_cone。几何实测对比：手算量级应 mm。
const rhoBulk = 1.27;
const h = cakeThicknessMm(12.6, rhoBulk);
const expected = (12.6 / rhoBulk) * 1000 / FUNNEL_CONE_AREA_MM2;
ok(Math.abs(h - expected) < 1e-9, `厚度公式正确 h=${h.toFixed(3)}mm`);
ok(h > 1 && h < 3, `12.6g 饼厚度量级合理 ${h.toFixed(2)}mm（1–3mm）`);
// 换成杯底圆面积（π·30²=2827）会得到 2 倍厚——这正是验收 #1 要抓住的错误
const hWrong = (12.6 / rhoBulk) * 1000 / (Math.PI * 30 * 30);
ok(hWrong / h > 1.9, `误用杯底面积会差 >2 倍（${(hWrong / h).toFixed(2)}×），锥面口径被钉住`);

// #2 湿干两态色差 + 换母液湿色变、干色不变
const dry = "#b05a2a";            // 铁锈色干饼
const motherBlue = "#2f6fb5";     // 蓝染料母液
const motherRed = "#b02020";      // 红染料母液
const w = wetFraction(2.0, 12.6, rhoBulk); // 2 mL 持液
ok(w > 0 && w < 1, `持液权重 0<w<1（w=${w.toFixed(3)}）`);
const wetBlue = wetCakeColor(dry, motherBlue, w)!;
const wetRed = wetCakeColor(dry, motherRed, w)!;
const rgb = (s: string) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
const deltaE = (a: string, b: string) => {
  const [r1, g1, b1] = rgb(a), [r2, g2, b2] = rgb(b);
  return Math.sqrt((r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2);
};
ok(deltaE(wetBlue, dry) > 3, `湿/干色差 ΔE=${deltaE(wetBlue, dry).toFixed(1)}>3`);
ok(wetBlue !== wetRed, `换母液湿饼色改变（${wetBlue} vs ${wetRed}）`);
ok(wetCakeColor(dry, motherBlue, 0) === dry, "干饼（w=0）回固相本色，不受母液影响");
ok(wetCakeColor(dry, null, w) === dry, "无色母液不染饼（无色不造色）");
ok(colorLiteral("蓝色") === null && colorLiteral("#2f6fb5") === "#2f6fb5", "描述色名按无色、色值字面量保留");

// P2-6 厚度相关排液动力学：排液特征时间随饼厚线性增 → 残余持液因子随厚度单调增 → 湿分权重随厚度变
const d32 = 0.2; // SiO2 卡 d32 mm
const tThin = cakeDrainageTimeS(0.06, d32);
const tThick = cakeDrainageTimeS(0.129, d32);
ok(tThin > 0 && tThick > tThin * 1.9, `排液特征时间 τ∝H（τ=${tThin.toFixed(3)}s → ${tThick.toFixed(3)}s）`);
const fThin = thicknessHoldUpFactor(0.06, d32);
const fThick = thicknessHoldUpFactor(0.129, d32);
ok(fThin >= 1 && fThin < fThick && fThick <= 1 + CAKE_RETENTION_GAIN + 1e-12,
  `持液因子随厚度单调增且封顶（${fThin.toFixed(3)} → ${fThick.toFixed(3)}）`);
ok(thicknessHoldUpFactor(0, d32) === 1 && thicknessHoldUpFactor(0.1, 0) === 1, "无效输入退化为基线 1");
const wThin = wetFraction(0.474 * 1.2 * fThin, 0.474, 1.4);
const wThick = wetFraction(1.018 * 1.2 * fThick, 1.018, 1.4);
ok(wThick > wThin + 0.005, `厚饼湿分权重高于薄饼（w ${wThin.toFixed(3)} → ${wThick.toFixed(3)}，不再恒为 0.627）`);
ok(cakeDrainageTimeS(0.1, d32) > 0 && CAKE_DRAIN_OBS_S > 0, "排液观察窗与达西时间同量纲");

console.log(`cake-physics: ${passed} 项断言全绿`);
