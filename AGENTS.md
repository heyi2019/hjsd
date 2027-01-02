# AGENTS.md — 宜游轩ERP（黑金时代）AI 协作契约

> 本文件是仓库内的 rubric + runbook。任何 AI agent（WorkBuddy / Copilot / Codex / 其他）在本仓库写代码前必须读完并遵守。
> 口径权威来源：`docs/数据字典.md` §8。本文件与之冲突时，以数据字典为准并立即修正本文件。
> 审查标准：推送 `origin/dev` 前按 [代码审查规范](docs/代码审查规范.md) 自审（分级、口径卡、验证矩阵），人审结论写入审查记录。
> **P0 数据库治理**。新增、修改或退役表列、索引、字典、表单、编号和接口定义前，按[数据库治理规范](docs/数据库治理规范.md)核对权威来源及上下游。开发执行 `python3 scripts/ops/database_governance.py --files 本次文件清单`（逐个传入路径），提交前用 `--staged`。阻断项修复后复验，复核项记录证据。数据库验证使用隔离副本，未引用不等于允许删除。结构差异与存量风险写入[治理报告](docs/数据库治理报告.md)。
> **P0 代码与测试同步**。每次改代码都按 [测试规范](docs/testing/测试规范.md) §9.1 检查关联测试。行为或契约改变时，同步更新过期断言、模拟数据和缺失用例。提交前按影响验证，说明覆盖范围和结果。已有测试足够时说明依据。不得等提交后预热才检查。
> **P0 前端 UI 规范**。PC 和 H5 同为 P0。新增或修改页面、弹窗、公共组件、样式前，先读 [UI 设计规范](docs/UI设计规范.md) §0–§7、§9、§10.1，再按 §10.2 查所属模块的页面、状态及参考图。字号、间距和尺寸以该规范及 `frontend/src/shared/styles/tokens.css` 为准。
>
> - 用户指定「[UI规范巡检员](.codex/agents/ui-inspector.toml)」时，按该角色的流程逐项记录 PC、H5 页面与弹窗的实测结果、修复证据和未覆盖项。
> - **PC** 按 §0.1、§3–§5 复用共享组件和令牌。统计卡与表单按容器宽度分列。搜索、筛选和操作的显示顺序与键盘焦点一致。列表验证后台列顺序、显隐、固定及横向滚动，无任何行操作权限时隐藏操作列。
> - **H5 和电脑窄窗** 按 §0.2 和 `useH5Viewport` 判断布局。未明确要求改版时保留底部五入口、权限、工作台双列快捷卡、展开、滚动和详情返回行为。手机专属样式归入 `frontend/H5/`，检查横屏、安全区和软键盘遮挡。
> - **弹窗与危险操作** 按 §0.3 选用 `BusinessRegistrationModal`、`BusinessActionModal` 或 `FeatureModal`。按 §9 选择确认方式，说明影响和能否撤销。验证打开聚焦、失败保留输入、关闭后焦点与返回路径。
> - **交付前** 运行 `cd frontend && npm run check`（含 `npm run guard`）。按 §8 在浏览器实测受影响页面的字号、间距、元素边界和交互，避免间距叠加、遮挡或溢出。共享改动必须验 PC 和 H5，动态弹窗、编辑和权限分支单独验证。记录实测范围、结果与未覆盖项。新增界面同步验收清单、样例和测试，修改标准同步共享实现、守卫及回归用例。
>
> **P0 文件规范**：每次新增、修改、拆分或迁移前端、后端及测试文件，动手前必须对照 [代码文件结构与命名规范](docs/代码文件结构与命名规范.md) 确认归属、职责和命名；完成前逐个核对本次涉及的文件，同步引用、测试选测与元数据。发现不符合必须在本次处理，未闭环不得报告完成或提交；不得因改动小而跳过。按职责和依赖判断是否拆分，不按行数机械拆分。若修正涉及不可逆操作或超出已授权范围，保留现状并说明阻碍。

