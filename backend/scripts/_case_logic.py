"""复用流程按验证逻辑归组。原测试编号始终标识可单独运行、追溯的场景。"""
from __future__ import annotations

import csv
import re
from collections import defaultdict
from pathlib import Path

MAPPING = "测试场景映射.csv"
SELECT_SPEC = "tests/e2e/cross/h5-modal-select.spec.ts"
SELECT_NAME = "H5 弹窗下拉定位、滚动与选择"
SELECT_CRITERIA = "当前下拉框关联的唯一可见菜单须在视口内，与控件横向相交，上下间距在 -1 至 8 像素内"

# 只有整个验证流程共用才合并。普通登录、造数、点击等公共操作不参与归组。
# 文件内同名函数是一个流程，参数、角色、端和屏幕尺寸保留在场景中。
WORKFLOWS = {
    "system/visual": {"expectOrderRecovery": "手机建单资源失效后重试并再次打开三类订单"},
    "finance/other-integration": {"verifyRecoveryInstallment": "回收分期收款、减免及提前结清后的流水与利润"},
    "business/modal-footer": {"inspectBusiness": "业务弹窗布局、草稿保护与库存详情"},
    "business/order-resale": {
        "verify": "退款回库再售及分润",
        "verifyHistoricalRefund": "历史订单导入与无库存退款对账",
        "verifyIndependentCreate": "独立建单岗选择授权账户和付款回读",
        "verifySaleBeforeListing": "拦截上架前售出并保留在库状态和表单",
        "verifyStockRole": "重新入库后独立授权寄售和退回",
        "verifyIndependentAction": "独立岗位编辑、收支登记和库存退款",
        "verifyIndependentRead": "独立库存查看与订单编辑的权限边界",
    },
    "business/profit-allocation-access": {"changeAccess": "分润授权与撤权", "verifyAccess": "分润只读权限",
                                          "verifyCancellation": "最终取消订单分润配置、保存和回读"},
    "cross/modal-workflows": {
        "links": "订单及押金补关联", "parties": "档案新建、编辑与合并",
        "leads": "需求编辑、关闭和转单", "chat": "微信人工跟进保存与回读",
    },
    "finance/fund-actions": {
        "studio": "工作室收支重试、编辑、删除与审计", "stockDeposit": "在库押金与资金守恒",
        "deposits": "押金占用、编辑、释放和损失", "reconciliation": "对账核销、校准与更正",
        "duplicateTransfer": "重复划转核对与确认", "transferAndSalary": "划转与工资结算",
        "roles": "资金角色授权和即时撤权",
    },
    "settings/auth/role-permissions": {"verifyRole": "岗位权限逐项验证"},
    "settings/auth/role-switch": {"commissionOnly": "仅报表权限下的分润对账请求"},
    "settings/modal-settings": {
        "account": "本人密码修改", "version": "版本更新说明", "independentGrants": "独立权限隔离",
        "organizationGrants": "组织授权", "permissionMatrix": "权限矩阵", "restricted": "自定义角色分项授权",
        "references": "业务字典与资金账户", "columns": "新增列表列与更改来源", "imported": "导入预检、入库与撤回",
        "delegatedUsers": "授权岗位操作范围", "users": "用户编辑与密码重置",
    },
    "workbench/modal-messages": {"messages": "库存与分润消息已读回执", "finder": "找号失败后保留条件并重试"},
    "workbench/weibo-publisher": {"verifyUploadRedraw": "微博上传后编辑器重绘与预填保护"},
}


def workflow_body(source, callback, skip_balanced):
    """只接受单次委托的回调，可先设置视口。额外业务断言或第二次操作保持独立。"""
    _, arrow, body = callback.partition("=>")
    if not arrow:
        return "", ""
    body = body.strip()
    if body.startswith("{") and body.endswith("}"):
        body = body[1:-1].strip()
    body = re.sub(r"^(?://[^\n]*\n\s*)*await page\.setViewportSize\([^;]+\);\s*", "", body)
    call = re.match(r"(?:(?:await|return)\s+)?(\w+)\s*\(", body)
    if not call or body[skip_balanced(body, call.end() - 1):].strip() not in ("", ";"):
        return "", ""
    name = call[1]
    match = re.search(rf"(?m)^(?:export\s+)?(?:async\s+)?function\s+{name}\s*\(", source)
    if not match:
        return "", ""
    end = skip_balanced(source, match.end() - 1)
    start = source.find("{", end)
    if start < 0:
        return "", ""
    return name, source[start:skip_balanced(source, start)]


def has_e2e_tag(callback: str, tag: str) -> bool:
    """只识别 Playwright 用例选项中的字符串或标签数组。"""
    options = re.match(r"""^\s*,\s*\{\s*tag\s*:\s*(\[[^\]]*\]|["'][^"']+["'])""", callback)
    return bool(options and tag in re.findall(r"""["']([^"']+)["']""", options[1]))


