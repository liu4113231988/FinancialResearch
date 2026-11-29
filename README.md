# Market Research · 股票、基金、指数研究

本地研究工作台：股票技术分析、基金滚动 RBSA 与多模型比较、指数走势与风险分析。后端 FastAPI + 独立计算进程 + DuckDB，环境由 uv 管理。

文档核对：2026-11-29。未完成项与防止误判的约束见 [TODO](TODO.md)；端点、配置、数据契约与研究方法以本文件及 `docs/` 专项文档为准。六项未来验证尚未执行（预留期 2026-11-11～2027-05-10，评估日 2027-05-11），未重抓全市场行情，也未重算全部基金研究。

## 快速开始

需要 uv 与 Python 3.14（版本由 `.python-version` 固定，依赖由 `uv.lock` 锁定）：

```powershell
uv sync --locked
uv run --locked market-research --port 8877
```

一键脚本（优先 `.venv` 入口，缺少时回退 `uv run --locked`）：`.\scripts\start.ps1`，可加 `-Port 8877 -NoWorker`。默认端口 8760，8877 为示例/测试端口。

页面 <http://127.0.0.1:8877/>；接口文档 `/docs`、契约 `/openapi.json`；`/api/v1/health` 存活、`/api/v1/ready` 就绪（依赖异常 503）。入口别名 `fil`、`fil-serve`、`fil-worker`、`fil-sync`；`market-research*` 仍可用。`FIL_ENV_FILE` 可指定 `.env`。

Web 默认拉起单实例 worker，API 关闭后 worker 继续处理已提交任务：`uv run market-research-worker --stop`。手动管理时两个终端分别设置 `FIL_AUTO_SERVICES=0`，启动 `market-research-worker` 与 `market-research --port 8877`；多 API 进程须共用运行数据目录，不支持网络共享盘队列。

## Docker

```powershell
docker build -t market-research:local .
docker run -d --init --restart=always --name market-research -p 8877:8877 -v /market-research/data:/data market-research:local
docker logs -f market-research
```

镜像以 UID/GID 10001 运行，含前端与 SQL 资源；`.dockerignore` 采用允许列表，本地行情、结果、`.venv` 等不进入构建上下文。示例用宿主目录 `/market-research/data`，也可换为命名卷 `-v market-research-data:/data`；数据落在 `/data/output/data`，首次运行不会导入本机已有行情。HEALTHCHECK 用 `/api/v1/ready`。容器默认开启 worker 与同步调度（北京时间 18:30，可设 `FIL_SYNC_TIME` 或 `FIL_SYNC_ENABLED=0`）。

**安全边界**：默认单用户无鉴权（`FIL_ACCESS_CONTROL=off`）；`token` 模式要求 Bearer / X-API-Key，`/`、`/api/v1/health`、`/api/v1/ready`、`/api/v1/disclosure` 与静态资源始终公开。`-p 8877:8877` 会发布到所有网卡，仅本机使用请写 `-p 127.0.0.1:8877:8877`；公网访问须置于带鉴权的反向代理之后。当前维护环境未安装 Docker，镜像构建与容器运行需在具备 Docker 的环境验证。

## 页面功能

| 入口 | 已实现 | 范围 |
| --- | --- | --- |
| 股票 | K 线/收盘线、均线、成交量、收益风险、基准比较、技术规则、5/20 日方向估计 | 沪深京 A 股；前/后复权与不复权 |
| 基金 | 净值、相关性、11 种拟合器比较、风格漂移、超参重学、诊断回测 | 默认近 5 年，窗口下限 2 年 |
| 指数 | 走势、均线、收益风险、基准比较、技术规则与方向估计 | `sh000xxx` / `sz399xxx`；基金研究另用申万行业指数 |
| 跨市场观察 | 纳斯达克综合/标普500/道琼斯与当前资产的滞后一日相关性、同日探索相关性与方向提示 | 仅研究参考：不进入模型输入、排名或覆盖率，不构成投资建议 |
| 数据中心 | 添加证券、筛选、分页查看同步进度与错误、单口径重试 | 默认每页 20 条，只同步已添加资产 |

股票示例 `600519`、`sz000001`；指数建议 `sh000300`。区间至少 30 个自然日，基础统计至少 21 根日线；请求与实际行情区间、基准/供应商日历缺日都会显示，覆盖不足时明确降级。

技术分析共用股票/指数模块：MA20/60、MACD、RSI14（Wilder）、布林带、ATR14、量比与 20 日高低点；市场环境、相对强弱、ADX/ATR 分位与量价缺失时保留基础分析，缺失不补零。规则分是等权计分，不等于上涨概率。方向模型为 `StandardScaler + LogisticRegression(C=0.1)`，有日历时预测第 5/20 会话是否上涨，无日历按有效日线；每 21 个时钟步重估，训练用 252～756 个已成熟样本。展示准确率、Brier、频率基线与证据状态，至少 20 笔非重叠样本才比较 Brier；该比较不是显著性检验。成交诊断另用 60% 买入 / 40% 退出阈值，中途不产生新订单；上涨概率不是买入建议。

基金候选池 47 个指数，实际数量由覆盖率决定；所有拟合器共用滚动切分，黑箱重要性不等于真实持仓。同一区间内排名有选择偏差，不代表独立验证后的未来表现。`--window-*` 控制拟合样本，`analyze --start/--end` 控制回测区间。跨运行模型档案尚未实现，见[待评估方案](docs/模型档案与算法记录_重构方案.md)。

