"""用例优先级按失败后果推导。跨域场景按冻结编号单独裁定。"""
import ast
import csv
import hashlib
import re
from pathlib import Path

# 同一条端到端流程常覆盖多个功能，编号优先于归属板块。
CASE_OVERRIDES = {
    "UT-SYS09-115": "P0",  # 镜像传输不完整或摘要异常必须在导入前阻断
    "UT-SYS09-116": "P0",  # 镜像包与分层清单不一致不得上传
    "UT-SYS09-112": "P0",  # 发布执行范围与发布包必需门禁一致，防止少跑关键检查
    "UT-SYS12-123": "P0",  # 新失败和证据损坏必须使跨目录旧成功失效
    "UT-SYS12-124": "P0",  # 无法作废旧成功时不得继续使用缓存
    "UT-C01-065": "P0",  # 合并 IT-C01-538：维护脚本只能接受指定本机开发库，保留安全边界等级
    "IT-B01-162": "P0",  # 合并 IT-B01-262 的资金账户契约，保留原组最高风险
    "IT-F01-090": "P0",  # 合并 IT-F01-296 的退款说明契约，保留原组最高风险
    "IT-F03-045": "P1",  # 合并 IT-F03-047 的新列默认可见契约
    "UT-SYS07-075": "P1",  # 合并资金和客户资源分页契约，保留原组最高风险
    "UT-F03-008": "P2",  # 四个列表的列键与中文名静态检查，保留原四例 P2
    "IT-A01-049": "P2",  # 单条消息已读时间幂等，不是资金防重
    "IT-A01-052": "P2",  # 只检查利润消息详情查询次数，不核算分润金额
    "IT-A01-046": "P1",  # 库存提醒批量生成与自动已读，不写资金流水
    "IT-B08-425": "P0",  # 分期写入等待期间交接后不得沿用原权限
    "IT-B04-602": "P0",  # 导入时漏判缺游戏类型的在库账号会产生重复库存
    "IT-B04-603": "P0",  # 编辑和退款回库时保证未售账号唯一
    "IT-B04-604": "P0",  # 回收售出改期数后每期金额和末期应收须准确
    "IT-B04-605": "P0",  # 代挂售出只收佣金，不能把售出金额作为收入
    "IT-B04-606": "P0",  # 提号售出折叠后保留正确的首付金额
    "IT-D01-465": "P0",  # 订单转交后不得回放原押金回执或泄露重复登记提示
    "IT-D02-258": "P0",  # 工资明细变化后禁止按旧金额部分发放
    "IT-D03-061": "P0",  # 并发更正收支、返点及押金金额时拒绝覆盖
    "IT-D03-063": "P0",  # 加锁后不得凭交接前的订单权限写入
    "IT-B05-073": "P0",  # 关联押金和损失不能计入库存资金
    "IT-B05-075": "P0",  # 在途筛选不能暴露未授权账户的付款
    "IT-E01-307": "P0",  # 在途与押金按相同口径计入各经营报表
    "IT-E01-306": "P0",  # 经营报表金额与明细读取同一事务快照
    "IT-SYS08-158": "P0",  # 上传附件必须按锁后的订单归属重新授权
    "IT-SYS01-312": "P0",  # 接收人失效时禁止把订单交给该员工
    "IT-B01-1089": "P0",  # 导入已入账时返回原批次，防止重复过账
    "IT-B01-1090": "P0",  # 并发占用编号时禁止错误写入其他订单
    "IT-SYS07-381": "P0",  # 资金写入遇事务回滚只使用原请求键重试一次
    "E2E-A01-002": "P0",  # H5 分润通知金额和本人已读范围
    "E2E-A01-004": "P0",  # PC 分润通知金额和本人已读范围
    "E2E-C01-018": "P0",  # H5 订单和押金补关联
    "E2E-C01-023": "P0",  # PC 订单和押金补关联
    "E2E-SYS01-022": "P0",  # H5 导入写入和撤回
    "E2E-SYS01-025": "P0",  # H5 本人改密使旧会话失效
    "E2E-SYS01-026": "P0",  # H5 用户重置密码
    "E2E-SYS01-027": "P0",  # H5 撤权后阻止提交
    "E2E-SYS01-029": "P0",  # PC 导入写入和撤回
    "E2E-SYS01-032": "P0",  # PC 本人改密使旧会话失效
    "E2E-SYS01-033": "P0",  # PC 用户重置密码
    "E2E-SYS01-034": "P0",  # PC 撤权后阻止提交
    "E2E-SYS01-035": "P0",  # H5 授权管理用户的范围
    "E2E-SYS01-036": "P0",  # PC 授权管理用户的范围
    "IT-C01-695": "P0",  # 微信原文、跟进、导出的可见范围
    "E2E-SYS01-037": "P0",  # H5 全部权限回读与撤权
    "E2E-SYS01-038": "P0",  # H5 台账、资金与分润只读隔离
    "E2E-SYS01-039": "P0",  # H5 组织委派防止越权
    "E2E-SYS01-040": "P0",  # PC 全部权限回读与撤权
    "E2E-SYS01-041": "P0",  # PC 台账、资金与分润只读隔离
    "E2E-SYS01-042": "P0",  # PC 组织委派防止越权
    # PC、H5 六个岗位及旧审核角色的实际读写授权和拒绝访问。
    "E2E-SYS01-043": "P0",
    "E2E-SYS01-044": "P0",
    "E2E-SYS01-045": "P0",
    "E2E-SYS01-046": "P0",
    "E2E-SYS01-047": "P0",
    "E2E-SYS01-048": "P0",
    "E2E-SYS01-049": "P0",
    "E2E-SYS01-050": "P0",
    "E2E-SYS01-051": "P0",
    "E2E-SYS01-052": "P0",
    "E2E-SYS01-053": "P0",
    "E2E-SYS01-054": "P0",
    "E2E-SYS01-055": "P0",
    "E2E-SYS01-056": "P0",
    "IT-B01-1086": "P0",  # 未授权的分润表单提交不得发起写入
    "E2E-SYS01-015": "P0",  # H5 经办人越权提交分润必须拒绝
    "E2E-SYS01-017": "P0",  # PC 经办人越权提交分润必须拒绝
    "IT-B10-136": "P0",  # 分润调整后审计必须保留实际金额、余数归属和公司比例
    "IT-B10-143": "P0",  # 跨期重算影响分润对账和出库期应付工资
    "IT-B10-145": "P0",  # 跨期分润结算时的人员金额和分币尾差
    "IT-SYS13-097": "P0",  # 旧库校准重放不得吞掉同日后续收入或改变原始快照
    "IT-SYS12-167": "P0",  # 完整核算属性映射，不能因改用对象断言而降级
    "IT-SYS12-331": "P0",  # 手工收支多笔金额写入与原值校验
    "IT-B08-347": "P0",  # 分期列表与合约详情必须展示相同的剩余应收金额
    "E2E-A03-012": "P1",  # 号库翻页和营地 ID 核对，防止串号或内部价格混入公开资料
    "E2E-A03-066": "P0",  # 阻止站外网页读取本机发布队列
    "E2E-A03-068": "P0",  # 未确认或重复公开发送
    "E2E-A03-070": "P0",  # 取消预约后不得执行公开发布
    "E2E-A03-078": "P0",  # 商品列表原价、折后价和微博售价不得混用
    "E2E-A03-080": "P0",  # 按分计算的加价金额与上限
    "E2E-A03-081": "P0",  # 档位边界金额决定微博公开售价
    "E2E-A03-082": "P0",  # 审核价和批量文案售价必须一致
    "E2E-A03-085": "P0",  # 定时采集不得越权入队或公开发布
    "E2E-A03-088": "P1",  # 本地筛选边界，不涉及公开报价或权限
    "E2E-A03-089": "P0",  # 含筛选后实际入队的售价和同步范围校验
    "IT-A03-001": "P0",  # 未授权的直链不能加载本机助手
    "IT-C01-233": "P1",  # 客户详情四个页签的响应契约
    "IT-D01-101": "P1",  # 订单收支明细展示
    "IT-D01-103": "P0",  # 实际核对押金剩余金额，合并明细后仍按金额风险判级
    "IT-D02-003": "P1",  # 关键词通配符转义
    "IT-D02-220": "P1",  # 已发工资锁定态展示
    "IT-SYS10-017": "P2",  # 夹具响应格式，不核算真实资金
    # 同时覆盖界面操作和资金约束的场景按实际结果判定。
    "IT-D01-107": "P0",  # 押金释放操作权限
    "IT-D02-257": "P0",  # 本人工资范围和写权限
    "E2E-D02-033": "P0",  # H5 差异核销、校准和更正
    "E2E-D02-035": "P0",  # H5 押金收支与损失
    "E2E-D02-036": "P0",  # H5 资金授权与撤权
    "E2E-D02-038": "P0",  # PC 差异核销、校准和更正
    "E2E-D02-040": "P0",  # PC 押金收支与损失
    "E2E-D02-041": "P0",  # PC 资金授权与撤权
    "E2E-D02-046": "P0",  # H5 在库押金及资金总额
    "E2E-D02-047": "P0",  # PC 在库押金及资金总额
    "IT-D01-364": "P0",  # 实缴前不得发出释放请求
    "IT-D01-320": "P0",  # 拒绝编辑金额不一致的返点
    "IT-B08-172": "P0",  # 应收合计不得混入其他合约类型
    "IT-D01-304": "P0",  # 账户不完整时不可用
    "IT-D01-288": "P0",  # 拒绝展示缺字段的资金汇总
    "IT-D01-287": "P1",  # 接口返回值传递，未验证具体金额
    "IT-D02-227": "P1",  # 工资期次选择控件
    "IT-D01-383": "P2",  # 历史操作名称回退
    "IT-D01-332": "P2",  # 历史操作人名称
    "IT-D01-229": "P2",  # 独立列表加载
    "IT-D01-250": "P2",
    "IT-D01-251": "P2",
    "IT-B08-012": "P1",  # 导出字段契约，不验证应收金额计算
    # 交互同时决定身份、归属或关键数据可见性，不能只按控件判定。
    "IT-SYS07-258": "P1",  # 顶栏不能切换身份
    "IT-B04-458": "P1",  # 异步搜索不能替换另一个角色已选客户
    "IT-B01-976": "P1",  # 合作方重新选择
    "IT-B08-345": "P1",  # 合约剩余应收可见
    "IT-B08-346": "P1",  # 还款期次可见
    "IT-C01-646": "P1",  # 不展示内部标识
    "IT-A01-128": "P1",  # 库存入口可达性
    "IT-SYS07-097": "P2",  # 缩放写入 CSS 变量
    "IT-SYS07-347": "P2",  # 手机记录的展开收起与可选列切换
    "IT-SYS07-373": "P2",  # 手机多列表独立筛选与计数
    "IT-SYS07-375": "P3",  # 仅检查工具栏布局，导出请求在业务页验证
    "IT-SYS07-376": "P2",  # 桌面筛选区展开和收起
    "IT-SYS12-332": "P1",  # 共享变更在 CI 和影响不明时须保留完整回归
    "IT-SYS12-333": "P1",  # 共享列表跨域选测不得漏掉使用页面
    "IT-SYS12-334": "P1",  # 手机共享组件与显式指定测试均须覆盖
    "IT-C01-154": "P2",  # 已合并客户的状态筛选
    "IT-SYS10-024": "P2",  # 筛选标签检查
    # 混合场景按实际断言裁定，避免把整单取消和资金汇总当成普通分页。
    "IT-B01-515": "P0",  # 订单可见范围
    "IT-B01-1062": "P0",  # 非管理员的导入历史和总数仅限本人批次
    "IT-B01-1063": "P0",  # 无参查询与分页查询必须执行相同的导入批次权限
    "IT-B01-1066": "P0",  # 分润筛选合并响应的列表和卡片都必须遵守本人数据范围
    "IT-C01-261": "P0",  # 客户归属隔离
    "IT-D02-157": "P0",  # 分页不得泄露未授权资金池
    "IT-D02-114": "P0",  # 分资金池核对占用金额
    "IT-D02-244": "P0",  # 工资合计显示与无效汇总阻断
    "IT-D02-247": "P0",  # 工资重试后未登记的占位行不可确认结算
    "IT-D02-249": "P0",  # 分次发放必须核对原期次和实际待发余额
    "IT-D02-253": "P0",  # 同单后续发薪不得按补录流水改写已锁定的人员分润金额
    "IT-D01-225": "P0",  # 收支汇总随条件变化
    "IT-D01-381": "P0",  # 只读员工展开资金明细不能出现写入操作
    "IT-D01-382": "P0",  # 只读员工不得核销对账或更正余额
    "IT-D01-445": "P0",  # 跨期多次校准后的期初与实际余额
    "IT-D01-449": "P0",  # 转校准须核对账户权限、对账状态及后续实盘
    "IT-D01-453": "P0",  # 余额变化后须重新确认，禁止按过期预览转校准
    "IT-D01-457": "P0",  # 已结清押金的剩余金额为零，禁止再次释放或登记损失
    "IT-D01-461": "P0",  # 资金构成扣重、业务期净流入与待核销金额
    "IT-B05-063": "P0",  # 押金损失不重复计入
    "IT-B05-033": "P0",  # 跨单历史返点归属
    "IT-SYS07-318": "P0",  # 断连后只核对原草稿
    "IT-E01-222": "P1",  # 月报日期区间校验
    "IT-E01-196": "P1",  # 路由可达性
    "IT-B01-938": "P1",  # 订单详情失败重试
    "IT-B04-477": "P1",  # 游戏渠道可选性
    "IT-B04-084": "P1",  # 导出部分失败
    "IT-B04-467": "P1",
    "IT-B04-468": "P1",
    "IT-D05-107": "P3",  # 登记弹窗栏数
    "IT-SYS02-010": "P3",  # 库存状态配色
    "IT-SYS02-006": "P2",  # 日期显示精度
    "IT-SYS01-102": "P3",  # 团队空态文案
    "IT-SYS01-243": "P2",  # 键盘操作
    # 核心流程中的展示、辅助操作和配置同步分别判级。
    "IT-B01-628": "P3",  # 新建按钮位置
    "IT-B01-630": "P2",  # 加载占位
    "IT-B01-546": "P1",  # 自定义板块
    "IT-B01-358": "P3",  # 备注样式
    "IT-B01-170": "P2",  # 板块改名同步
    "IT-B02-077": "P2",  # 在手天数提醒
    "IT-B04-565": "P2",  # 可访问区域
    "IT-B04-242": "P3",  # 交付操作人宽度
    "IT-B04-170": "P3",  # 执行操作人宽度
    "IT-B04-537": "P2",  # 响应式字段
    "IT-B06-027": "P2",  # 费用标题跟随配置
    "IT-B06-009": "P2",  # 缺少配置时回退标题
    "IT-B07-022": "P2",  # 提号费用卡片
    "IT-B07-020": "P2",  # 提号标题回退
    "IT-B07-021": "P3",  # 统一术语
    "IT-C01-431": "P3",  # 标题层级和对齐
    "IT-D01-418": "P2",  # 读屏定位
    "IT-D01-257": "P2",  # 统计占位
    "IT-D02-237": "P3",  # 工资标题层级
    "IT-SYS01-174": "P3",  # 品牌布局
    "IT-SYS02-031": "P2",  # 交付方向文案
    "E2E-B01-023": "P0",  # 丢失回执后重试
    "E2E-B06-006": "P0",  # 订单买入金额两表同步且仅提交一次并回读
    "E2E-B06-007": "P2",  # 操作菜单顺序
    "E2E-D02-027": "P2",  # 押金客户搜索
    "E2E-D02-018": "P1",  # 新建客户再搜索
    "E2E-SYS07-011": "P2",  # 弹窗拖动和缩放
    "E2E-SYS07-012": "P2",
    "E2E-SYS07-013": "P2",
    "E2E-SYS07-027": "P1",  # 从利润报表进入详情
    "E2E-SYS07-033": "P0",  # 金额零值和亏损区分
    "E2E-SYS07-035": "P2",  # 手机设置导航、刷新和返回，只检查编辑入口，不保存配置
    "E2E-SYS07-070": "P0",  # 对账有效差异、校准更正和异常划转
    "E2E-SYS07-101": "P3",  # 客户和合作方详情的双列对齐和长文本换行
    "E2E-SYS12-009": "P0",  # 最新利润分润
    "E2E-SYS12-010": "P2",  # 已读时机
}

