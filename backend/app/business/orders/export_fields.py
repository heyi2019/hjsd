"""订单导出的详情、事件、资金和返点明细行组装。"""
from __future__ import annotations

from decimal import Decimal


from app.core.money import to_money
from app.business.shared.listing_state import operation_platform_text
from app.settings.lists.export_values import detail_json

# 订单表单里的经办人字段：存用户 id 数组，导出前翻成姓名。
RESPONSIBLE_ID_KEYS = ("business_responsible_ids", "delivery_responsible_ids", "sell_delivery_responsible_ids", "operation_responsible_ids")

# 操作分类与前端执行明细同规则：BUY 账号入库 / SELL 账号出库 / 其余账号运营。
_OPERATION_CATEGORY_BY_EVENT = {"BUY": "账号入库", "SELL": "账号出库"}
_OPERATION_CATEGORY_FALLBACK = "账号运营"


def _operation_category(event_type: str | None) -> str:
    return _OPERATION_CATEGORY_BY_EVENT.get(event_type or "", _OPERATION_CATEGORY_FALLBACK)


def _money_or_none(value: object) -> Decimal | None:
    """明细金额转 2 位 Decimal：xlsx 写成数值才可求和；空值保持空单元格。"""
    if value is None or value == "":
        return None
    try:
        return to_money(value)
    except ValueError:
        return None


def _translate_responsible_ids(
    form_extra: dict[str, object], user_names: dict[int, str] | None
) -> dict[str, object]:
    """把 form_extra 里的经办人 id 数组原位翻成姓名（未提供映射时保留原值）。"""
    if not user_names:
        return form_extra
    translated = dict(form_extra)
    for key in RESPONSIBLE_ID_KEYS:
        ids = translated.get(key)
        if isinstance(ids, list):
            translated[key] = "、".join(
                user_names.get(item, str(item))
                for item in ids
                if isinstance(item, int)
            ) or None
    return translated


def _event_platform(event: dict, detail: dict) -> str | None:
    """事件的「平台」列（寄售平台口径），与库存视角的执行明细同口径。

    运营事件读取该事件的平台及名称快照；取消订单事件沿用订单上的下架信息。
    """
    if event.get("event_type") == "OPERATE":
        extra = event.get("form_extra") or {}
        return operation_platform_text(event.get("operation_type"), extra) or "-"
    if event.get("event_type") != "CANCEL":
        return "-"
    extra = detail.get("form_extra") or {}
    if extra.get("platform_unlist_scope") == "SYSTEM":
        return "本系统"
    configured = extra.get("consignment_platforms")
    if isinstance(configured, list):
        configured = "、".join(str(item).strip() for item in configured if str(item).strip())
    return configured or "-"


def _order_event_export_rows(order_no: str, detail: dict) -> list[dict[str, object]]:
    return [
        {
            "order_no": order_no,
            "event_no": event.get("event_no"),
            "import_sequence": event.get("import_sequence"),
            "operation_category": _operation_category(event.get("event_type")),
            "event_type": event.get("event_type"),
            "operation_type": event.get("operation_type"),
            "sale_mode": event.get("sale_mode"),
            "delivery_direction": event.get("delivery_direction"),
            "portion": event.get("portion"),
            "import_pool_code": event.get("import_pool_code"),
            "import_offset_no": event.get("import_offset_no"),
            "import_source_type": event.get("import_source_type"),
            "import_source_id": event.get("import_source_id"),
            "import_is_posted": event.get("import_is_posted"),
            "platform": _event_platform(event, detail),
            "occurred_on": event.get("occurred_on"),
            "operator": event.get("operator"),
            "amount": _money_or_none(event.get("amount")),
            "note": event.get("note"),
            "reason": event.get("reason"),
            "import_form_extra": event.get("import_form_extra"),
            "import_parent_no": event.get("import_parent_no"),
        }
        for event in detail.get("events") or []
    ]


def _cashflow_export_rows(
    order_no: str, detail: dict, pool_names: dict[int, str]
) -> list[dict[str, object]]:
    return [
        {
            "order_no": order_no,
            "flow_no": flow.get("flow_no"),
            "category": flow.get("category"),
            "import_category": flow.get("import_category"),
            "direction": flow.get("direction"),
            "amount": _money_or_none(flow.get("amount")),
            "occurred_on": flow.get("occurred_on"),
            "created_at": flow.get("created_at") if flow.get("import_source_type") in {"MANUAL", "REVERSAL"} or flow.get("import_category") == "REBATE" else None,
            "reversal_reason": flow.get("reversal_reason"),
            "operator": flow.get("operator"),
            "pool_name": pool_names.get(flow.get("pool_id")),
            "pool_code": flow.get("pool_code"),
            "accounting_attribute": flow.get("accounting_attribute"),
            "import_source_type": flow.get("import_source_type"),
            "import_source_id": flow.get("import_source_id"),
            "entry_source": flow.get("entry_source"),
            "note": flow.get("note"),
        }
        for flow in detail.get("cashflows") or []
    ]


