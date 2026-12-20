#!/usr/bin/env python3
"""影子仓库管理器：在非针对性有效性实验中提供隔离的缺陷注入沙箱。

为什么需要影子仓库
------------------
门禁脚本用 ROOT = Path(__file__).parents[2] 定位分析目标。若把整个仓库复制到影子目录，
门禁脚本被复制过去后，其 ROOT 自动指向影子副本——于是我们可以在影子源码里注入缺陷，
跑影子里的门禁，观察是否变红，而真实仓库零污染。

这是「非针对性」的关键：缺陷注入不需要门禁配合（不用改门禁的 ROOT 或加参数），
门禁以完全黑盒的方式运行，就像在真实 CI 里一样。

独立性保证
----------
- 门禁脚本内容逐字节复制（不修改），确保测的是上线门禁本身。
- 缺陷注入由外部缺陷源决定（见 defects.py），门禁实现者事前不知注入内容。
- 每个用例用全新影子目录，避免状态串扰。
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REAL_ROOT = Path(__file__).resolve().parents[3]  # experiment/ -> gates/ -> tests/ -> 仓库根

# 复制时排除：版本控制、依赖、缓存、产物。门禁分析目标（源码/内容/测试）全部保留。
EXCLUDE_DIRS = {".git", "node_modules", ".next", ".venv", "__pycache__", ".mypy_cache",
                ".pytest_cache", "coverage", ".coverage", "dist", "build"}
EXCLUDE_SUFFIX = {".pyc", ".pyo"}


class ShadowRepo:
    """一个隔离的仓库副本，可注入缺陷并运行门禁。"""

    def __init__(self, keep: bool = False):
        self.keep = keep
        self.path = Path(tempfile.mkdtemp(prefix="ochem-shadow-"))
        self._copy_repo()

    def _copy_repo(self) -> None:
        for item in REAL_ROOT.iterdir():
            if item.name in EXCLUDE_DIRS:
                continue
            if item.is_dir():
                shutil.copytree(
                    item, self.path / item.name,
                    ignore=shutil.ignore_patterns(*EXCLUDE_DIRS,
                                                  *(f"*{s}" for s in EXCLUDE_SUFFIX)),
                    dirs_exist_ok=True,
                )
            else:
                shutil.copy2(item, self.path / item.name)

    def inject(self, relpath: str, old: str, new: str) -> bool:
        """在影子副本中把 relpath 文件里的 old 替换为 new。

        返回是否成功注入。若 old 不存在（源码已变），返回 False——调用方必须据此
        判为「缺陷源失效」而非「门禁漏报」，避免虚假结论。
        """
        target = self.path / relpath
        if not target.is_file():
            return False
        text = target.read_text(encoding="utf-8")
        if old not in text:
            return False
        target.write_text(text.replace(old, new, 1), encoding="utf-8")
        return True

    def inject_file(self, relpath: str, content: str) -> bool:
        """在影子副本中写入/覆盖一个文件（用于引入全新的缺陷源文件）。"""
        target = self.path / relpath
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
        return True

    def run_gate(self, gate_script: str, *extra_args: str, timeout: int = 30) -> dict:
        """在影子仓库里运行一条门禁脚本（黑盒），返回退出码与输出。

        gate_script 形如 'tests/gates/emergence.py'。门禁的 ROOT 自动解析到影子目录。
        """
        script = self.path / gate_script
        if not script.is_file():
            return {"exit": -1, "out": f"脚本不存在：{gate_script}", "timeout": False}
        is_node = script.suffix == ".mjs"
        # Node 门禁（如 ts-morph 强版本）需要 node_modules：把真实项目的依赖以只读符号链接
        # 挂进影子（依赖不参与缺陷注入，链接不影响隔离性）。Python 门禁零依赖无需此步。
        if is_node:
            real_nm = REAL_ROOT / "node_modules"
            shadow_nm = self.path / "node_modules"
            if real_nm.is_dir() and not shadow_nm.exists():
                shadow_nm.symlink_to(real_nm, target_is_directory=True)
        cmd = (["node", str(script), *extra_args] if is_node
               else [sys.executable, str(script), *extra_args])
        try:
            r = subprocess.run(
                cmd, cwd=str(self.path), capture_output=True, text=True, timeout=timeout,
                env={**os.environ, "OPENCHEM_SHADOW": "1"},
            )
            return {"exit": r.returncode, "out": (r.stdout + r.stderr).strip(), "timeout": False}
        except subprocess.TimeoutExpired:
            return {"exit": -1, "out": "TIMEOUT", "timeout": True}

    def close(self) -> None:
        if not self.keep and self.path.exists():
            shutil.rmtree(self.path, ignore_errors=True)

    def __enter__(self) -> "ShadowRepo":
        return self

    def __exit__(self, *args) -> None:
        self.close()


def selfcheck() -> bool:
    """影子仓库管理器自检（D9：报结果前先证基础设施有效）。"""
    with ShadowRepo() as sh:
        # 1) 复制完整性：门禁脚本与源码都在
        assert (sh.path / "tests/gates/emergence.py").is_file(), "门禁脚本未复制"
        assert (sh.path / "packages/solver-worker/src/st_solver_worker/phenomena.py").is_file(), "源码未复制"
        # 2) 隔离性：真实仓库不含影子标记
        assert not (REAL_ROOT / "OPENCHEM_SHADOW").exists(), "影子标记泄漏到真实仓库"
        # 3) 注入生效且不泄漏：在影子注入一个无害标记，真实仓库不变
        marker = "shadow_selfcheck_probe_7f3a"
        ok = sh.inject("tests/gates/experiment/__init__.py", "设计原则见 README.md", f"设计原则见 README.md {marker}")
        assert ok, "注入失败"
        assert marker in (sh.path / "tests/gates/experiment/__init__.py").read_text(encoding="utf-8")
        assert marker not in (REAL_ROOT / "tests/gates/experiment/__init__.py").read_text(encoding="utf-8"), "注入泄漏到真实仓库"
        # 4) 门禁在影子里能跑（干净基线应绿）
        r = sh.run_gate("tests/gates/emergence.py")
        assert r["exit"] == 0, f"影子中干净基线门禁非绿：{r['out'][:200]}"
    print("[shadow] 自检通过：复制完整/隔离/注入生效/干净基线绿")
    return True


if __name__ == "__main__":
    raise SystemExit(0 if selfcheck() else 1)
