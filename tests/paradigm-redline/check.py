#!/usr/bin/env python3
"""范式红线门禁（008 + 009 + 010）：静态扫描 web-ui，禁止旧演示层与写死演化以任何形式复活。

红线依据 01 §7.1 / §一：禁预设配比、预设反应单元、实验会话、按钮化操作、
写死数值冒充操作；一切以物质为本体、手动操作、实时求解。009 起追加：禁前端
本地写死升温/预计算温度轴（温度必须来自求解）。本门禁把「范式偏移」从文档约定
变成机器判定——任何 Agent 想加回预设按钮/体积滑条/时间轴/报告入口/写死升温，
都会在这里红灯。

判定规则（正向即通过）：
1. web-ui/src 不含旧演示层标识：PRESETS / solveHeat / 错误操作两按钮 /
   loadTimeline / /api/v1/timeline / generateReport / Report 组件 / Timeline 组件 /
   REAGENTS 硬编码表 / 加入顺序下拉 / 体积滑条。
2. 不含求解库直连或硬编码求解端口（沿用 spec-007 静态护栏）。
3. 不含写死的本地温度演化：温度只能来自 /bench/thermal 求解响应，禁止前端
   对 temperature_K 做本地算术递增（009 范式红线）。
4. 正向存在新范式标识：临近交互范式、倾角物理、container_state 定向订阅、
   ruleset catalog 取数、热演化端点与临近加热范式（009）、Tate 逐滴与
   Noyes–Whitney 溶解演化（010）。
5. 010 追加红线：禁「目标浓度/目标 pH」输入、禁预设配比/一键配液、
   禁前端写死溶解度表、禁写死滴体积与勺量——这四者都会让「操作产生数值」
   退回「填表得到数值」，是比按钮化更隐蔽的范式偏移。

用法：python3 tests/paradigm-redline/check.py [repo_root]
依赖：仅标准库。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

errors: list[str] = []
notes: list[str] = []


def fail(msg: str) -> None:
    errors.append(msg)
    print(f"[paradigm-redline] FAIL {msg}", file=sys.stderr)


def find_root(start: Path) -> Path:
    for candidate in [start, *start.parents]:
        if (candidate / "AGENTS.md").is_file() and (candidate / "packages").is_dir():
            return candidate
    return start


# 旧演示层标识：正则 → 说明。命中任一即范式回潮。
FORBIDDEN = [
    (r"\bPRESETS\b", "预设配比下拉"),
    (r"\bsolveHeat\b", "写死热参数按钮"),
    (r"\bloadTimeline\b|\bSpeciationTimeline\b|/api/v1/timeline", "预置时间轴回放"),
    (r"\bgenerateReport\b|/api/v1/report|from\s+[\"']./Report[\"']", "实验报告入口"),
    (r"\bREAGENTS\b", "硬编码药品架"),
    (r"\bselectedVolume_L\b|取用体积|type=[\"']range[\"'][^>]*体积", "体积滑条"),
    (r"\badditionOrder\b|加入顺序", "二选一顺序下拉"),
    (r"\b水入浓酸\b|\b浓酸入水\b", "错误操作演示按钮"),
    (r"8765|localhost:\d{4}|127\.0\.0\.1:\d{4}", "硬编码求解端口"),
    (r"from\s+[\"']st_solver_worker|import\s+phreeqpython", "web-ui 直连求解库"),
    # 009：前端禁止本地写死升温（温度必须来自 /bench/thermal 求解响应）
    (r"temperature_K\s*\+=|temperature_K\s*=\s*[^;]*temperature_K\s*\+|temperature_K\s*-\s*\d+\s*\*\s*dt\b", "前端写死本地温度递增"),
    (r"预计算温度|presetTemperature|temperaturePreset|温度\s*=\s*\d+\s*\+\s*\d+\s*\*\s*t\b", "预计算温度轴"),
    # 010：禁「目标浓度/目标 pH」输入框——浓度必须是称量+配液算出来的结果，不是用户填的期望值
    (r"targetConcentration|target_concentration|desiredPh|desired_pH|targetPh\b|目标浓度|目标\s*pH|配液到\s*\d", "目标浓度/目标 pH 输入"),
    # 010：禁预设配比（配方一键生成溶液）
    (r"presetMixture|presetRecipe|recipe_id|配方表|一键配液|预设配液", "预设配比/一键配液"),
    # 010：禁前端写死溶解度（溶解度只能来自 compound 卡曲线，经 solubilityAt 插值）
    (r"SOLUBILITY_TABLE|solubilityTable|溶解度表\s*[:=]|\bg_per_100g\s*:", "前端写死溶解度表"),
    # 010：禁写死单滴体积/勺量（必须由 Tate 定律/堆密度算出）
    (r"DROP_VOLUME_ML\s*=|dropVolumeMl\s*=\s*0\.0[0-9]|勺量\s*[:=]\s*0\.", "写死滴体积/勺量"),
    # 011：禁「一键集气」——集气必须是「接管 → 插水 → 产气 → 顶水」的因果链，
    #      给它一个按钮等于把实验变成播放动画。
    (r"collectGas\s*\(|autoCollect|一键集气|开始集气|collect_gas\s*\(|startCollection", "一键集气按钮"),
    # 011：禁写死气体纯度（纯度只能是累计进账的摩尔分数，不许出现常量 0.95/0.99）
    (r"purity\s*[:=]\s*0\.[0-9]+|GAS_PURITY\s*=|PURITY_CONST", "写死气体纯度"),
    # 011：禁「一键验满结论」——验满必须靠把燃着的木条伸进瓶口这一步操作
    (r"verifyGas\s*\(|checkFull\s*\(|一键验满|验满按钮", "一键验满按钮"),
]

# 新范式正向标识：至少各出现一处（防止空实现蒙混）。
REQUIRED = [
    (r"nearby-action|detectNearby|临近交互", "临近交互范式"),
    (r"tiltFromPointer|criticalAngleDeg|flowRate|倾角", "倾角倾倒物理"),
    (r"container_state", "容器状态定向订阅"),
    (r"/api/v1/bench/catalog", "ruleset 驱动的目录取数"),
    (r"rotate\(.*rotation|rotate\(.*tilt|liquidCounterRotation", "液面水平反向旋转"),
    (r"/api/v1/bench/thermal|tickHeat", "热演化求解接入（009 温度来自求解）"),
    (r"detectHeatingNearby|nearby-action--heat", "临近加热范式（009 本生灯）"),
    (r"temperatureHistory", "温度演化历史（求解点、非预计算）"),
    (r"tateDropVolumeMl", "逐滴体积来自 Tate 定律（010）"),
    (r"dropperStart|dropperTick", "滴管两步：先吸后滴（010）"),
    (r"dissolveStep|dissolveTick", "溶解演化 Noyes–Whitney（010）"),
    (r"spoonMassG|bulk_density_g_ml", "药匙取粉 = 勺容×堆密度×填充率（010）"),
    (r"balanceReadingOf|tareBalance", "称量读数与去皮（010）"),
    (r"collectedGasPurity", "集气纯度 = 累计摩尔分数（011 排水法口径）"),
    (r"hydrostaticBackPressurePa|backPressurePa", "管口水封背压 ρgh（011）"),
    (r"detectSubmergeNearby|nearby-action--submerge", "倒扣入水的临近交互（011）"),
    (r"\"back_suck\"|'back_suck'", "倒吸判据（011 负压超过水柱）"),
]


def main() -> int:
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else find_root(Path(__file__).resolve().parent)
    ui_src = root / "packages" / "web-ui" / "src"
    if not ui_src.is_dir():
        fail(f"缺失 {ui_src.relative_to(root)}")
        return 1

    texts: list[tuple[Path, str]] = []
    for p in sorted(ui_src.rglob("*")):
        if p.is_file() and p.suffix in {".ts", ".tsx", ".js", ".jsx"}:
            texts.append((p, p.read_text(encoding="utf-8", errors="ignore")))
    if not texts:
        fail("web-ui/src 无源码文件")
        return 1

    for path, text in texts:
        rel = path.relative_to(root)
        for pattern, label in FORBIDDEN:
            if re.search(pattern, text):
                fail(f"{rel} 命中范式红线：{label}（正则 {pattern}）")

    whole = "\n".join(t for _, t in texts)
    for pattern, label in REQUIRED:
        if not re.search(pattern, whole):
            fail(f"缺少新范式正向标识：{label}（正则 {pattern}）")

    if errors:
        print(f"[paradigm-redline] 失败 {len(errors)} 项", file=sys.stderr)
        return 1
    print(f"[paradigm-redline] 通过：扫描 {len(texts)} 个前端源码，无旧演示层残留，新范式标识齐备")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
