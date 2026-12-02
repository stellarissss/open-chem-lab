/**
 * physics2d 门禁：二维刚体世界的手感与守恒（spec-011 第 1 步验收）
 *
 * 这一批断言守的不是「cannon 能跑」，而是「跑出来的东西符合 04 §三 的观感约定」：
 * 碎片必须落台不穿地、必须停下来（否则帧率永远回不去）、必须在二维平面内、
 * 必须留在台面上（飞出画外等于没炸）。
 * 运行：packages/gateway/node_modules/.bin/tsx tests/device-physics/physics2d.test.mjs
 */
import assert from "node:assert/strict";
import {
  MAX_SUBSTEPS, PHYS_DT_S, Physics2D, polygonCentroid, prismFromPolygon,
} from "../../packages/web-ui/src/scene/physics2d.ts";
import {
  hash32, seededRandom, shardImpulse, shardLayout,
} from "../../packages/web-ui/src/devicePhysics.ts";

let pass = 0;
const check = (name, fn) => {
  try {
    fn();
    pass++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL ${name}\n       ${err.message}`);
    process.exitCode = 1;
  }
};

const run = (world, seconds) => {
  const n = Math.round(seconds / PHYS_DT_S);
  for (let i = 0; i < n; i++) world.step(PHYS_DT_S);
};

/** 一次真实爆裂：12 片按面积分配质量、带放射初速与自转、深度分层、台面 + 挡边。 */
const burst = (seed, opts = {}) => {
  const w = new Physics2D();
  const halfW = opts.halfWidthMm ?? 900;
  w.ensureBench(halfW);
  w.ensureWalls(halfW);
  const cells = shardLayout({ widthMm: 85, heightMm: 145, seed, count: 12 });
  const rnd = seededRandom(hash32(seed));
  const totalMassG = 95; // 250 mL 锥形瓶
  cells.forEach((c, i) => {
    const imp = shardImpulse({
      shard: c, centerMm: { x: 42.5, y: 70 }, severity: 0.7, originMm: { x: 42.5, y: 0 }, rnd,
    });
    const ctr = polygonCentroid(c.points);
    w.addShard(`s${i}`, c.points, { x: ctr.x, y: ctr.y }, {
      mass_kg: (totalMassG * c.areaFraction) / 1000,
      vx_mm_s: imp.vxMmS,
      vy_mm_s: imp.vyMmS,
      omega_rad_s: imp.omegaRadS,
      z_mm: -6 + i * 1.2,
      floorMm: 0,
    });
  });
  return { w, cells };
};

console.log("physics2d — 二维刚体世界（cannon-es）");

check("台面与挡边是静态体，不计入动态刚体", () => {
  const w = new Physics2D();
  w.ensureBench(900);
  w.ensureWalls(900);
  assert.equal(w.stats.bodies, 0, "静态体不该被算作动态刚体");
  assert.equal(w.has("bench"), true);
  assert.equal(w.has("wall_l"), true);
  assert.equal(w.has("wall_r"), true);
  w.dispose();
});

check("单碎片落台：不穿透、停在台面上方", () => {
  const w = new Physics2D();
  w.ensureBench(900);
  const cells = shardLayout({ widthMm: 85, heightMm: 145, seed: "burst-a", count: 10 });
  assert.ok(cells.length >= 6, `碎片数应 ≥6，实得 ${cells.length}`);
  const c = cells[0];
  const ctr = polygonCentroid(c.points);
  w.addShard("s0", c.points, { x: ctr.x, y: ctr.y }, { mass_kg: 0.02, vy_mm_s: 600, floorMm: 0 });
  run(w, 4);
  const p = w.pose("s0");
  assert.ok(p, "碎片应存在");
  assert.ok(p.y_mm > 0, `碎片不该穿过台面（y=${p.y_mm.toFixed(2)}）`);
  assert.ok(p.y_mm < 40, `碎片该躺在台面上（y=${p.y_mm.toFixed(2)}）`);
  w.dispose();
});

check("爆裂后 5 s 内全部碎片入睡（帧率回落的前提）", () => {
  for (const seed of ["a", "b", "c", "d"]) {
    const { w, cells } = burst(`sleep-${seed}`);
    let sleptAt = -1;
    for (let i = 0; i < Math.round(5 / PHYS_DT_S); i++) {
      w.step(PHYS_DT_S);
      if (sleptAt < 0 && w.stats.awake === 0) sleptAt = i * PHYS_DT_S;
    }
    assert.ok(sleptAt > 0, `种子 ${seed}：5 s 后仍有 ${w.stats.awake}/${cells.length} 片在动`);
    assert.ok(sleptAt < 4, `种子 ${seed}：入睡过慢（${sleptAt.toFixed(2)} s）`);
    w.dispose();
  }
});

check("入睡后再跑 2 s 零漂移（碎片不会慢慢爬走）", () => {
  const { w, cells } = burst("drift");
  run(w, 5);
  const before = cells.map((_, k) => ({ ...w.pose(`s${k}`) }));
  run(w, 2);
  const drift = cells.map((_, k) => Math.hypot(
    w.pose(`s${k}`).x_mm - before[k].x_mm, w.pose(`s${k}`).y_mm - before[k].y_mm,
  ));
  assert.ok(Math.max(...drift) < 0.5, `入睡后漂移 ${Math.max(...drift).toFixed(2)} mm`);
  w.dispose();
});

check("碎片留在台面范围内（挡边生效，不飞出画外）", () => {
  const { w, cells } = burst("walls", { halfWidthMm: 700 });
  run(w, 5);
  const xs = cells.map((_, k) => w.pose(`s${k}`).x_mm);
  for (const x of xs) assert.ok(Math.abs(x) < 700 + 60, `碎片飞到 ${x.toFixed(0)} mm，越出台面挡边`);
  w.dispose();
});

check("二维约束：z 位移与绕 x/y 角速度恒为零", () => {
  const { w, cells } = burst("planar");
  const bodies = w.world.bodies.filter((b) => b.mass > 0);
  const z0 = bodies.map((b) => b.position.z);
  for (let i = 0; i < 240; i++) w.step(PHYS_DT_S);
  assert.equal(bodies.length, 12);
  bodies.forEach((b, k) => {
    assert.ok(Math.abs(b.position.z - z0[k]) < 1e-9,
      `z 必须锁在初始深度层（第 ${k} 片从 ${z0[k]} 漂到 ${b.position.z}）`);
    assert.ok(Math.abs(b.velocity.z) < 1e-9, "z 速度必须为 0");
    assert.ok(Math.abs(b.angularVelocity.x) < 1e-9, "绕 x 轴角速度必须为 0");
    assert.ok(Math.abs(b.angularVelocity.y) < 1e-9, "绕 y 轴角速度必须为 0");
  });
  void cells;
  w.dispose();
});

check("质量守恒：碎片质量按面积分数分配，总和 = 器皿质量", () => {
  const cells = shardLayout({ widthMm: 85, heightMm: 145, seed: "mass", count: 12 });
  const sum = cells.reduce((s, c) => s + c.areaFraction, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9, `面积分数归一（实得 ${sum}）`);
  const totalG = cells.reduce((s, c) => s + (95 * c.areaFraction), 0);
  assert.ok(Math.abs(totalG - 95) < 1e-9, `质量守恒（实得 ${totalG.toFixed(6)} g）`);
});

check("塞飞：初速 1500 mm/s 竖直 → 抛物最高点 ≈ v²/2g", () => {
  const w = new Physics2D();
  w.ensureBench(900);
  w.addBoxBody("stopper", { w: 24, h: 28, d: 24 }, { x: 0, y: 60 }, {
    mass_kg: 0.010, vy_mm_s: 1500, omega_rad_s: 5, material: "rubber",
  });
  let peak = -Infinity;
  for (let i = 0; i < 60; i++) {
    w.step(PHYS_DT_S);
    peak = Math.max(peak, w.pose("stopper").y_mm);
  }
  const expected = 60 + (1500 * 1500) / (2 * 9810);
  assert.ok(Math.abs(peak - expected) < expected * 0.05,
    `最高点应≈${expected.toFixed(0)} mm，实得 ${peak.toFixed(0)} mm`);
  run(w, 4);
  const p = w.pose("stopper");
  assert.ok(p.y_mm > 0 && p.y_mm < 40, `塞子该落在台面上（y=${p.y_mm.toFixed(1)}）`);
  w.dispose();
});

check("累加器：单帧最多补 4 步，掉帧不无限追赶", () => {
  const w = new Physics2D();
  w.ensureBench(900);
  w.addBoxBody("x", { w: 10, h: 10 }, { x: 0, y: 100 }, { mass_kg: 0.01 });
  w.step(1.0); // 一秒钟的巨大 dt
  assert.equal(w.stats.substeps, MAX_SUBSTEPS);
  const y = w.pose("x").y_mm;
  assert.ok(y > 0 && y < 100, `y 应在合法区间（实得 ${y.toFixed(1)}）`);
  w.dispose();
});

check("物理时间准确性：1 s 的 dt 累加后 ≈ 1 s 的自由落体位移", () => {
  const g = 9810; // mm/s²
  const w = new Physics2D();
  // 不放台面：自由落体要落满 1 s（4.9 m），台面会提前接住它
  w.addBoxBody("f", { w: 8, h: 8, d: 8 }, { x: 0, y: 20000 }, { mass_kg: 0.01, sleep: false });
  for (let i = 0; i < 60; i++) w.step(1 / 60); // 分 60 帧喂 1 s
  const dropped = 20000 - w.pose("f").y_mm;
  const expected = 0.5 * g;
  assert.ok(Math.abs(dropped - expected) < expected * 0.05,
    `1 s 应落 ${expected.toFixed(0)} mm，实得 ${dropped.toFixed(0)} mm`);
  w.dispose();
});

check("凸包构造：Voronoi 单元每个都能建出合法三棱柱", () => {
  for (const count of [6, 10, 16]) {
    const cells = shardLayout({ widthMm: 85, heightMm: 145, seed: `prism-${count}`, count });
    for (const c of cells) {
      const poly = prismFromPolygon(c.points, 2.2);
      assert.ok(poly.vertices.length >= 6, "三棱柱至少 6 个顶点");
      assert.equal(poly.faces.length, c.points.length + 2);
      for (const n of poly.faceNormals) {
        assert.ok(Math.abs(n.length() - 1) < 1e-6, "面法线必须归一");
      }
    }
  }
});

check("质心归零：刚体原点落在外形质心上（碎片不会绕角落转）", () => {
  const cells = shardLayout({ widthMm: 85, heightMm: 145, seed: "centroid", count: 9 });
  for (const c of cells) {
    const ctr = polygonCentroid(c.points);
    const poly = prismFromPolygon(c.points, 2.2);
    // 顶点相对质心的均值必须为 0（原点 = 质心才能让转动惯量对得上观感）
    const mx = poly.vertices.reduce((s, v) => s + v.x, 0) / poly.vertices.length;
    const my = poly.vertices.reduce((s, v) => s + v.y, 0) / poly.vertices.length;
    assert.ok(Math.abs(mx) < 1e-9 && Math.abs(my) < 1e-9, "顶点均值应为 0");
    void ctr;
  }
});

check("清理：remove/clear 后世界干净，台面默认保留", () => {
  const w = new Physics2D();
  w.ensureBench(900);
  w.addBoxBody("a", { w: 10, h: 10 }, { x: 0, y: 50 }, { mass_kg: 0.01 });
  w.addBoxBody("b", { w: 10, h: 10 }, { x: 10, y: 50 }, { mass_kg: 0.01 });
  assert.equal(w.stats.bodies, 2);
  w.remove("a");
  assert.equal(w.stats.bodies, 1);
  w.clear();
  assert.equal(w.stats.bodies, 0);
  assert.equal(w.has("bench"), true, "台面默认保留");
  w.dispose();
});

if (process.exitCode) {
  console.error(`\nphysics2d — 有断言失败（通过 ${pass} 项）`);
} else {
  console.log(`\nphysics2d — ${pass} 项断言全绿`);
}