def _rebate_export_rows(order_no: str, detail: dict) -> list[dict[str, object]]:
    rows: list[dict[str, object]] = []
    for rebate in detail.get("rebates") or []:
        rows.append(
            {
                "order_no": order_no,
                "rebate_no": rebate.get("rebate_no"),
                "rebate_type": rebate.get("rebate_type"),
                "channel": rebate.get("channel"),
                "amount": _money_or_none(rebate.get("amount")),
                "collected_on": rebate.get("collected_on"),
                "collected_at": rebate.get("collected_at"),
                "rebate_status": rebate.get("rebate_status"),
                "pool_code": rebate.get("pool_code"),
                "operator": rebate.get("operator"),
                "note": rebate.get("note"),
            }
        )
    return rows


def _delivery_export_fields(
    detail: dict, value_labels: dict[str, dict[str, str]],
    form_extra: dict[str, object] | None = None,
) -> dict[str, str | None]:
    """分别导出同一订单的买号和卖号交付信息。"""
    if form_extra is None:
        form_extra = detail.get("form_extra") or {}
    compensation_labels = value_labels.get("compensation_type") or {}
    snapshots = detail.get("option_label_snapshot") or {}
    def label_for(group: str, value: object) -> object:
        return value_labels.get(group, {}).get(value, value) if isinstance(value, str) else value
    def values_for(prefix: str) -> dict[str, str | None]:
        compensation = form_extra.get(f"{prefix}compensation_type")
        platform_code = form_extra.get(f"{prefix}intermediary_platform")
        platform = snapshots.get(f"{prefix}intermediary_platform") or label_for("intermediary_platform", platform_code)
        other_platform = form_extra.get(f"{prefix}intermediary_platform_other")
        if isinstance(platform_code, str) and value_labels.get("intermediary_platform_behavior", {}).get(platform_code) == "OTHER" and isinstance(other_platform, str) and other_platform.strip():
            platform = f"{platform}（{other_platform.strip()}）"
        return {
            "phone": form_extra.get(f"{prefix}bound_phone"),
            "owner": form_extra.get(f"{prefix}bound_phone_owner"),
            "platform": platform,
            "type": snapshots.get(f"{prefix}intermediary_type") or label_for("intermediary_type", form_extra.get(f"{prefix}intermediary_type")),
            "compensation": snapshots.get(f"{prefix}compensation_type") or (compensation_labels.get(compensation, compensation) if isinstance(compensation, str) else compensation),
            "responsible": detail_json(form_extra.get(f"{prefix}delivery_responsible_ids") or [], value_labels),
        }
    buy_values = values_for("")
    sell_values = values_for("sell_")
    return {
        **{f"detail_buy_delivery_{suffix}": value for suffix, value in buy_values.items()},
        **{f"detail_sell_delivery_{suffix}": value for suffix, value in sell_values.items()},
    }


def _order_detail_export_fields(
    detail: dict, value_labels: dict[str, dict[str, str]],
    user_names: dict[int, str] | None = None,
    account_profile: dict[str, object] | None = None,
    *, include_separate_details: bool = True,
) -> dict[str, str | None]:
    account = account_profile if account_profile is not None else (detail.get("account_snapshot") or {})
    snapshot = detail.get("account_snapshot") or {}
    form_extra = _translate_responsible_ids(detail.get("form_extra") or {}, user_names)
    history_labels = {key: dict(labels) for key, labels in value_labels.items()}
    for key, labels in value_labels.items():
        if key.startswith("extra:"):
            history_labels.setdefault(key.removeprefix("extra:"), {}).update(labels)
    for key, label in (detail.get("option_label_snapshot") or {}).items():
        value = form_extra.get(key)
        if isinstance(value, str) and isinstance(label, str):
            history_labels.setdefault(key, {})[value] = label
        elif isinstance(value, list) and isinstance(label, dict):
            history_labels.setdefault(key, {}).update(label)
    has_secondary = account.get("has_secondary")
    image_count = account.get("account_image_count")
    if image_count is None:
        image_count = len(account.get("account_images") or [])
    return {
        "detail_account_channel_region": (snapshot.get("channel_region_label") if snapshot.get("channel_region") == account.get("channel_region") else None) or value_labels.get("channel_region", {}).get(account.get("channel_region"), account.get("channel_region")),
        "detail_account_bound_phone": account.get("bound_phone"),
        "detail_account_secondary": None if has_secondary is None else ("有" if has_secondary else "无"),
        "detail_account_description": account.get("account_description"),
        "detail_account_images": f"{image_count}张" if image_count else "",
        "detail_order_note": detail.get("note"),
        "detail_order_extra": detail_json(form_extra, history_labels),
        **_delivery_export_fields(detail, value_labels, form_extra),
        **({
            "detail_events": detail_json(detail.get("events") or [], value_labels),
            "detail_cashflows": detail_json([
                {**{key: value for key, value in flow.items() if key != "created_at"},
                 "cashflow_created_at": flow.get("created_at")}
                for flow in detail.get("cashflows") or []
            ], value_labels),
            "detail_rebates": detail_json(detail.get("rebates") or [], value_labels),
        } if include_separate_details else {}),
        "detail_installment": detail_json(detail.get("installment"), value_labels),
        "detail_installment_schedule": detail_json(detail.get("installment_schedule") or [], value_labels),
        "detail_links": detail_json(detail.get("links") or [], value_labels),
        "detail_attachments": detail_json(detail.get("attachments") or [], value_labels),
        "detail_audit": detail_json(detail.get("audit") or [], value_labels),
    }
