#!/usr/bin/env python3
"""文档检索工具的回归测试（门禁自己也要被门禁）。

跑法：python3 tests/docs/test_docs_query.py
依赖：仅标准库。会真实调用 tools/docs-query.py（子进程），不是模拟。
"""
from __future__ import annotations

import importlib.util
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TOOL = ROOT / "tools" / "docs-query.py"

passed = 0
failed: list[str] = []


def ok(name: str, cond: bool, detail: str = "") -> None:
    global passed
    if cond:
        passed += 1
    else:
        failed.append(f"{name} {detail}".strip())


def run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(TOOL), *args], capture_output=True, text=True, cwd=ROOT)


# 1) 全仓索引完整性应为绿
r = run("check")
ok("check 通过", r.returncode == 0, r.stderr.strip()[:300])

# 2) 命中已知裁决：文石 → D-014-03
r = run("find", "文石")
ok("find 文石 命中多晶裁决", r.returncode == 0 and "D-014-03" in r.stdout, r.stdout[:200])

# 3) 零命中必须报错（不给"差不多"的机会）
r = run("find", "量子隧穿效应")
ok("find 零命中非零退出", r.returncode == 1, f"rc={r.returncode}")
ok("find 零命中给出指引", "没有授权" in r.stdout or "无授权" in r.stdout, r.stdout[:200])

# 4) 索引新鲜度：README 由决策文件派生，且重复生成不再变化（幂等）
#    严格「与 HEAD 一致」由 CI 的 git diff --exit-code 把关——本地刚生成、尚未提交时
#    工作区必然与 HEAD 不同，用它做断言会把正常开发状态误判为失同步。
r = run("index")
ok("index 生成成功", r.returncode == 0, r.stderr[:200])
readme = ROOT / "docs" / "decisions" / "README.md"
first = readme.read_text(encoding="utf-8")
r = run("index")
ok("index 幂等", readme.read_text(encoding="utf-8") == first, "重复生成产生了不同内容")
dec_ids = set()
for f in (ROOT / "docs" / "decisions").glob("*.md"):
    if f.name == "README.md":
        continue
    dec_ids |= set(re.findall(r"D-\d{3}-\d{2}", f.read_text(encoding="utf-8")))
missing = [i for i in dec_ids if i not in first]
ok("索引覆盖全部决策", not missing, f"缺 {missing[:5]}")

# 5) 纯函数：档案节解析
spec = importlib.util.spec_from_file_location("docs_query", TOOL)
mod = importlib.util.module_from_spec(spec)
assert spec.loader
spec.loader.exec_module(mod)

sample = """# spec

## 档案

| 参考 | 用途 |
|---|---|
| `docs/decisions/precipitation.md` | 多晶（D-014-03） |
| `docs/04-Visual-Spec.md` §5.2 | 浑浊 |
"""
paths, ids = mod.archive_entries(sample)
ok("档案解析出文档路径", "docs/decisions/precipitation.md" in paths and "docs/04-Visual-Spec.md" in paths, str(paths))
ok("档案解析出决策 ID", ids == {"D-014-03"}, str(ids))

ok("无档案节返回空", mod.archive_entries("# spec\n## 目标\n") == (set(), set()))

# 6) 纯函数：路径 → 必读
routes = [
    {"paths": ["packages/web-ui/src/scene/**"], "docs": ["docs/04-Visual-Spec.md"]},
    {"paths": ["schemas/**"], "docs": ["docs/arch/entities.md"]},
]
req = mod.required_docs(["packages/web-ui/src/scene/vessel.ts"], routes)
ok("scene 改动要求视觉规格", req.get("docs/04-Visual-Spec.md", "").startswith("packages/web-ui/src/scene/vessel.ts"), str(req))
req = mod.required_docs(["docs/arch/product.md"], routes)
ok("文档改动不触发代码必读", req == {}, str(req))
req = mod.required_docs(["schemas/compound.v1.schema.json", "packages/web-ui/src/scene/vessel.ts"], routes)
ok("多路径映射合并", len(req) == 2, str(req))

# 7) 纯函数：仓库外路径的显示不崩（--spec 传绝对路径）
ok("rel 仓库内→相对", mod.rel(ROOT / "docs" / "01-Architecture.md", ROOT) == "docs/01-Architecture.md")
ok("rel 仓库外→原样", mod.rel(Path("/tmp/x.md"), ROOT) == "/tmp/x.md")

# 8) 代码路径分类：文档改动不算代码
ok("CODE_PATH 认代码", bool(mod.CODE_PATH.match("packages/web-ui/src/lab.ts")))
ok("CODE_PATH 不认文档", not mod.CODE_PATH.match("docs/arch/entities.md"))

# 9) --spec 指错文件要报错，不是抛栈
r = run("coverage", "--spec", "docs/specs/不存在.md", "--base", "HEAD")
ok("spec 不存在时非零退出", r.returncode == 2, f"rc={r.returncode} {r.stderr[:200]}")
ok("spec 不存在时无 traceback", "Traceback" not in r.stderr, r.stderr[:200])

if failed:
    for f in failed:
        print(f"[docs-test] FAIL {f}", file=sys.stderr)
    print(f"[docs-test] {passed} 通过 / {len(failed)} 失败", file=sys.stderr)
    raise SystemExit(1)
print(f"[docs-test] 通过 {passed} 项（真实调用 tools/docs-query.py + 纯函数边界）")