def assign_workflow(row, callback, name, body, criteria_from_expect):
    rel = row["自动化测试文件及函数"]
    title = WORKFLOWS.get(rel.removeprefix("tests/e2e/").removesuffix(".spec.ts"), {}).get(name)
    criteria = criteria_from_expect(body) if body else ""
    if criteria:
        row["合格标准"] = f"{name} → {criteria}"
    if criteria and not title:
        # 新增纯委托流程可自动归组。只调用一次时继续沿用原测试名称。
        row["_candidate"] = (rel, name, name)
    if title:
        if not criteria:
            raise ValueError(f"登记的复用流程未识别到断言 {rel}#{name}")
        row["_workflow"] = (rel, name, title)
    tagged = has_e2e_tag(callback, "@h5-select")
    if tagged:
        if not re.search(r"\b(?:checkSelectPosition|checkModalSelects|checkPickerPopups|choose)\s*\(", body or callback):
            raise ValueError(f"下拉专项未找到公共检查入口 {row['测试函数标识']}")
        row["_select"] = True
        if rel == SELECT_SPEC:
            row["_workflow"] = (rel, "checkSelectPosition", SELECT_NAME)
        extra = row["合格标准"]
        row["合格标准"] = SELECT_CRITERIA
        if not extra.startswith("正常执行不抛异常"):
            row["合格标准"] += "。" + extra


SCENARIO_FIELDS = ["功能编号", "所属模块", "关联模块", "测试层级", "自动化测试文件及函数", "测试函数标识",
                   "优先级", "合格标准", "测试方法", "输入数据", "备注", "预期结果", "前置条件", "流程编号"]


def build_mapping(scenarios):
    scenarios = list(scenarios)
    grouped = defaultdict(list)
    for row in scenarios:
        key = row.get("_workflow") or row.get("_candidate")
        if key:
            grouped[key].append(row)
    mappings = []
    for (rel, helper, title), primary in sorted(grouped.items()):
        if len(primary) < 2 and rel != SELECT_SPEC:
            continue
        # 用冻结的最早编号代表流程，与标题顺序、端和优先级无关。
        number = min((c["测试编号"] for c in primary), key=lambda n: int(n.rsplit("-", 1)[1]))
        members = [c for c in scenarios if c.get("_select")] if rel == SELECT_SPEC else primary
        for c in members:
            mappings.append({
                "用例编号": number, "用例名称": title, "流程函数": helper,
                "场景编号": c["测试编号"], "覆盖场景": c["测试名称"],
                **{key: c.get(key, "") for key in SCENARIO_FIELDS},
                "关系": "关联" if rel == SELECT_SPEC and c["自动化测试文件及函数"] != rel else "主用例",
            })
    return mappings


def write_mapping(directory, mappings):
    with (Path(directory) / MAPPING).open("w", encoding="utf-8-sig", newline="") as target:
        fields = ["用例编号", "用例名称", "流程函数", "场景编号", "覆盖场景", "关系", *SCENARIO_FIELDS]
        writer = csv.DictWriter(target, fieldnames=fields, lineterminator="\n")
        writer.writeheader()
        writer.writerows(mappings)


def read_mapping(directory):
    path = Path(directory) / MAPPING
    if not path.exists():
        return []
    with path.open(encoding="utf-8-sig", newline="") as source:
        return list(csv.DictReader(source))


def read_scenarios(path):
    """合并用例主表和复用场景明细，供无本地索引的 CI 恢复原编号。"""
    with Path(path).open(encoding="utf-8-sig", newline="") as source:
        reader = csv.DictReader(source)
        if reader.fieldnames:
            reader.fieldnames = [name.lstrip("\ufeff") for name in reader.fieldnames]
        rows = {row["测试编号"]: row for row in reader}
    mapping = read_mapping(Path(path).parent)
    if not mapping and any(MAPPING in row.get("测试方法", "") for row in rows.values()):
        raise ValueError(f"用例主表缺少配套的{MAPPING}")
    for item in mapping:
        if item["关系"] != "主用例":
            continue
        number = item["场景编号"]
        rows[number] = {**rows[item["用例编号"]], **item, "测试编号": number, "测试名称": item["覆盖场景"]}
    return rows


def definitions(scenarios, mappings):
    """默认一场景一用例，跨流程关联只拓展覆盖范围，不复制执行记录。"""
    primary = {}
    titles = {}
    extra = defaultdict(list)
    for item in mappings:
        number, member = item["用例编号"], item["场景编号"]
        if number not in scenarios or member not in scenarios:
            raise ValueError(f"场景映射引用不存在的编号 {number} / {member}")
        titles[number] = item["用例名称"]
        if item["关系"] == "主用例":
            if member in primary:
                raise ValueError(f"场景重复登记 {member}")
            primary[member] = number
        elif item["关系"] == "关联" and member not in extra[number]:
            extra[number].append(member)
        else:
            raise ValueError(f"场景关系无效或重复 {number} / {member}")
    members = defaultdict(list)
    for number in scenarios:
        members[primary.get(number, number)].append(number)
    cases = {}
    for number, ids in members.items():
        if set(ids).intersection(extra[number]):
            raise ValueError(f"主用例重复关联自身场景 {number}")
        ids.extend(extra[number])
        row = dict(scenarios[number])
        if number in titles:
            row["测试名称"] = titles[number]
            row["测试方法"] = f"共用验证流程，覆盖 {len(ids)} 个场景，详见{MAPPING}"
            row["输入数据"] = "见各场景输入"
            row["备注"] = "包含待复核场景" if any("待复核" in scenarios[i]["备注"] for i in ids) else ""
            row["优先级"] = min(scenarios[i]["优先级"] for i in ids)
            if titles[number] == SELECT_NAME:
                row["合格标准"] = SELECT_CRITERIA
            else:
                row["合格标准"] = row["合格标准"].removeprefix(SELECT_CRITERIA + "。")
        cases[number] = row
    return cases, members