# 状态码必须是拒绝访问断言，金额、条数恰好为 401/403 不触发。
BROWSER_DENIAL = re.compile(r"\bexpect\([^;\n]*?\.status\(\)\)\.toBe\(40[13]\)")
ACCESS_BOUNDARY = re.compile(
    r"does_not_leak_foreign|only_selected_account_and_conversation|mismatched_chat_is_never_uploaded|"
    r"checks_origin_and_requires_bound_session|limit_financial_rows_to_authorized_pools|"
    r"切换用户后旧用户|不签发授权码|仅向本机回传一次性授权码|不包含账号或令牌|"
    r"撤权后不能返回旧缓存|不会复用上一用户的缓存|"
    r"owner_scope|user_scope|pool_scope|customer_scope|operator_scope|scoped_(?:finance|user|business)|"
    r"scope_excludes|restricted_user|bypass_sync_task_scope|cannot_access|foreign_customer|requires_full_data_scope|"
    r"requires_auth\b|jwt_secret|口令绝不能|无微信查看权限|无报表权限|只授予管理员|"
    r"只能查看会话|不能更改开关|只认授权池|只加载当前登录用户|不得解除|不返回密钥", re.I,
)
ACCOUNTING = re.compile(
    r"monthly_?pnl|business_pnl|commission_total|commission_pages_keep_filtered_totals|"
    r"commission_only_returns_the_logged_in_user|existing_order_allocations|"
    r"event_contribution_cancel|event_totals_skips_unposted|recovery_valuation|"
    r"installment_payment_after_sale_month|recovered_installment_can_allocate|"
    r"preserves_payroll_current_period|rejects_existing_future_payroll|replace_pending_payroll_policy|"
    r"分润对账.*(?:按订单汇总|导出必须跟随)|分润收益|返点金额|售出金额只取|运营费用列|不在运营费用重复计|"
    r"登记业务押金|金额精度|重复扣款|重复记账|重复支付|重复写入|不得重复计|"
    r"应付工资|工资实发|收支汇总|押金占用金额|取消分期订单", re.I,
)
# 同一模块内区分业务结果、主流程和辅助交互。功能编号只用于归档。
# 资金写入约束、未收金额和账簿归属优先于分页、查询及展示。
FINANCIAL_INTEGRITY = re.compile(
    r"cancel_reverses_cost|cancellable_amount_accumulates|sale_installment_plan_reflects_supplied_per_period|"
    r"stock_installment_retry_returns_same_contract|excluded_from_confirmed_total|posts_reviewed_amounts|"
    r"分润余数|分润待调整订单|工资期次不匹配|分期服务费计算失败|大额支出合计保留分位|"
    r"资金明细合计按收入支出分别汇总|合计取服务端.*不与当页明细相加|"
    r"总应收\s*=|大额剩余应收|应收与已收取服务端合计|总收入/总支出|流水合计完全由服务端|"
    r"金额与笔数都取服务端|押金列表渲染金额与剩余|无效收支方向|自动入账|"
    r"部分损失后的押金不能编辑|已发工资流水只显示锁定|禁止基于旧工资操作|禁止操作上一期工资|"
    r"payment_retry_and_settlement|pending_payment_reserves_capacity|pay_on_delivered_contract|"
    r"payment_amount_is_business_error|positive_amounts_are_business_errors|installment_full_lifecycle|"
    r"installment_scope_follows_order_owner|dg_not_allowed_installment|unconfigured_order_blocks_payment|"
    r"deposit_held_(?:total|uses_today)|deposit_(?:defaults_to_business|lands_in_studio)_ledger|"
    r"changing_business_deposit_to_studio|partial_loss_has_priority|(?:return|lose)_deposit_marks_lost|"
    r"return_deposit_partial|retired_deposit_cancellation|rebate_service_respects_order_scope|"
    r"get_rebate_scope_hidden|(?:lose_deposit|return_deposit|reconciliations_pool_id)_not_visible|"
    r"reconciliation_snapshots_difference|resolve_reconciliation_requires_open|"
    r"summary_(?:counts_only_manual_flows|excludes_order_event_flows|paginates_items_without_changing_totals)|"
    r"finance_overview_uses_server_side_totals|rule_backfill_skips_locked_order|order_write_and_pool_disable|"
    r"order_date_shift_and_(?:new_deposit|deposit_return)|rebate_service_and_order_date_edit", re.I,
)
CRITICAL = re.compile(
    r"越权|未授权|权限绕过|泄露|不回显密钥|防重|重复提交|重复入账|幂等|冲销|"
    r"资金流水|收入流水|余额|利润|分润比例|退款|划转|收款|核算|坏账|回库|押金登记|"
    r"精确到分|金额.*(?:显示错误|不一致|精度|舍入|超限|溢出)|浮点尾差|"
    r"(?:建单|售出|交付|入库|出库|发放|分润|返点|押金).*(?:落库|流水|回滚|重复写|禁止发放|生成现金|不提交旧)|"
    r"security|unauth|leak_secret|forbidden|permission|password_hash|token_leak|"
    r"idempoten|double_submit|state_machine|ratelimit|cashflow|profit|balance|"
    r"refund|reversal|rolls?_back|rollback|transfer|money|decimal|migration|release_plan|"
    r"格式化订单售出金额|金额.*(?:四舍五入|保留分位精度)|支出合计保留分位精度|"
    r"小数字符串超过两位时按四舍五入|超过剩余金额时拒绝|多合约.*夹底后求和|"
    r"金额(?:缺失|异常)|金额.*(?:整数位数上限|拒绝超过两位小数)|正金额规则拒绝负零|"
    r"不提交旧(?:订单|草稿|账号)|资金操作不可提交|default_requires_overdue_and_keeps_unpaid|"
    r"login_success_returns_token|token_payload_without_db_record|"
    r"(?:建单|供货方|工资|奖金|押金|交易|收支|订单|发薪|付款|入库|售出).*(?:回执丢失|重试).*请求键|重试沿用押金请求键|核单仅使用已发送的请求快照|"
    r"原账户不可见时不得继续登记|工资发放明细不提供撤销|"
    r"旧账号改密.*新账号|凭证失效.*会话|缺少当前密码时立即拒绝|"
    r"does_not_send_saved_token|no_replay_after_send|sell_one_stock_only_once|only_one_sell_event|only_one_succeeds|"
    r"simultaneous_offsale_has_one_result|compete_on_same_order|edit_same_record_without_overwrite|"
    r"retries.*create_one_(?:record|contract)|serializes_competing_writes|"
    r"waiver_retry|remaining_receivable|remaining_clamps_after_waiver|"
    r"payroll_period_change_bridges_without_overlaps|status_after_(?:return|loss)_|"
    r"只扣一次|重复确认只发送一次|防止重复操作|重复点击只创建一次|重复处置|"
    r"分润超额|重复账户编号|损失超过|损失金额缺失|押金损失登记|结清部分退回|"
    r"工作室收入登记|登记返点|返点登记后|关联收入|提交差异并核销|直接对平|"
    r"订单导入.*撤回|重复订单可跳过|确认入库|取消库存.*流水|系统出库|"
    r"拒绝负数|负数保留负号|普通员工.*看不到.*资金|"
    r"retry.*(?:duplicate|original|replay)|replaying_creation|duplicate_(?:posting|income|contract|stock|intake|recovery)|"
    r"unsold_duplicate|duplicate_guard|negative_(?:amount|event_amount|final_period)|"
    r"remaining_(?:never|equals|subtracts)|settle_early|early_settlement|waiv.*(?:schedule|contract)|"
    r"overpaid|pay_without_period|first_unpaid|bad_debt|payroll.*(?:carry|negative|bonus)|"
    r"(?:create|update)_rebate_(?:buy|sell|restores)|rebate_edit_rejects_missing_links|"
    r"rule_effective_periods|company_rate|remainder_goes_to|personnel_(?:pool|rate)|amount_on_loss|"
    r"reconciliation_rejects_duplicate|cancel_returned_deposit|"
    r"upgrade.*(?:refuses|preserves|without_loss)|release_receipt_is_atomic|"
    r"jwt|bearer|revoke.*token|token.*(?:invalid|expir|revok)|role_disable|existing_session|"
    r"cannot_(?:read|write|assign|access)|cross_order|concurrent|serializes_with|"
    r"restore.*backup|backup.*before|database_reset|order_number.*unique|duplicate_order|"
    r"retries_return_same|retry.*(?:once|same_key)|books_once|without_cashflow|"
    r"payroll.*(?:lock|payment|settle)|salary.*(?:lock|settle|deduction|paid|payment)|"
    r"allocation.*(?:amount|rate|remainder|adjustment|finished_contract)|overallocated|"
    r"remainder.*(?:share|selected|configured|loss)|(?:cancel|sell|deliver).*installment|"
    r"stock_sale|system_offsale|cancel_event|sale.*cancel|cancel.*sale|reopen.*active|"
    r"(?:create|update|delete|return|settle|void)_(?:rebate|deposit|reconciliation|installment|order)(?:$| |_(?:rejects_duplicate|posts|persists|locks))|"
    r"(?:rebate|deposit).*(?:loss|correction|locked|replay|unreleased|syncs_event|exceed)", re.I,
)
# 只对断言提取的结果做匹配，避免把准备数据时构造的金额当作测试目标。
CRITICAL_RESULT = re.compile(
    r"\b(?:transition|ORDER_TRANSITIONS|ACCOUNT_TRANSITIONS|INSTALLMENT_TRANSITIONS|"
    r"in_transit_cost_by_entry_date|cash_balance|net_profit|principal|allocation_rate|payable|remaining_principal|"
    r"total_in|total_out|total_receivable|total_received|deposit_held_total|remaining_amount|returned_amount|lost_amount|"
    r"rebate_income|total_income|total_expense|paid_amount|amount_cents|order_profit|"
    r"ORDER_STATUS_CONFLICT|PayrollOrderLock)\b|"
    r"\b(?:amount|income|expense|profit|balance|commission|received|waived|outstanding)"
    r"""["'\]]*\s*(?:==|!=|>=|<=|\.toEqual|\.toBe)""", re.I,
)
# 仅用于识别兜底 P1 的原因，不覆盖已有的辅助交互及视觉分级。
RECOVERY_AND_DATA_FLOW = re.compile(
    r"同一帧重复确认|viewer 无权|admin 有权|历史押金不再显示取消入口|"
    r"旧响应|旧请求|旧数据|旧缓存|不显示旧|不展示旧|不返回旧|旧列表|旧快照|过期结果|写失效|"
    r"不伪装成零|不显示为零|不显示可信的零|不猜测金额|不猜测编号|未配置公司比例|未配置的订单|"
    r"加载失败展示错误|加载失败时展示错误|失败.*可重试|失败.*保留输入|响应缺失|响应不完整|失败.*重新加载|"
    r"重试后恢复|重试后允许|断网恢复|重新连接|重新启用|联网后|断连保留|断开不会显示已连接|"
    r"模块失败|预加载脚本|预加载失败|模块加载失败|动态 import 失败|ChunkLoadError|整页重载|脚本更新请求超时|"
    r"降级 UI|不暴露错误明细|恢复 children 渲染|切换到对应页面|无白屏|重定向到工作台|"
    r"表单字段|字段启用时|字段停用|字段渲染|自定义字段|必选项|不接受纯空白|不能仅输入空白"
)

