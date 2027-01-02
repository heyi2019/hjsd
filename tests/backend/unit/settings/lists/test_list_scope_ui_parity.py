"""LIST-01 列表列「界面 ↔ 注册表」一致性守卫：每个列表面板渲染的列必须与 `lists.scopes` 逐列同名同序。

为什么需要这条守卫：注册表是导出与设置页的唯一事实源，但界面列是各面板自己写的
`ColumnsType` 字面量。两边一旦漂移，测试全绿也发现不了，实际会出两种事故：**

- 界面有、注册表没有 → 该列在设置页配不了、`/xxx/export.csv` 少一列；
- 注册表有、界面没有 → 导出多出一列界面上根本没有的「幽灵列」。

历史事故（2026-11-03 人工审计，21 个作用域查出 4 处）：客户「建立时间」、流水「建立时间」、
订单利润「账号采购成本」漏登记；返点「状态」是幽灵列。

做法：静态解析前端面板源码 —— 定位 `useListViewColumns("<SCOPE>")` 锚点（可能与列数组
分居两个文件，如列定义拆到工厂时），再找之后的第一处 `= [` 数组字面量，按顶层逗号切成列定义，
取 `key:`（优先，派生列的 key 与 dataIndex 不同）否则 `dataIndex:`，取 `title:` 作中文名；
然后与注册表**逐列比对 key 与中文名**。

刻意不覆盖的部分：**自定义列**（`list_custom_columns`）是运行时数据，源码里没有，
按设计只存在于库与接口返回中，不参与本守卫。

解析不到就报错，不静默跳过 —— 假绿比没有守卫更糟。新增面板要在此处登记 `PANEL_SOURCES`。
"""
from __future__ import annotations

import re

import pytest

from app.settings.lists.scopes import LIST_SCOPES, get_scope
import _repo  # 仓库根解析：向上找 pytest.ini，避免写死 parents[N]

_FRONTEND_SRC = _repo.FRONTEND_DIR / "src"

# 作用域 → 渲染该列表的面板源文件（相对 frontend/src），或 (锚点文件, 列数组文件) 二元组。
# 同一文件承载多个列表时（报表 7 个），靠 useListViewColumns 标记定位各自的列数组；
# 列数组被拆到独立工厂且锚点仍留在调用方时（INSTALLMENT），用二元组分别指定两处。
PANEL_SOURCES: dict[str, str | tuple[str, str]] = {
    # 前四轮拆分把列定义下沉到专用 hook 文件；面板壳只剩编排，标记必须跟随列数组。
    "LEDGER": "business/orders/ledger/table/useLedgerColumns.tsx",
    "INVENTORY": "business/inventory/InventoryPanel/list/useInventoryColumns.tsx",
    # 列数组拆到 contractColumns 工厂，useListViewColumns 锚点仍在 controller —— 两文件分离。
    "INSTALLMENT": (
        "business/installments/hooks/useContractTableController.ts",
        "business/installments/components/contractColumns.tsx",
    ),
    "CUSTOMER": "customers/profiles/useCustomerColumns.tsx",  # 列数组已拆到专用 hook，锚点随列定义走
    "COUNTERPARTY": "customers/counterparty/useCounterpartyColumns.tsx",
    "LEAD": "customers/leads/CustomerLeadPanel.tsx",
    "REBATE_DETAIL": "business/shared/rebate/RebateDetails.tsx",
    # 资金中心各 Tab 按功能归位，锚点与列数组同处各自 Tab。
    "CASHFLOW": "finance/cashflow/CashflowTab.tsx",
    "FUND_POOLS": "finance/overview/OverviewTab.tsx",
    "DEPOSITS": "finance/deposits/DepositSection.tsx",
    "PROOF_CHECKS": "finance/reconciliation/ProofCheckPanel.tsx",
    "RECONCILIATIONS": "finance/reconciliation/ReconciliationTab.tsx",
    "STUDIO_COMPARISON": "finance/studio/StudioComparisonPanel.tsx",
    "STUDIO_CASHFLOW": "finance/studio/StudioExpensePanel.tsx",
    "USERS": "settings/users/members/UsersPanel.tsx",
    "GAME_TYPES": "settings/config_center/business_categories/games/GameTypeSettingsPanel.tsx",
    "ORDER_IMPORT_HISTORY": (
        "settings/imports/OrderImportPanel.tsx",
        "settings/imports/OrderImportHistory.tsx",
    ),
    "PAYROLL": ("finance/payroll/PayrollPanel.tsx", "finance/payroll/payrollColumns.tsx"),
    "WECHAT_CONVERSATIONS": ("customers/wechat/WechatPanel.tsx", "customers/wechat/conversations/WechatConversationColumns.tsx"),
    "WEIBO_PRODUCTS": "workbench/weibo_publisher/products/SharedProducts.tsx",
    "AI_USAGE": "settings/ai_acquisition/WechatAiUsagePanel.tsx",
    "TEAMS": "settings/users/teams/TeamsPanel.tsx",
    "CONFIG_POOLS": "settings/config_center/business_categories/fund_accounts/PoolsPanel.tsx",
    "ORDER_TYPES": "settings/config_center/business_categories/order_types/OrderTypesPanel.tsx",
    "GAME_CATALOG": "settings/config_center/business_categories/games/GameCatalogPanel.tsx",
    "OPTION_DICTIONARY": "settings/shared/OptionDictionarySection.tsx",
    "AUDIT_LOG": "settings/audit/useAuditColumns.tsx",
    # 报表视图已从 ReportsPage.tsx 拆到 ./reports/*.tsx（壳文件只剩 Tab 与批量导出），
    # 列定义在各子文件里，映射必须落到子文件，否则这条守卫对 7 张报表形同不存在。
    "RPT_PAYROLL_EXPENSES": "operations/reports/profit/PayrollExpensesReport.tsx",
    "RPT_INVESTMENT": "operations/reports/profit/InvestmentReport.tsx",
    "RPT_MONTHLY_PNL": "operations/reports/profit/MonthlyPnlReport.tsx",
    **{f"RPT_ANALYSIS_{dim.upper()}": "operations/reports/AnalysisReport.tsx" for dim in (
        "game", "channel", "customer", "efficiency", "stock", "age", "risk", "ranking", "performance",
    )},
    "RPT_DAILY_PNL": "operations/reports/daily/DailyPnlReport.tsx",
    "RPT_BUSINESS_PNL": "operations/reports/profit/BusinessPnlReport.tsx",
    "RPT_ORDER_PROFIT": "operations/reports/profit/OrderProfitReport.tsx",
}

