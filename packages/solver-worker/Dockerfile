# solver-worker（仓库根为 build context）
FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app

# 安装 uv 并按 lockfile 同步求解依赖（phreeqpython / chempy），版本锁定、可复现。
# 从已配置的镜像源安装 uv（镜像站可达性优于默认 PyPI / ghcr），避免构建卡在外网拉取。
RUN pip install --no-cache-dir uv==0.10.0 --index-url https://mirrors.aliyun.com/pypi/simple/
COPY packages/solver-worker/pyproject.toml packages/solver-worker/uv.lock ./
# 求解链要拉 jupyter 系（chempy→pyodesys→notebook），包大且在国内网络下 30 s 默认超时
# 经常在解压阶段失败。放宽到 300 s：失败原因应该是「没有网络」，不是「网慢」。
ENV UV_HTTP_TIMEOUT=300
RUN uv sync --frozen --no-install-project

COPY packages/solver-worker/src ./src
# 求解器读取的事实层全部在 content/ 下：materialized(ruleset)、ai-crosscheck(.dat 快照)、
# golden-cases(报告来源锚点)、rules(物理常数)、optics(物种谱/焰线)、db(overlay)、phase-diagrams。
# 整目录 COPY，避免逐个列举再漏一个：历史上只 COPY 前三块，constants.py / colorimetry.py
# 读 rules、optics 时 FileNotFound，容器启动即崩（本地 workspace 有全量文件，永远复现不了）。
COPY content ./content

ENV PYTHONPATH=/app/src
# 容器内 content/ 与 src/ 平级；paths.repo_root() 也按事实层标记上溯，双保险。
ENV ST_REPO_ROOT=/app
ENV VIRTUAL_ENV=/app/.venv
ENV PATH="/app/.venv/bin:$PATH"
ENV HEARTBEAT_SECONDS=5
USER nobody
# 默认开启本地 HTTP 端点：gateway 经 SOLVER_URL 调用 solve / solve/timeline。
CMD ["python", "-m", "st_solver_worker", "--http"]
