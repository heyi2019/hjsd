#!/usr/bin/env python3
"""shared 层防膨胀门禁：守住「只放真共享原语」这条四层模型命脉。

为什么需要：importlinter 契约②只挡住「shared 依赖业务域」（判据第 3 条），
但挡不住有人图省事把一个域的专属逻辑丢进 shared（判据第 1、2 条）。
一旦发生，shared 会退化成新的垃圾桶层，四层模型的价值归零。

两条检查：
1. 白名单：shared 各级模块必须全部登记在 REGISTRY，新增模块需显式写明归位理由；
2. 引用闭包：每个模块必须被 ≥2 个业务域经「直接或传递」引用
   （用 AST 建 shared 内部依赖图求传递闭包，避免 form_field_value 这类
   被上层原语间接共用的二级模块被误报为死代码）。

退出码：0 通过 / 1 违规。零副作用、不连库、CI 可安全执行。
"""
from __future__ import annotations

import ast
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[2]
SHARED = BACKEND / "app" / "shared"
APP = BACKEND / "app"

# 归位理由简表：新增模块必须在此登记，否则门禁红。
REGISTRY: dict[str, str] = {
    "cashflow_totals": "订单金额、资金流水与经营报表共用日汇总就绪判定",
    "team_scope": "业务、客户、资金、设置与工作台共用请求和后台会话的团队数据隔离规则",
    "ai.openai_channel": "settings 助手交换与 workbench、customers 模型调用共用的 TLS 密文通道",
    "ai.openai_network": "settings 出口授权、workbench 作图和找号、customers 微信分析共用的连接策略",
    "ai.ai_training": "settings 管理专项样本，workbench 与 customers 仅检索已启用示例",
    "ai.ai_usage": "AI 用量观察与费用口径，customers 微信获客和 workbench 找号共用",
    "amount_search": "金额区间检索纯函数，business(订单/库存)与 finance(资金中心)共用",
    "audit": "写路径审计留痕，被全部写域共用",
    "business_numbering": "业务编号发放，business/finance 共用",
    "business_period": "业务期间口径，settings(期末日配置)与 workbench(看板)共用",
    "deposit_amounts": "资金押金台账与工作台押金提醒共用的未释放本金计算",
    "forms.form_field_rules": "表单字段校验规则，business/finance 共用",
    "options.fixed_option_codes": "固定 OptionSet 编码常量，business(公司分润)/settings(选项字典)/workbench(提醒) 共用",
    "forms.form_field_value": "单值校验纯函数，经 form_values/form_field_rules 间接服务多域",
    "forms.form_values": "form_extra 读写，business/customers/finance/operations/settings 共用",
    "forms.payment_proof": "凭证输入与表单必填、启停校验，business 和 finance 共用",
    "games.game_catalog_names": "游戏资料皮肤价值匹配与 AI 作图目录索引共用的名称归一化",
    "games.game_terms": "游戏术语合并与释义，workbench 找号、作图和 customers 微信分析共用",
    "games.game_references": "游戏与渠道编码、历史名称映射，business/settings 共用",
    "games.game_knowledge": "游戏知识、皮肤价值和参考图索引，settings 维护、workbench 和 customers 读取",
    "orders.installment_customers": "分期合约客户与售出买家归属，business、customers、operations 共用",
    "orders.installment_overdue": "分期逾期判断和展示状态，business、customers、workbench 共用",
    "duplicate_payment": "订单及资金登记共用的短时重复识别和确认，依赖幂等记录事务",
    "idempotency": "写入幂等提交键，business 与 finance 共用",
    "orders.installment_amounts": "分期应收款口径，business/customers 共用",
    "notification_writes": "business 分润通知和 workbench 库存、分期、押金提醒共用的批量编号与写入",
    "notification_rules": "business 分润、finance 凭证和 workbench 提醒共用接收规则及展示配置",
    "numbering": "通用编号序列发放，business/customers/finance/settings/workbench 共用",
    "operation_operators": "操作人归并，business/customers/finance 共用",
    "operator_display": "批量读取并展示操作人姓名，订单明细与资金流水、返点共用",
    "options.option_archive": "保留历史字典项，供字典管理及订单展示与导出共用",
    "options.option_codes": "可配置选项和主数据的并发安全编码分配，business/settings 共用",
    "options.option_store": "settings 训练和知识库、workbench 找号共用系统选项的初始化和事务行锁",
    "options.option_snapshots": "字典编码与历史名称解析，订单及设置导出共用",
    "options.option_status": "业务选项、客户及合作方来源和资金账户类型的停用校验",
    "orders.amount_scope": "整单资金可见范围，供业务台账、库存和经营报表共用",
    "orders.order_access": "订单只读访问与可见性查询，business/customers/finance 共用",
    "orders.order_amounts": "订单收入/支出/利润唯一权威，business/customers/finance/operations 共用",
    "orders.order_extra_values": "合并订单、库存与历史快照的扩展字段，business/operations 共用",
    "orders.order_filters": "订单日期、负责人和操作人范围筛选，business/customers/workbench 共用",
    "orders.order_noncash": "分期回收的非现金收支，经订单金额口径供多业务域共用",
    "orders.order_profit_recognition": "订单利润核算日期，订单台账、客户利润和经营报表共用",
    "orders.order_sale": "订单售出日期口径，business、operations 和 workbench 共用",
    "orders.party_search": "订单客户及合作方检索权限条件，business、finance 共用",
    "orders.profit_allocation": "订单分润资格判定，business 和 workbench 共用",
    "orders.rebate_postings": "已入账返点与凭证校验，由订单详情、利润核算和经营报表共用",
    "orders.rebate_links": "返点审计关联校验，由 finance 和订单金额口径跨域共用",
    "payroll_cashflows": "工资发放及冲销识别，资金和审计共用",
    "reminder_config": "业务提醒配置读写与校验，settings(选项字典)/workbench(通知与看板) 共用",
    "report_snapshot": "资金总览与经营报表共用鉴权和多次读取的一致事务快照",
    "scope": "负责人和资金账户数据范围判定，六个业务域共用",
    "user_identity": "登录改名前后的历史操作人归属，供 business、customers、finance、settings、workbench 共用",
}