# RPT_COMMISSION 同时配置订单汇总、人员明细与导出，且人员 ID 仅用于导出；
# 该配置不适合与单张页面表格逐列比较。
# 专项训练使用卡片，仅提供分页偏好。
TRAINING_SCOPES = {"AI_FINDER_TRAINING", "AI_ARTWORK_TRAINING", "AI_DESCRIPTION_TRAINING", "AI_ACQUISITION_TRAINING"}
NON_ONE_TO_ONE_SCOPES = {"RPT_COMMISSION", *TRAINING_SCOPES}

_ARRAY_DECL = re.compile(r"=\s*\[")


def _array_body(text: str, start: int) -> str:
    """返回 `[` 起到配对 `]` 之间的正文（跳过字符串里的括号）。"""
    depth = 0
    quote: str | None = None
    escape = False
    for index in range(start, len(text)):
        char = text[index]
        if quote:
            if escape:
                escape = False
            elif char == "\\":
                escape = True
            elif char == quote:
                quote = None
            continue
        if char in "\"'`":
            quote = char
        elif char == "[":
            depth += 1
        elif char == "]":
            depth -= 1
            if depth == 0:
                return text[start + 1 : index]
    raise AssertionError("列数组没有闭合的 `]`")


def _split_items(body: str) -> list[str]:
    """按顶层逗号切出数组元素（括号/花括号/字符串内部不切）。"""
    items: list[str] = []
    buffer: list[str] = []
    depth = 0
    quote: str | None = None
    escape = False
    for char in body:
        if quote:
            buffer.append(char)
            if escape:
                escape = False
            elif char == "\\":
                escape = True
            elif char == quote:
                quote = None
            continue
        if char in "\"'`":
            quote = char
        elif char in "([{":
            depth += 1
        elif char in ")]}":
            depth -= 1
        if char == "," and depth == 0:
            items.append("".join(buffer))
            buffer = []
            continue
        buffer.append(char)
    tail = "".join(buffer).strip()
    if tail:
        items.append(tail)
    return [item.strip() for item in items if item.strip()]