各专项验证流程、统计近似与证据边界见[股票指数验证流程](docs/股票指数验证流程.md)、[成交诊断](docs/股票指数成交诊断.md)、[资金账户验证](docs/资金账户情景验证_2026-11-01.md)、[不确定性诊断](docs/股票指数不确定性诊断_2026-11-01.md)、[日历与截止覆盖](docs/日历与截止覆盖检查_2026-11-01.md)、[会话周期](docs/方向预测会话周期_2026-11-01.md)、[预测台账与回验](docs/预测台账与回验.md)。

## 研究命令

根目录入口为 `run.py`（17 个命令共用注册表）：

```powershell
uv run python run.py --help
uv run python run.py analyze 110022 --window-years 5
uv run python run.py market-validate --help
uv run python run.py predictions summary
uv run python run.py predictions settle --limit 500
uv run python run.py holdings --suggest-dividend
```

也可用 `uv run market-research-cli ...`、`fil ...`、`uv run python -m market_research.cli ...`。`holdings --suggest-dividend` 只打印当期申万行业静态股息率的情景建议，不写配置、不参与计算。`predictions` 命令管理方向预测/规则事件的落盘与结算。旧 `run_*` 脚本归档到 `compat/entrypoints/`，命令映射见[模块与入口](docs/模块与入口.md)。

## 数据与同步

行情直接写入 `FIL_DATA_DIR/market.duckdb`（无 Parquet 过渡层），含数据集、日线、同步状态与任务结果；写入用事务、短连接与跨进程文件锁。旧 CSV 可用 `cache-migrate` 导入，研究导出仍可用 CSV。

默认北京时间 18:30 同步已添加资产；不复权股票/指数回补最近 10 个自然日，前/后复权股票每次整段刷新，基金重建对应净值口径，美股指数（IXIC/INX/DJI）回补最近 10 日。空数据、历史倒退或复权截断会保留旧数据并每 30 分钟重试。

```powershell
uv run market-research-sync --once
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install_sync_task.ps1 -Time 18:30
```

Windows 任务名 `MarketResearch-DailySync`；`FIL_SYNC_ENABLED=0` 同时拦截常驻调度、`--once` 与任务脚本。

## 配置与接口

常用环境变量（完整表见[运行环境与配置](docs/运行环境与配置.md)）：

| 变量 | 默认 | 用途 |
| --- | --- | --- |
| FIL_HOME / FIL_DATA_DIR | 源码根 / `FIL_HOME/output/data` | 产物与 DuckDB 目录 |
| FIL_ENV / FIL_ENV_FILE | local / 未设置 | 环境标识（`dev` 落 `output/dev/`）；可选 `.env` 路径 |
| FIL_HOST / FIL_PORT | 127.0.0.1 / 8760 | HTTP 监听 |
| FIL_AUTO_SERVICES / FIL_SYNC_ENABLED / FIL_SYNC_TIME | 1 / 1 / 18:30 | worker 自动启动、同步开关与时间 |
| FIL_ACCESS_CONTROL / FIL_API_TOKENS | off / 空 | 单用户或 token 认证 |
| FIL_LOG_LEVEL / FIL_LOG_DIR | INFO / `FIL_DATA_DIR` | 日志级别与目录 |

任务提交 `POST /api/v1/analyze`、`/refit`、`/holdings`、`/market/analyze`，查询 `/api/v1/job/{jid}` 与 `/result/{jid}`，取消 `/job/{jid}/cancel`。旧 `/api/*` 等价保留，响应带 `X-API-Version: 1`。结果含 `meta.data_basis/nav_basis/nav_degraded`、`meta.data_quality`、`status/completeness`、`status_layers`（computation/data_quality/assessment/registration/execution）、`meta.provenance` 与 `meta.valuation`；Web、API、CSV 与报告同源读取。参数错误 400、容量不足 429、存储锁超时 503、未完成 202、不存在/过期 404。同步接口为 `GET /api/v1/sync`、`POST /api/v1/sync/assets`、`POST /api/v1/sync/retry`；公开端点 `/api/v1/disclosure` 与静态资源不受 token 限制。完整契约见 `/openapi.json` 与 [运行环境与配置](docs/运行环境与配置.md)。

## 验证

```powershell
uv run python -m unittest discover -s tests -t . -p 'test_*.py'
uv run python tests/regression/test_p0_fixes.py
uv run python tests/regression/test_regressions.py
node tests/frontend/test_refit.js
node tests/frontend/test_ui_async.cjs
node tests/frontend/test_market_async.cjs
```

最新完整回归：705 项 unittest（2026-11-29 通过）。测试范围、前提与浏览器夹具见[测试说明](tests/README.md)。依赖以 `pyproject.toml` / `uv.lock` 为准；`requirements.txt` 为兼容导出。

代码目录：`src/market_research/{api,services,market,funds,modeling,data,tasks,research,validation,cli,ops}`；旧入口在 `compat/`，测试在 `tests/`。架构见[架构设计](docs/架构设计.md)，能力边界见[功能完整性检查](docs/功能完整性检查.md)，方法论见[研究方案](docs/研究方案.md)，未覆盖项见 [TODO](TODO.md)。

## 限制

- RBSA 是风格解释工具，高 R² 不代表预测能力；黑箱重要性不是真实持仓。
- 当前证据未建立稳定的日频/基金择时优势；窗口变化与扩池曾改变结论，不同轮次结果不可混为一组。
- 总回报默认事后月度锚点校准，锚点缺失时默认拒绝；仅在显式 `allow_cum` 下降级为累计净值并标注。公开数据源无 SLA，缺口会带 `stale/partial/degraded` 继续。
- 滚动验证不是严格历史时点可执行回测；成交诊断未覆盖申赎确认、持有期费用、滑点、停牌与涨跌停的全部约束。
- 本项目仅提供研究与人工判断辅助，不承诺未来收益，不自动交易。