# 主流程优先于同一场景中的辅助交互，辅助交互优先于视觉细节。
MAIN_FLOW = re.compile(
    r"(?:列表|收支)加载失败|请求失败|响应异常|无法加载|无法打开|读取失败|"
    r"登记弹窗|补关联|操作人.*回填|切换期次|合约详情|切换合约|可编辑并回填|"
    r"保存|提交|删除|导出|导入|新建|新增|校验|写入|登录|权限|撤回|合并|覆盖|草稿|"
    r"总量与本人操作量|确认一致后|按业务类型隔离|主数据失败|断网恢复|恢复连接|"
    r"建单流程|切换身份|角色分配|停用用户|重置密码|上传|下载|"
    r"必填|禁用|阻止|拦截|并发|切换账号|不同账号|错单|不能关联|数据异常|"
    r"create|update|delete|submit|export|import_|validation|rejects?|forbidden|"
    r"change_password|login_|logout_|reset_password|upload_|download_|"
    r"required|restore|overwrite|invalid_|cannot_|must_not|access_control", re.I,
)
AUXILIARY = re.compile(
    r"bounded_batches|without_query_per_task|queries_do_not_grow_per|supports_limit_and_offset|"
    r"reuses_game_lookup|does_not_load_every_account|does_not_query_account_scope_per_row|"
    r"说明通过问号查看|模糊检索操作人|右滑.*关闭|下拉.*阈值.*刷新|末页.*回到仍有数据的页|"
    r"先显示表头|显示表头和加载状态|先显示客户表头|显示加载状态|渲染加载态|有数据时渲染表格行|"
    r"显示空状态|空列表显示暂无|显示中文|渲染中文标签|渲染：类型标签|显示启用和停用|中文名称搜索|"
    r"千分位|按两位小数展示|金额走统一格式化|不显示 NaN|说明通过问号展示|显示采集助手的版本号|"
    r"渲染 8 个方向缩放手柄|点击触发 onClick|渲染确认子节点|取消」走显式|回落到 ModalCancelContext|"
    r"顶栏用户中心入口|侧栏渲染全部导航入口|移动端底部入口顺序|深链到对应子页|渲染标题、返回按钮|"
    r"下拉只渲染可见选项|显示搜索入口|展开后仍可查看|只发一次网络请求|只触发一次后台刷新|页面计时|"
    r"末页.*回到有效页|按页加载并可切换第二页|还款客户.*进入客户详情|还款客户可打开|"
    r"返回合约列表|点击.*进入客户详情|可独立重试|打开其它业务弹窗不残留旧错误|"
    r"拖动：|可拖拽缩放|拖拽弹窗|焦点移到|焦点跟随|键盘可达|按 Esc|按下 Escape|"
    r"账号复制|查看并复制|下拉更新|二次深链|收起主导航|aria-current|供读屏用户|"
    r"按页签切换|点击顶部页签|刷新当前客户页签|导航顺序|页签.*加载耗时|"
    r"默认进库存中心|保持弹窗位置|编辑区.*定位|"
    r"查看完整文本|错误空态|错误滚动|默认页签|空时间显示|未知状态回落|"
    r"格式化日期|日期格式化|月日补零|默认焦点|虚拟列表|可访问性|"
    r"按需加载|缓存命中|命中缓存|减少重复查询|不重复请求|重复扫描|不重复加载|"
    r"query_count|query_budget|avoids_n_plus_one|without_n_plus_one|constant_queries|"
    r"batch_loads|loads_once|reads_once|single_query|only_one_query|without_requery|"
    r"连续重试只发一次请求|点击分润对账订单号查看|可关闭真实用户中心弹窗|"
    r"分润通知.*跳转|只打开密码表单|状态.*显示中文|显示中文状态|"
    r"打开详情失败时提示|提示缺失的|提示错误信息|查看历史记录|展开详情|收起详情|翻页|"
    r"展开和收起|每页条数|弹窗内滚动|分页|筛选|排序|已读|关键词|关键字|"
    r"搜索结果|搜索无结果|点击搜索|搜索词|按名称搜索|搜索选择|搜索条件|搜索框|搜索建议|"
    r"客户搜索|订单搜索|搜索客户|搜索订单|搜索合作方|搜索员工|搜索来源订单|模糊匹配|"
    r"滚动位置|滚动查看|下拉刷新|下拉展开|切换页签|切换标签页|返回列表|返回分期列表|"
    r"弹窗缩放|缩放：|拖动弹窗|弹窗拖动|拖动滑|键盘操作|快捷键|按回车|自动聚焦|"
    r"复制到剪贴板|一键复制|清空条件|重置条件|日期范围切换|悬停|悬浮提示|"
    r"错误码.*提示|无响应体.*可读文案|显示占位名称|保留滚动|长选项.*截断|"
    r"pagination|page_size|filter|sort_order|mark_read|newest_first|keyword_search|"
    r"search_by_(?:name|customer|code)|sorts_by|tooltip|keyboard_shortcut|scroll_position", re.I,
)
PRESENTATION = re.compile(
    r"亮色模式.*白底容器|暗色模式.*深色容器|默认屏宽下 tabPosition|调用方弹层类名|"
    r"显式 tone 覆盖 auto 推断|传入 color 时覆盖 statusColor|追加强调类名|带分隔线|默认 tone=plain|按正负自动上色|不参与上色决策|只换卡片语气|"
    r"不渲染空节点|不渲染空段落|不渲染数值节点|不占版面|渲染到动作区|未传 actions 时不渲染动作区|三段齐全|"
    r"顶栏不重复显示页面名称|"
    r"风险态为红|终态为青|完成态为绿|待结算为蓝|空值统一显示|"
    r"默认布局属性|容器限制可用宽度|计算宽度|不嵌套重复卡片标题|"
    r"操作放到展开箭头旁|标题与说明|传入 label 时以 label 为准|"
    r"背景色|文本对齐|纯文案|按钮文案|图标大小|字号大小|边框颜色|"
    r"(?:按钮|标题|文字|标签|图标|背景|边框)颜色|按钮位置|空态文案|间距|字号|字体|圆角|配色|"
    r"透明度|紧凑|图标样式|视觉快照|文字居中|金额右对齐|标题层级|样式类|"
    r"空数据.*(?:文案|空态|emptyText)|默认按钮文案|渲染标题与说明|提供二级容器标题|"
    r"标准宽度|弹层宽度策略|面板宽度内|最长选项确定宽度|滚动边缘效果|完整布局|"
    r"(?:^|[_ ])(?:spacing|typography|font_size|border_radius|color_palette|text_align)(?:$|[_ ])", re.I,
)