def _collect_columns(items: list[str], found: list[tuple[str, str | None]]) -> None:
    """递归收集列定义；`...(cond ? [] : [{...}])` 这类条件列展开后再取。"""
    for item in items:
        if item.startswith("..."):
            # 条件列的 render 也可能创建数组；只扫描外层分支，避免把单元格数据当成列。
            start = item.find("[")
            while start >= 0:
                branch = _array_body(item, start)
                _collect_columns(_split_items(branch), found)
                start = item.find("[", start + len(branch) + 2)
            continue
        key = re.search(r'\bkey:\s*(?:mobile\s*\?\s*"[^"]+"\s*:\s*)?"([^"]+)"', item) or re.search(
            r'dataIndex:\s*"([^"]+)"', item
        )
        label = re.search(r'title:\s*"([^"]+)"', item)
        assert key, f"读不出列键（列定义写法超出解析器能力，请调整本测试）：{item[:160]}"
        found.append((key.group(1), label.group(1) if label else None))


def _analysis_metrics(source: str, name: str) -> list[tuple[str, str]]:
    """按声明顺序展开报表指标数组，支持引用其他指标组。"""
    if name.startswith("["):
        body = _array_body(name, 0)
    else:
        declaration = re.search(rf"\bconst\s+{re.escape(name)}\s*=\s*\[", source)
        assert declaration, f"找不到指标组 {name}"
        body = _array_body(source, declaration.end() - 1)
    columns = []
    for item in _split_items(body):
        spread = re.fullmatch(r"\.\.\.(\w+)", item)
        if spread:
            columns.extend(_analysis_metrics(source, spread[1]))
        else:
            metric = re.fullmatch(r'\[\s*"(\w+)"\s*,\s*"([^"]+)"\s*\]', item)
            assert metric, f"{name} 包含无法解析的指标：{item}"
            columns.append((metric[1], metric[2]))
    return columns


def panel_columns(scope: str) -> list[tuple[str, str | None]]:
    """按源码顺序返回该作用域在界面上的 [(列 key, 中文名)]。

    锚点后可能有非列数组（如筛选下拉的分组选项），逐个尝试：
    跳过解析不出列键的数组，取第一个全部条目都带 key/dataIndex 的。
    """
    source = PANEL_SOURCES[scope]
    anchor_file, columns_file = source if isinstance(source, tuple) else (source, source)
    anchor_text = (_FRONTEND_SRC / anchor_file).read_text(encoding="utf-8")
    if scope.startswith("RPT_ANALYSIS_"):
        assert 'useListViewColumns(`RPT_ANALYSIS_${dimension.toUpperCase()}`)' in anchor_text
        dimension = scope.removeprefix("RPT_ANALYSIS_").lower()
        descriptions_start = anchor_text.find("const descriptions = {")
        assert descriptions_start >= 0, "AnalysisReport.tsx 缺少 descriptions 声明"
        description = re.search(
            rf'^  {dimension}: \["[^"]+", "([^"]+)", "[^"]+", (.+)\],?$',
            anchor_text[descriptions_start:], re.M,
        )
        assert description, f"缺少报表维度 {dimension}"
        heading, metrics = description.groups()
        return [("name", heading), *_analysis_metrics(anchor_text, metrics)]
    marker = f'useListViewColumns("{scope}"'
    anchor = anchor_text.find(marker)
    assert anchor >= 0, f"{anchor_file} 里没有 {marker}：作用域改名或面板换实现时要同步本测试"
    # 列数组与锚点同文件时从锚点后找；分离时列数组文件从头找。
    text = anchor_text if columns_file == anchor_file else (_FRONTEND_SRC / columns_file).read_text(encoding="utf-8")
    search_from = anchor if columns_file == anchor_file else 0
    errors: list[str] = []
    for declaration in _ARRAY_DECL.finditer(text, search_from):
        found: list[tuple[str, str | None]] = []
        try:
            items = _split_items(_array_body(text, declaration.end() - 1))
            _collect_columns(items, found)
        except AssertionError as exc:
            errors.append(str(exc))
            continue
        if found:
            if scope == "GAME_CATALOG":
                # 仅 PC 读取列配置。单独核对 H5 词条状态，PC 的其他条件列仍须逐列匹配。
                registry = get_scope(scope)
                assert registry and registry.desktop_only
                assert f'{marker})' in anchor_text
                mobile_terms = [item for item in items if re.fullmatch(
                    r'\.\.\.\(mobile\s*&&\s*kind\s*===\s*"term"\s*\?\s*\[.*\]\s*:\s*\[\]\s*\)', item, re.S
                )]
                mobile_columns: list[tuple[str, str | None]] = []
                _collect_columns(mobile_terms, mobile_columns)
                assert mobile_columns == [("status", "状态")]
                found.clear()
                _collect_columns([item for item in items if item not in mobile_terms], found)
            return found
    assert False, f"{columns_file} 里 {marker} 之后没找到可解析的列数组；最近一次解析错误：{errors[-1] if errors else '无'}"


