"""solver-worker HTTP 端点（spec-003 起，内部函数 + 轻量本地 HTTP）。

用标准库 http.server，零新增依赖；由 gateway 经 SOLVER_URL 调用，web-ui 不直连。
绑定地址由 --host / HOST 决定：本地默认 127.0.0.1，容器编排设 0.0.0.0 供跨容器可达。

端点：
    GET  /health                 → {"status":"ok","service":"solver-worker"}
    POST /solve                  → st.solution_speciation.v1
    POST /solve/phenomena        → [st.phenomenon.v1]
    POST /solve/heat             → 错误操作后果（浓酸入水放热）
    POST /solve/thermal          → spec-009 热演化 tick（牛顿冷却/沸点/蒸发/温度入求解）
    POST /solve/bench-snapshot   → st.bench_snapshot.v1（台面快照汇编投影，数值零加工）
    GET  /optics/flame-colors    → 元素 → 焰色 rgb（发射谱线经 CIE 管线算出）
"""
from __future__ import annotations

import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from . import bench_snapshot, colorimetry, phenomena, solver, thermal

# 服务版本与全仓 package.json 对齐（0.1.0）；可由环境覆盖，供缓存键与排障核对。
SERVICE_VERSION = os.environ.get("SERVICE_VERSION", "0.1.0")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args: Any) -> None:
        pass  # 静默，避免心跳式日志

    def _send(self, status: int, payload: Any) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", 0))
        if not length:
            return {}
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/health":
            db = solver.database_info()
            self._send(200, {
                "status": "ok",
                "service": "solver-worker",
                "version": SERVICE_VERSION,
                # 014：热力学库指纹。gateway 把它拼进求解缓存键——
                # 改了 overlay 却没换 db_ver，会命中旧缓存（表现为「卡改了、结果不变」）。
                "database": {
                    "baseline": db["baseline"],
                    "overlay_version": db["overlay_version"],
                    "db_ver": db["db_ver"],
                },
            })
        elif self.path == "/optics/flame-colors":
            # 焰色与溶液色共用同一份 CMFS/D65/sRGB 路径，只是输入换成发射谱线。
            # 元素缺失 = 该元素没有谱线数据 → 前端不点焰（不拿近似 hex 顶上）。
            if not colorimetry.available():
                self._send(503, {"elements": {}, "error": "colour-science unavailable"})
                return
            db = colorimetry.load_flame_lines()
            out = {}
            for sym in db["elements"]:
                color = colorimetry.emission_color([sym], db=db)
                if color:
                    out[sym] = {"rgb": color["rgb"], "xy": color["xy"]}
            self._send(200, {
                "flame_lines_version": db["version"],
                "elements": out,
            })
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        try:
            payload = self._read_json()
        except json.JSONDecodeError:
            self._send(400, {"error": "invalid json"})
            return
        try:
            if self.path == "/solve":
                result = solver.solve(payload)
                self._send(200, result)
            elif self.path == "/solve/phenomena":
                spec = solver.solve(payload)
                # 015：溶液体色需要光程（= 当前液层高度 mm）。不给就不出颜色。
                directives = phenomena.derive(
                    spec, payload.get("timestamp_ms", 0),
                    path_mm=payload.get("path_mm"),
                    substances=payload.get("substances"),
                    stir=payload.get("stir"))
                self._send(200, directives)
            elif self.path == "/solve/heat":
                heat = solver.solve_heat(
                    payload.get("compound_ids", []),
                    substances=payload.get("substances"),
                    addition_order=payload.get("addition_order", "acid_into_water"),
                )
                # 错误操作后果的现象指令随热结果一并返回（spec-005 飞溅链路）：
                # splash 由加入顺序派生、temperature_change 由温升派生。
                heat["directives"] = phenomena.heat_directives(
                    heat, container_id=payload.get("container_id", "heat-beaker"),
                    timestamp_ms=payload.get("timestamp_ms", 0))
                self._send(200, heat)
            elif self.path == "/solve/thermal":
                # spec-009 热演化 tick：牛顿加热/冷却 + 沸腾蒸发 + 温度入求解。
                settled = thermal.thermal_settle(
                    container_id=payload.get("container_id", "thermal-beaker"),
                    substances=payload.get("substances", []),
                    temperature_K=float(payload.get("temperature_K", 298.15)),
                    power_W=float(payload.get("power_W", 0.0)),
                    dt_s=float(payload.get("dt_s", 0.0)),
                    exposed_area_m2=float(payload.get("exposed_area_m2", 0.01)),
                    env_temperature_K=float(payload.get("env_temperature_K", 298.15)),
                    pressure_mmHg=float(payload.get("pressure_mmHg", 760.0)),
                    heat_loss_W_per_m2K=payload.get("heat_loss_W_per_m2K"),
                    timestamp_ms=int(payload.get("timestamp_ms", 0)),
                    # 溶解/结晶热（正=放热）：由前端按焦耳数搬运，换算成温度在这里做
                    extra_heat_J=float(payload.get("extra_heat_J", 0.0)),
                    # 016：干固体也要能升温（否则相变永远不发生）
                    solids_mass_g=float(payload.get("solids_mass_g", 0.0)),
                    # 016 返修：相变潜热平台（固体的熔点与潜热）与液相线封顶
                    phases=payload.get("phases") or None,
                    max_temperature_K=(float(payload["max_temperature_K"])
                                       if payload.get("max_temperature_K") is not None else None),
                    # 016 补章：连片凝固（φ/凝胶）切换有效换热，凝固后降温更慢
                    slurry=payload.get("slurry") or None,
                    solid_cp_J_per_gK=float(payload.get("solid_cp_J_per_gK", 0.8)),
                    # 光程跟着体积一起变：热蒸发改变液层高度，颜色必须同步
                    path_mm=payload.get("path_mm"),
                )
                self._send(200, settled)
            elif self.path == "/solve/gas":
                # spec-011 气相平衡：碳酸盐加酸后，CO2 分压与气相摩尔由气液平衡给出。
                self._send(200, solver.solve_gas(payload))
            elif self.path == "/solve/bench-snapshot":
                # spec-010：台面快照只汇编前端上传的台面状态 + 求解出口原值，不改化学口径。
                built = bench_snapshot.build_bench_snapshot(payload)
                self._send(200, built)
            else:
                self._send(404, {"error": "not found"})
        except Exception as exc:  # 诚实降级，不把内部异常当科学结论
            self._send(500, {"outcome": "degraded", "reason": str(exc)})


def warmup() -> None:
    """启动预热色度管线（018 P2-5）：首次 `import colour-science` + CIE 匹配函数
    初始化在冷机可超过 gateway 的请求超时，导致 `/optics/flame-colors` 首请求 503。
    后台线程预跑一次与请求完全相同的计算（元素 → 发射色），不改变任何数值。"""
    try:
        if not colorimetry.available():
            return
        db = colorimetry.load_flame_lines()
        for sym in db.get("elements", {}):
            colorimetry.emission_color([sym], db=db)
        colorimetry.load_spectra()
    except Exception:  # noqa: BLE001 - 预热失败不阻塞服务，请求路径仍如实报错
        pass


def serve(host: str | None = None, port: int = 8765) -> None:
    host = host or os.environ.get("HOST", "127.0.0.1")
    server = ThreadingHTTPServer((host, port), Handler)
    threading.Thread(target=warmup, name="solver-warmup", daemon=True).start()
    print(f"[solver-worker] HTTP listening on http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