def checks_critical_result(body: str, *, javascript: bool) -> bool:
    """只检查结果断言，忽略用例准备阶段的建单、金额和状态设置。"""
    if javascript:
        return any(CRITICAL_RESULT.search(line) for line in body.splitlines() if line.strip().startswith("expect("))
    if not CRITICAL_RESULT.search(body):
        return False
    return any(CRITICAL_RESULT.search(ast.unparse(node.test))
               for node in ast.walk(ast.parse(body)) if isinstance(node, ast.Assert))


def checks_access_denial(body: str, *, javascript: bool) -> bool:
    """检查实际断言，包括摘要未收录的后续断言。忽略 Python 注释和字符串示例。"""
    if javascript:
        return bool(BROWSER_DENIAL.search(body))
    if not any(word in body for word in ("401", "403", "PermissionDenied", "Unauthorized", "Forbidden")):
        return False
    tree = ast.parse(body)
    for node in ast.walk(tree):
        if isinstance(node, ast.Assert):
            for check in ast.walk(node.test):
                if not isinstance(check, ast.Compare) or len(check.ops) != 1:
                    continue
                left, right = check.left, check.comparators[0]
                if isinstance(check.ops[0], ast.Eq) and isinstance(left, ast.Constant):
                    left, right = right, left
                if not isinstance(left, ast.Attribute) or left.attr != "status_code":
                    continue
                if isinstance(check.ops[0], ast.Eq):
                    values = [right]
                elif isinstance(check.ops[0], ast.In) and isinstance(right, (ast.Tuple, ast.List, ast.Set)):
                    values = right.elts
                else:
                    continue
                if values and all(isinstance(v, ast.Constant) and v.value in (401, 403) for v in values):
                    return True
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr in ("raises", "assertRaises"):
            if node.args and ast.unparse(node.args[0]).split(".")[-1] in ("PermissionDenied", "Unauthorized", "Forbidden"):
                return True
    return False