@pytest.mark.parametrize(("scope_code", "column_key", "label"), [
    ("LEDGER", "operation_operator", "运营操作人"),
    ("INSTALLMENT", "operator", "操作人"),
    ("COUNTERPARTY", "created_by", "创建操作人"),
    ("LEAD", "created_by", "创建操作人"),
], ids=["ledger-operation-operator", "installment-operator", "counterparty-creator", "lead-creator"])
def test_list_scopes_expose_operator_columns(scope_code: str, column_key: str, label: str) -> None:
    """四个列表的操作人列分别核对注册表键与中文名，界面顺序仍由完整 parity 覆盖。"""
    scope = get_scope(scope_code)
    assert scope is not None
    assert any(column.key == column_key and column.label == label for column in scope.columns)


def test_every_registered_scope_has_a_panel() -> None:
    """可渲染列表必须登记面板；导出专用作用域显式列入例外。"""
    for code in TRAINING_SCOPES:
        training = get_scope(code)
        assert training and training.desktop_only and not training.columns
    registered = {scope.code for scope in LIST_SCOPES} - NON_ONE_TO_ONE_SCOPES
    missing = sorted(registered - set(PANEL_SOURCES))
    stale = sorted(set(PANEL_SOURCES) - registered)
    assert not missing, f"注册表有作用域没登记面板来源：{missing}"
    assert not stale, f"面板来源登记了已不存在的作用域：{stale}"


@pytest.mark.parametrize("scope_code", [scope.code for scope in LIST_SCOPES if scope.code not in NON_ONE_TO_ONE_SCOPES])
def test_panel_columns_match_registry(scope_code: str) -> None:
    """界面列必须与注册表逐列同 key、同中文名、同顺序。

    顺序也要比：注册表顺序同时是「设置页默认顺序」与「导出列序」，
    界面顺序和它不同，用户看到的表与导出的表就对不上。
    """
    scope = get_scope(scope_code)
    assert scope is not None
    expected = [(column.key, column.label) for column in scope.columns]
    actual = panel_columns(scope_code)

    actual_keys = [key for key, _label in actual]
    expected_keys = [key for key, _label in expected]
    assert actual_keys == expected_keys, (
        f"{scope_code} 界面列与注册表不一致：\n"
        f"  界面有注册表无（导出会少列）：{sorted(set(actual_keys) - set(expected_keys))}\n"
        f"  注册表有界面无（导出会多幽灵列）：{sorted(set(expected_keys) - set(actual_keys))}\n"
        f"  仅顺序不同时请对齐两者之一，别让界面表与导出表列序漂移"
    )

    label_diff = [
        (key, ui_label, registry_label)
        for (key, ui_label), (_key, registry_label) in zip(actual, expected, strict=True)
        if ui_label is not None and ui_label != registry_label
    ]
    assert not label_diff, (
        f"{scope_code} 设置页列名与界面表头不一致（用户在设置里会找不到这一列）：{label_diff}"
    )


@pytest.mark.parametrize("scope_code", ["CASHFLOW", "STUDIO_CASHFLOW", "REBATE_DETAIL"])
def test_cashflow_proof_follows_amount_until_configured(scope_code: str) -> None:
    """旧列配置首次展示支付凭证时紧跟金额，后续遵循显隐和排序。"""
    from app.domain.lists import ListColumnConfig
    from app.settings.lists.scopes import UI_ONLY_KEYS
    from app.settings.lists.services._shared import _merge

    scope = get_scope(scope_code)
    assert scope is not None
    rows = {"amount": ListColumnConfig(column_key="amount", sort_order=15, is_visible=True)}
    columns = _merge(scope, rows, {})["columns"]
    keys = [column["key"] for column in columns]
    proof = columns[keys.index("amount") + 1]
    assert proof["key"] == "proof_files" and proof["label"] == "支付凭证"
    assert proof["is_visible"] and proof["key"] in UI_ONLY_KEYS
    rows["proof_files"] = ListColumnConfig(column_key="proof_files", sort_order=500, is_visible=False)
    saved = _merge(scope, rows, {})["columns"][-1]
    assert saved["key"] == "proof_files" and not saved["is_visible"]