> **P0 性能规范**：新增或修改页面、弹窗、公共组件、接口和查询前，使用 `erp-performance-audit`，对照 [性能规范](docs/性能规范.md) §1～§2 和 [性能优化规范](docs/性能优化规范.md) 留基线。首屏只取必要数据，独立读取并行，图片先缩略图，用户点击再取原图。预取不得跨权限、工作室或写入失效边界。按真实数据量核对分页、SQL、金额与操作结果。 双端回访须核对真实业务内容、明确空态、骨架连续性和同参请求，按测试规范 §9.1 区分预览与刷新完成。
> **开发阶段性能验收**：前端执行 `cd frontend && npm run check`，仅后端变更也要在仓库根运行 `python3 scripts/ops/performance_gate.py`。按 [测试规范](docs/testing/测试规范.md) §9.1 补测受影响入口的实际点击、数据就绪、冷启动与返回。Git 提交不触发性能巡检，不安装性能钩子。优先处理超时和数据错误。PC、H5 日常各一轮，复用已有基线，优化后每端只复测一轮。按[性能场景清单](docs/性能场景清单.md)核对必测与条件入口。门禁与脚本共用 metrics.json，复核 SQL 条数、累计、最慢单条和获取连接。开发巡检自动更新报告对应范围。将全站结果和单轮耗时警告登记到[性能报告](docs/性能规范附件-性能报告.md)，保留样本、暂缓并报告。仅用户明确要求多轮或正式统计对照时才增加轮次。不跳过开发检查，未测或暂缓不得标记达标。按性能规范 §1.1 记录单次等级，及格仍超标。单轮不报分位数，不自动启动压测或生产监控。

### 开发过程的性能检查