def case_review_key(identifier: str, body: str) -> str:
    """同名用例改写后重新走自动判级，避免沿用旧断言的复核结论。"""
    return hashlib.sha256(f"{identifier}\0{body}".encode()).hexdigest()[:20]


def load_case_reviews() -> dict[str, tuple[str, str, str]]:
    reviews = {}
    with Path(__file__).with_name("case_priority_reviews.csv").open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            case_id, level = row["测试编号"], row["优先级"]
            if (case_id in reviews or level not in {"P0", "P1", "P2", "P3"}
                    or not re.fullmatch(r"[0-9a-f]{20}", row["用例摘要"]) or not row["复核依据"].strip()):
                raise ValueError(f"优先级复核记录重复或无效：{case_id}")
            reviews[case_id] = (row["用例摘要"], level, row["复核依据"])
    return reviews


def uses_default_priority(case_id: str, title: str, identifier: str) -> bool:
    """仅在已判为 P1 时调用，区分明确的主流程与待复核的默认等级。"""
    scenario = f"{title} {identifier}"
    return case_id not in CASE_OVERRIDES and not (MAIN_FLOW.search(scenario) or RECOVERY_AND_DATA_FLOW.search(scenario))


def case_priority(case_id: str, feature: str, title: str, identifier: str, denies_access: bool = False,
                  *, critical_result: bool = False) -> str:
    if denies_access:
        return "P0"
    if case_id in CASE_OVERRIDES:
        return CASE_OVERRIDES[case_id]
    scenario = f"{title} {identifier}"
    if (critical_result or ACCESS_BOUNDARY.search(scenario)
            or ACCOUNTING.search(scenario) or FINANCIAL_INTEGRITY.search(scenario) or CRITICAL.search(scenario)):
        return "P0"
    if MAIN_FLOW.search(scenario):
        return "P1"
    if AUXILIARY.search(scenario):
        return "P2"
    if PRESENTATION.search(scenario):
        return "P3"
    return "P1"