# 2026-11-19 域归并后与 .importlinter 的 L3 业务域对齐（对齐前端 6 导航 key）。
# 旧名（orders/funds/installments/customer_center/...）已全部并入这六个顶层域，
# 若不更新此表，shared 引用会因 top 目录不匹配被误判为 0 引用（门禁假红）。
DOMAIN_PREFIXES = (
    "business", "customers", "finance", "operations", "settings", "workbench",
)


def _module_name(path: Path) -> str:
    return ".".join(path.relative_to(SHARED).with_suffix("").parts)


def _imports_of(path: Path, modules: set[str]) -> set[str]:
    """按包限定名识别直接导入和从子包导入的共享模块。"""
    imports: set[str] = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"), filename=str(path))):
        if isinstance(node, ast.ImportFrom):
            base = node.module or ""
            if node.level:
                package = ("app", *path.relative_to(APP).parts[:-1])
                base = ".".join((*package[:len(package) - node.level + 1], base)).rstrip(".")
            names = [base, *(f"{base}.{alias.name}" for alias in node.names)]
        elif isinstance(node, ast.Import):
            names = [alias.name for alias in node.names]
        else:
            continue
        imports.update(name.removeprefix("app.shared.") for name in names if name.startswith("app.shared."))
    return imports & modules


def main() -> int:
    modules = {_module_name(p) for p in SHARED.rglob("*.py") if p.stem != "__init__"}
    errors: list[str] = []

    unregistered = sorted(modules - REGISTRY.keys())
    if unregistered:
        errors.append(f"未登记的 shared 模块（需在 REGISTRY 写明归位理由）：{unregistered}")
    stale = sorted(REGISTRY.keys() - modules)
    if stale:
        errors.append(f"REGISTRY 已登记但磁盘不存在（删模块须同步此表）：{stale}")

    domain_refs: dict[str, set[str]] = {m: set() for m in modules}
    internal: dict[str, set[str]] = {m: set() for m in modules}
    for path in APP.rglob("*.py"):
        rel = path.relative_to(APP)
        top = rel.parts[0]
        shared_imports = _imports_of(path, modules)
        if top == "shared":
            if len(rel.parts) >= 2 and rel.stem != "options.__init__":
                internal[_module_name(path)] = shared_imports
            continue
        if top not in DOMAIN_PREFIXES:
            continue
        # 业务域文件直接 import 了哪些 shared 模块，就把该域记为这些模块的消费者。
        for target in shared_imports:
            if target in domain_refs:
                domain_refs[target].add(top)

    # 传递闭包：shared 模块 A 引用 B，则 A 的引用域也算 B 的间接消费者。
    # 例如 form_field_value 只被 form_values / form_field_rules 引用，
    # 但后两者被多域共用，故 form_field_value 也应继承这些域。
    # 域集合单调增长，最多 |modules|×|domains| 轮收敛；设上限防止逻辑错误时死循环。
    for _ in range(len(modules) * len(DOMAIN_PREFIXES)):
        changed = False
        for m in modules:
            for dep in internal.get(m, set()):
                if dep in domain_refs and not domain_refs[m].issubset(domain_refs[dep]):
                    domain_refs[dep].update(domain_refs[m])
                    changed = True
        if not changed:
            break

    for m in sorted(modules):
        refs = domain_refs[m]
        if len(refs) < 2:
            errors.append(f"shared.{m} 仅被 {len(refs)} 个业务域引用（{sorted(refs)}），不符「≥2 域共用」判据")

    if errors:
        print("shared 层门禁失败：")
        for e in errors:
            print(f"  - {e}")
        return 1
    print(f"shared 层门禁通过：{len(modules)} 个模块全部登记，且均被 ≥2 个业务域引用")
    return 0


if __name__ == "__main__":
    sys.exit(main())