1. **动手前** 按 [研发流程](docs/研发流程.md) §2.1 明确入口与操作。用 `python3 scripts/ops/performance_gate.py --list` 查看工作区影响，结合本次需求确定基线。并行开发时，按[任务选测](docs/性能优化规范.md#按任务文件选测)给预览和开发检查传入同一份本次变更清单，包含新增、删除和跨域依赖。不得把其他任务的改动纳入选测范围。
2. **实现中** 分开检查点击反馈、首个授权业务值、最新数据可操作和全部数据就绪。避免重复请求、逐行查询和过度预取。切换账号、工作室、权限或筛选条件后重新校验，写入后失效。旧响应不得覆盖新目标，禁止用旧数据或骨架屏代替真实就绪。
3. **开发验收时** 按同条件分别记录 PC、H5 的结果，涉及窄窗时单列。开发时耗时超标按规范优化并记录，功能错误、采样超时和缺测须处理。点击性能巡检不进入提交后预热、CI 和正式发包。

## 0. 项目身份与技术栈

- 产品：宜游轩ERP（内部代号黑金时代）。前端 HashRouter `#/xxx`，H5 专用前端位于 frontend/H5/。
- 后端：FastAPI + SQLAlchemy + PostgreSQL，入口 `app/main.py`，默认 API 前缀 `/api`。
- ORM 模型在 `app/domain/`，**不改名 models 文件**。业务域：`business` / `customers` / `finance` / `operations` / `settings` / `workbench`。
- 前端、后端与测试按上述业务域统一目录名；功能较多的板块按职责建立子目录，跨功能测试保留共享归属。迁移测试须同步选测配置与测试元数据。
- 手机专用页面及配套样式放在 `frontend/H5/` 下对应业务域，跨模块的手机导航放在 `frontend/H5/shared/ui/`。H5 版本号单独维护在 `frontend/H5/VERSION`。手机和桌面共用业务模块的数据与操作逻辑，接口调用放在 `shared/api/`。
- 全站兼容层（service.py 门面、catalog.ts/types.ts 聚合桶）**已全清**，不要重建。

## 1. 业务口径铁律（违反 = 口径错，CI 不一定拦得住）

- **利润** = 单订单全部收入 − 全部支出（可正 / 负 / 0）。权威实现 `app/shared/orders/order_amounts.py::order_cashflow_profit`。收入包含流水 IN，已入账返点是其中项，无有效流水的返点不补计收入，分期回收估值作为原订单非现金收入；支出 = 流水 OUT + 分期回收的非现金库存成本；分期未收款未计入收入，坏账不重复扣减利润。**禁 SELL−BUY−COST 推分润**；`total` ≠ `principal + profit`。
- **报表同源**：`operations/_shared.py::cashflow_totals_by_order` + `shared/orders/order_amounts.py`。返点是收入的「其中项」，禁重复相加；真实退款按实际流水方向计入。利润按有效售出日期归期；分期须合约已结清、已交付或已结案才核算利润，退款回库后整单暂缓核算，在途成本按当前在库订单累计有效的非押金 OUT − IN 汇总，再售时按最后售出日期核算整单收支，不重复扣除回库再售的账号成本；寄售平台下架不触发利润结算；代挂本系统下架并退出库存时，订单利润按本系统下架日期归期，分润和工资仍按有效售出条件处理。
- **分润规则**：盈利分配、亏损分配各自选择规则一或规则二，分别配置有效期。仅同方向内禁止重叠，空档只影响本方向。亏损按入库日期匹配分润比例，盈利或持平按出库日期匹配。正常售出订单按有效售出日归期并判断分润起算日期。最终取消且整单净利润非零的订单可配置分润。盈利按取消日匹配规则，亏损仍按入库日匹配。分润起算、对账和工资均按取消日归期，已锁定工资保留快照。仍在库、零利润的取消单和代挂系统下架不触发分润。规则一公司比例逐单填写，规则二按当期盈利/亏损公司比例执行，余数归最后实际配置人员。公司比例不变时，利润变化导致前序人员份额超额或固定金额方向不符时显示待调整，不自动缩减，不计入已确认分润合计。分期须已结清、已交付或已结案才能分润。未匹配规则允许售出但不能分润；新增有效期不得改写历史订单的公司比例。未锁定订单因盈亏切换或跨期匹配导致公司比例变化时，按保存时的已确认人员相对份额同比重算，反向固定金额取绝对值作权重，金额符号随当前利润。编辑规则二不得覆盖另一盈亏方向适用的规则一逐单比例。直接修改规则二比例时，本期未锁定的已确认人员分润（含固定金额）按原相对份额同比重算，已结算工资保留快照。
- **资金中心**：资金账户用途类型（投资款／利润／其他）已下线；不再存储账户用途，不提供选择、字典或编号配置。`finance/overview/balances.py` 按收入 IN − 支出 OUT + 截至当日的有效累计校准额汇总。最近一次实盘覆盖校准前流水，历史更正重算校准额，校准后新增收支从实盘余额继续计算，原始对账差异与快照不变。未核销差异可按原登记时点转为校准，保留后续收支及原快照。实盘更正只追加版本，沿用原校准的日期和流水范围，不影响后续校准。校准不生成收支流水，不计损益；业务名词全是「其中项」。内部划转 = 划出 OUT + 划入 IN（同 transfer_id）。余额统一使用 `available`（押金占用已进 expense，不二次减）。资金总额 = 可用余额 + 押金占用 + 在途成本 + 分期资金占用。在途成本从源头排除押金来源、押金核算属性及其历史冲销，关联订单的押金仍按实际收支计入订单利润。工作室手工收支误录可确认删除，保留原凭证及删除审计，明细、笔数和汇总按有效流水计算。
- **押金一套逻辑**：净额 = 收入 − 支出，+ 利润 / − 损失（**损失 = −利润，不是第二笔现金流出**）。交押金 OUT(DEPOSIT_HOLD)、实际退回 IN；误登记取消冲正入口已下线；判定用 `shared/orders/order_amounts.py::business_cashflow_filter()`。
- **押金两类账簿**：`deposits.ledger_type` 区分 `BUSINESS`（业务押金，来源订单选填）与 `STUDIO`（工作室运营押金，**禁挂 source_order_id**）。两类合作方均遵循表单配置，缺失合作方时待关联；两类押金均可选填客户，客户与合作方可同时填写。派生流水 HOLD/RELEASE/LOSS 及历史 CANCEL 同账簿；关联订单的业务押金，其占用和退回按收支计入订单利润及月度损益；未挂订单的押金不计入订单损益，**STUDIO 押金不进工作室收支面板**。两类押金均不二次扣可用余额。加押金列表列须三点联动：前端 tsx + `settings/lists/scopes.py` DEPOSITS registry + parity 测试。
- **返点与退款**：登记即确认收入；误登记撤销和流水冲销入口已下线，不再生成反向冲销流水。历史 `REBATE_DELETE` 审计和 `REVERSAL` 流水保留展示。真实退回保留原业务事件关联，按实际支出登记退款。完整订单导入拒绝已撤销返点和冲销流水。金额唯一取 `rebate_records.amount`；没有独立 `rate` 字段，不按费率反推金额。
- **售出返点不限订单类型**：DG 代挂同样有售出返点；仅买号返点 BUY 限 HS/TH。
- **DFQ 已下线**：仅 HS/TH/DG；零本金以 `OrderTypeDef.is_zero_principal` 布尔字段标记（当前仅 DG=true），不设 CapitalType 枚举；编号按最小位数补零、超位继续递增，HS/TH/DG 和 NTF 至少四位、流水 ZC/SR 至少五位。
- **核算属性 13 值**：以 `domain/enums.py::AccountingAttribute` 为准；前端文案唯一源 `frontend/src/shared/lib/labels.ts::ACCOUNTING_ATTRIBUTE_LABEL`。「附加收入/支出」「自营」「代挂成本」概念已废弃。改枚举必须四库原地 DROP → 回填 → ADD。工作室收入锚 SELF_REVENUE。
- **客户角色按单判定**：`order_customer_roles.role` + 白名单 `business/orders/_shared.py::_CUSTOMER_ROLES_BY_ORDER_TYPE`；**禁给 customers 加类型列**。
- **库存**：`stocks`（`stock_no` = KU_+5）；`game_password` 明文勿加密；售出表单 SALEREC / SALETH / SALEDG（旧 `SALE` 即缺陷）。

## 2. 动手前必查（否则会出事故）

- **测试库铁律**：跑测试前必须核 `TEST_DATABASE_URL` ≠ dev（应 `heijin_erp_test`）。`conftest` TRUNCATE 全表，曾误清 dev 118 单。**只跑针对性测试**，禁动不动全量。
- Python：服务/lint 用 `backend/.venv/bin/python3`；SQLAlchemy + pytest 唯一用 `/Users/aries/Applications/Python_3.13/bin/python3`。本地 dev 端口：后端 8123、前端 5188。
- 本机运行 `python3 backend/scripts/setup_test_environment.py` 准备锁定的 Python 3.13 隔离依赖和测试 Redis；直接运行 pytest 使用 `scripts/ops/test-local.sh`，该入口校验锁文件并调用上述 Python 3.13。直接运行其他 SQLAlchemy 命令时使用 `dependencies/python313-runtime` 设置 `PYTHONPATH`。共享 Python 环境服务其他项目，不直接按本项目锁文件覆盖。
- 本机共享限流测试使用独立容器 `heijin-test-redis`（仅监听 `127.0.0.1:6389`，无持久化）；测试入口和本机回归默认设置 `TEST_REDIS_URL=redis://127.0.0.1:6389/0`，显式设置时以调用者提供的独立测试 Redis 为准。
- **金额**：用 `Amount` + `to_money()`，禁 float；写路径走 Service 事务 + `record_audit`；按月聚合走 Python 层 `operations/_shared.py::_month_key()`，禁 `func.strftime` / `func.json_extract`。
- **迁移/发布**：仓库活动链及各版本内容见 [数据字典](docs/数据字典.md) §8 第 9 条，发布前核实目标库实际版本。0011 检查旧核算属性流水，存在则停止并先核对；改 ORM 仍需维护基线，落后库绝不 stamp，回退需恢复迁移前备份。旧本地 0021 须先备份并用专用过渡程序执行剩余步骤，不能重放会改写配置的旧步骤。`push origin/main` = 上线，须单独确认；分支只留 main/dev；发布记录维护于 `docs/版本管理.md`。
- **[迁移编号规则](docs/数据字典.md#migration-policy)**：每次升级前只读核实线上 `alembic_version`，所有尚未上线的迁移合并为线上版本加一的单个版本。合并时保留数据、校验与已升级开发库的安全衔接；已 stamp 到开发库的旧迁移合并时，先手动 `UPDATE alembic_version` 回退到线上版本，再 `alembic upgrade head` 幂等补 stamp（旧迁移 downgrade 是 RuntimeError，不能自动降级；且旧迁移文件删除后 `alembic stamp` 会报「Can't locate revision」，必须直接改表）。
- **分层**：`core`(L0，零 ORM) → `domain`(L1) → `shared`(L2，跨域原语) → 业务域(L3)。`backend/.importlinter` 的 6 条契约必须全绿（core↛domain、shared↛业务域、business↛finance、settings↛business、settings↛workbench、customers↛business；以文件内 `[importlinter:contract:*]` 段为准）；改 import 前先查 `app/shared/`；环检测必须用 AST，正则会漏。
- **新增测试自动分级**：新增或修改后端、前端、E2E 自动化用例后，交付前运行 `python3 backend/scripts/gen_test_case_library.py`，核对新用例编号和 P0～P3 等级。由 `tests/config/case_priority.py` 自动判定，无需手填等级。误判按冻结编号修正后重新生成，禁止手改生成区。
- **拆分纪律**：文件数与用例数按运行器实际收集结果统计。拆测试文件须同步分组和功能元数据（`tests/config/catalog.py::BACKEND_FILE_TO_FUNC`、`docs/testing/测试元数据台账.csv`、`backend/run_regression.py::GROUPS`）。
- 前端：antd Modal 禁嵌受控 Modal children；`.login-card` 固定浅色；≤640px 按列 key 打标 `ui-col-mobile-hide`，禁 nth-child；控件高 36px；`useSession()` user→role+username。
- 前端异步竞态：弹窗目标/开关变化后旧请求不得回写新表单——用 `useRequestSession(key)`（11 处在用，含 hook 透传），且**必须在每个 async 回写前检查 `session.isCurrent(token)`**；只建会话不检查等于没防。卸载/切目标由 hook 失效，调用方负责守卫回写。新建弹窗若漏配会导致"切目标后旧响应覆盖新数据"，测试难捕获。
- 前端写操作契约（每条写路径都必须满足，实现手段不限）：进行中防重（连点不二次提交）、`pending` 绑按钮/Modal loading、错误归一化后放进**当前可见容器**（Modal 内用 Modal 内 Alert，只放页面顶部会被遮罩挡住）。`useAsyncAction`（26 处在用）已收敛这三点，优先复用；部分面板用手写 `useRef` 闸门/state 实现同样契约，属既有写法不必强改。幂等写用 `useIdempotencyDraft`（7 处）：同一草稿重试复用同一请求键，切草稿才换键；键错会重复入账。
- 前端显示口径：游戏/渠道编码用于存储、名称用于展示，页面统一走 `useGameReferences().gameLabel/channelLabel`（9 个消费方，找不到回退原值），勿直接渲染 `game_type` 等编码字段。员工选择器可用 `useEmployeeOptions()`（8 个消费方）获取 `activeEmployees`（仅在职）与 `reloadFresh`；需含停用员工的历史/报表场景直接用 `employees` 或 `employeesApi.list()` 属合法例外。主数据被管理页改动后的跨页刷新由 `useReferenceRefresh/useReferenceList` 统一负责。
- 前端字典两级：动态字典走 `useOptionSet(code)`（19 处在用，全量缓存 + 写入后清缓存刷新），加载中为 `null`，部分页面用 `useOptionSet(code) ?? STATIC_FALLBACK` 兜底（如 USER_ROLE，3 处），否则加载期下拉空白；静态文案兜底在 `labels.ts`，未知值保留原编码不静默吞。编辑历史单据需展示已删除选项时用 `useOptionSetWithHistory`（2 处，只读展示、不可重新选择），不用普通 `useOptionSet`。
- 提交：先 `git status --short`；只 pathspec 暂存；禁 `git add -A` / `--no-verify`；不 push 除非明确要求。

## 2.1 增量上线

用户明确说「增量上线」时，按 [发布流程](docs/发布流程.md) 的增量上线入口执行，适用于所有业务域。按本次授权的改动范围选择文件或镜像增量，先预检、按影响验证、备份、核对线上基线，再部署和验收。其他并行工作不得夹带上线。仅说「提交」「开发」「预检」不触发生产写入。增量上线不代表授权推送 main、清库或重置数据。

正式发布前按 [增量合并流程](docs/发布流程.md#正式发布自动合并增量) 核对线上已验收的 ERP 增量。文件增量记录实际源码提交。缺失改动在 prepare 阶段自动试合并并暂存，审查并同步候选后重新验证。不得跳过冲突、直接复制旧版构建产物或静默推送。

## 3. GitHub CI 闭环（验收场）

- `.github/workflows/`：`backend-gate` / `frontend-gate` / `lint-gate` / `main-ci-cd` / `deploy-production` / `rollback`。
- main 的 push 由 `main-ci-cd` 调用三道门禁，均检出同一个 release sha，全部成功后调用生产部署。
- 日常先本地按影响测试；`dev` 推送和 PR 不自动触发云端门禁，必要时可手动触发。本地发布包按[测试规范](docs/testing/测试规范.md)独立判定 P0～P3，风险等级与执行范围独立：P0 的共享底层、迁移及未知影响仍全量，已登记且有依赖与 AST 注册证明的局部导入按模块加核心冒烟；P1 板块加核心冒烟、P2 专项或单元、P3 静态及必要的界面验证。基准或范围不明按 P0 全量。**直接 push main 上线前仍必跑全量：lint + 后端全量（`pytest -n auto` xdist 并行，每 worker 独立库）+ 前端全量（`test:full:all` 分层，约 10 分钟）**。正式发布的 E2E 由发布计划选测，普通业务跑 `@core` 与影响规格的并集，纯样式跑页面专项，纯后端按接口影响选测。登录、权限、全站公共组件、底层架构、迁移、重建、未知基准或影响不明时全量。
- CI 能拦语法、pyflakes、测试回归；**拦不住业务语义跑偏**——第 1 节的口径必须靠 agent 自觉遵守。
