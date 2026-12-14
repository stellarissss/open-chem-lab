/**
 * 台面刚体门禁（返修规格 T2 / T3 / T4）
 *
 * 只断言物理层能观测到的事实：有没有支撑、被撞是否位移、倾角是否越过 60°。
 * 化学账（洒出体积、扣溶质）在 `spillFrom` / `breakVessel` 里，由
 * `tests/device-physics/physics2d.test.mjs` 与 `tests/web-ui` 分别覆盖。
 *
 * 运行：packages/gateway/node_modules/.bin/tsx tests/bench-rigid/rigid.test.mjs
 */
import assert from "node:assert/strict";
import { Physics2D, initPhysics } from "../../packages/web-ui/src/scene/physics2d.ts";

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed += 1; };

await initPhysics();

const makeWorld = () => {
  const w = new Physics2D();
  w.ensureBench(780);
  w.ensureWalls(780);
  return w;
};

/** 步进到指定秒数（固定 1/120 s 子步，与运行时同一口径）。 */
const run = (w, seconds, onTick) => {
  const dt = 1 / 60;
  for (let t = 0; t < seconds; t += dt) {
    w.step(dt);
    onTick?.(t);
  }
};

/* ------------------------- T2：悬空必落、撤撑即落 ------------------------- */

{
  const w = makeWorld();
  // 下件：70×100；上件：60×60，底面正好压在下件顶面（upsertItem 的 y 是底面高度）
  w.upsertItem({ id: "lower", x_mm: 0, y_mm: 0, width_mm: 70, height_mm: 100, mass_kg: 0.2 });
  w.upsertItem({ id: "upper", x_mm: 0, y_mm: 100, width_mm: 60, height_mm: 60, mass_kg: 0.12 });
  run(w, 1.2);
  // pose() 返回的是内部对象（每帧原地更新），必须立刻取值，不能留引用
  const restY = w.pose("upper")?.y_mm ?? 0;
  ok(restY > 90, `上件靠下件站住（底面 y=${restY.toFixed(1)}，期望 ≈100）`);

  w.removeItem("lower");
  run(w, 0.5);
  const fellY = w.pose("upper")?.y_mm ?? restY;
  ok(fellY < restY - 3, `撤走支撑后 0.5 s 内开始下落（${restY.toFixed(1)} → ${fellY.toFixed(1)}）`);
  ok(fellY > -5, "下落受台面约束（没有穿地）");
}

/* --------------------------- T3：碰撞传冲量 --------------------------- */

{
  const w = makeWorld();
  w.upsertItem({ id: "target", x_mm: 0, y_mm: 0, width_mm: 60, height_mm: 100, mass_kg: 0.15, friction: 0.42 });
  w.upsertItem({ id: "hitter", x_mm: -170, y_mm: 0, width_mm: 60, height_mm: 60, mass_kg: 0.5 });
  const before = w.pose("target")?.x_mm ?? 0;
  // 3 m/s（世界单位是米）：0.9 m/s 会在台面摩擦下 0.2 s 内刹停，根本撞不到靶件，
  // 那样的「位移 0」是测试设置的问题，不是物理不传冲量
  w.items.get("hitter").body.setLinvel({ x: 3.0, y: 0 }, true);
  run(w, 1.0);
  const tx = w.pose("target")?.x_mm ?? 0;
  const hx = w.pose("hitter")?.x_mm ?? 0;
  const moved = tx - before;
  ok(moved >= 20, `被撞件位移 ≥ 20 mm（Δx=${moved.toFixed(1)}）`);
  ok(Math.abs(hx - tx) >= 56, `不穿透（中心距 ${Math.abs(hx - tx).toFixed(1)} ≥ 56，两件各宽 60）`);
}

/* ---------------------------- T4：会翻倒 ---------------------------- */

{
  const w = makeWorld();
  w.upsertItem({ id: "tall", x_mm: 0, y_mm: 6, width_mm: 20, height_mm: 200, mass_kg: 0.3, friction: 0.5 });
  // 先把它推到 34°（重心已越出 20 mm 的底面：100·sin34° ≈ 56 mm > 10 mm），再松手——
  // 「重心出界即倾倒」的直接判据，不依赖某个冲量刚好够大
  w.items.get("tall").body.setRotation(0.6, true);
  run(w, 2.0);
  const p = w.pose("tall");
  const deg = Math.abs(((p?.rot_rad ?? 0) * 180) / Math.PI) % 180;
  const tilt = deg > 90 ? 180 - deg : deg;
  ok(tilt > 60, `倾覆角 > 60°（实际 ${tilt.toFixed(1)}°）`);
}

/* ----------------------- 零漂移：静置 3 s 不动 ----------------------- */

{
  const w = makeWorld();
  w.upsertItem({ id: "idle", x_mm: 0, y_mm: 0, width_mm: 60, height_mm: 80, mass_kg: 0.2 });
  run(w, 1.0);
  const ax = w.pose("idle")?.x_mm ?? 0;
  const ay = w.pose("idle")?.y_mm ?? 0;
  run(w, 3.0);
  const bx = w.pose("idle")?.x_mm ?? 0;
  const by = w.pose("idle")?.y_mm ?? 0;
  ok(Math.abs(ax - bx) < 0.05 && Math.abs(ay - by) < 0.05,
    `静置 3 s 漂移 < 0.05 mm（Δx=${Math.abs(ax - bx).toFixed(3)} Δy=${Math.abs(ay - by).toFixed(3)}）`);
}

console.log(`rigid.test: ${passed} 项通过`);
