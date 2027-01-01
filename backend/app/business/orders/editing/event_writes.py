"""应用已校验的订单事件修改并记录审计。"""
from decimal import Decimal

from fastapi.encoders import jsonable_encoder
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.trade_models.order import OrderEvent

from app.shared.audit import record_audit
from app.shared.options.option_snapshots import option_label_maps
from .events import EventEdit
from .dates.installment import sync_delivery_action
from .schemas import ExecutionEditItem


def _with_consignment_labels(db: Session, old_extra: dict, new_extra: dict) -> dict:
    """平台未变时保留历史名称，改选平台时记录新名称。"""
    result = dict(new_extra)
    result.pop("consignment_platform_labels", None)
    platforms = new_extra.get("consignment_platforms")
    if not isinstance(platforms, list):
        return result
    previous = old_extra.get("consignment_platform_labels")
    previous = previous if isinstance(previous, dict) else {}
    old_platforms = old_extra.get("consignment_platforms")
    old_platforms = old_platforms if isinstance(old_platforms, list) else []
    snapshots = {value: previous[value] for value in platforms
                 if isinstance(value, str) and value in old_platforms and previous.get(value)}
    missing = [value for value in platforms if isinstance(value, str) and value not in snapshots]
    if missing:
        labels = option_label_maps(db, {"INTERMEDIARY_PLATFORM"})
        snapshots.update({value: labels[("INTERMEDIARY_PLATFORM", value)] for value in missing
                          if ("INTERMEDIARY_PLATFORM", value) in labels})
    if snapshots:
        result["consignment_platform_labels"] = snapshots
    return result


def _apply_event_form_extra(
    db: Session, change: EventEdit, item: ExecutionEditItem, occurred_at, actor: str,
) -> None:
    """替换事件详情并同步关联下架平台标签与业务时刻。"""
    event = change.event
    if item.form_extra is not None:
        old_extra = event.form_extra or {}
        old_platforms = old_extra.get("consignment_platforms") or []
        new_platforms = item.form_extra.get("consignment_platforms") or []
        if event.event_type == "OPERATE" and old_extra.get("operation_type") == "CONSIGNMENT" and old_platforms != new_platforms and len(old_platforms) == len(new_platforms) == 1:
            for linked in change.linked_unlistings:
                linked_extra = linked.form_extra or {}
                platforms = linked_extra.get("consignment_platforms") or []
                old_platform = old_platforms[0].strip() if isinstance(old_platforms[0], str) else old_platforms[0]
                new_platform = new_platforms[0].strip() if isinstance(new_platforms[0], str) else new_platforms[0]
                if any((value.strip() if isinstance(value, str) else value) == old_platform for value in platforms):
                    before_extra = jsonable_encoder(linked_extra)
                    changed_extra = {**linked_extra, "consignment_platforms": [new_platform if (value.strip() if isinstance(value, str) else value) == old_platform else value for value in platforms]}
                    linked.form_extra = _with_consignment_labels(db, linked_extra, changed_extra)
                    linked.updated_by = actor
                    record_audit(db, action="ORDER_UPDATE", entity_type="inventory_event_edit", entity_id=linked.id,
                        actor=actor, before={"form_extra": before_extra}, after={"form_extra": jsonable_encoder(linked.form_extra)},
                        flush=False)
        # 前端提交的是该事件当前完整草稿；使用替换才能真正删除已清空的平台、价格等字段。
        event.form_extra = (_with_consignment_labels(db, old_extra, item.form_extra)
                            if event.event_type == "OPERATE" and old_extra.get("operation_type") in {"CONSIGNMENT", "UNLIST"}
                            else item.form_extra)
        if event.event_type == "SELL" and "sale_mode" in old_extra:
            event.form_extra = {**event.form_extra, "sale_mode": old_extra["sale_mode"]}
        if "sale_cancel_finalized" in old_extra:
            event.form_extra = {**event.form_extra, "sale_cancel_finalized": old_extra["sale_cancel_finalized"]}
    # 完整草稿可能仍带旧时间，最后以本次选定的业务时刻为准。
    if item.occurred_at is not None:
        operation_type = (event.form_extra or {}).get("operation_type")
        if event.event_type == "OPERATE" and operation_type == "CONSIGNMENT":
            event.form_extra = {**(event.form_extra or {}), "listed_at": occurred_at.isoformat()}
        elif event.event_type == "OPERATE" and operation_type == "UNLIST":
            event.form_extra = {**(event.form_extra or {}), "platform_unlisted_at": occurred_at.isoformat()}
        elif event.event_type == "SELL" and "historical_sale_at" in (event.form_extra or {}):
            event.form_extra = {**event.form_extra, "historical_sale_at": occurred_at.isoformat()}


def _apply_rebate_edit(
    db: Session, change: EventEdit, item: ExecutionEditItem,
    rebate_before: dict | None, amount_changed: bool, actor: str,
) -> None:
    """同步返点记录与关联流水，并记录返点审计。"""
    rebate, flow = change.rebate, change.flow
    if rebate is None:
        return
    if amount_changed:
        rebate.amount = item.amount
    if "note" in item.model_fields_set:
        rebate.note = item.note
        flow.note = item.note
        flow.updated_by = actor
    if item.operator_user_ids is not None:
        rebate.operator_user_ids = item.operator_user_ids
    if item.form_extra is not None:
        rebate.form_extra = {key: value for key, value in item.form_extra.items() if key != "rebate_type"} or None
        flow.form_extra = rebate.form_extra
        flow.updated_by = actor
    rebate_after = {"amount": str(rebate.amount), "collected_on": rebate.collected_on.isoformat(), "note": rebate.note,
                    "operator_user_ids": rebate.operator_user_ids, "form_extra": rebate.form_extra}
    if rebate_before != rebate_after:
        rebate.updated_by = actor
        record_audit(db, action="REBATE_UPDATE", entity_type="rebate_record", entity_id=rebate.rebate_no,
                     actor=actor, before=rebate_before, after=rebate_after, flush=False)


def apply_event_edits(db: Session, changes: list[EventEdit], actor: str) -> None:
    # 同一请求只编辑一张订单；历史 BUY 可改自己的流水，只有最后登记的 BUY 代表当前库存。
    buy_order_id = next((change.event.order_id for change in changes
                         if change.event.event_type == "BUY" and change.item.occurred_at is not None), None)
    current_buy_id = None
    if buy_order_id is not None:
        current_buy_id = db.scalar(select(OrderEvent.id).where(
            OrderEvent.order_id == buy_order_id, OrderEvent.event_type == "BUY", OrderEvent.is_posted.is_(True),
        ).order_by(OrderEvent.id.desc()).limit(1))
    for change in changes:
        event, flow, item, rebate = change.event, change.flow, change.item, change.rebate
        sync_inventory_entry_time = event.id == current_buy_id and item.occurred_at is not None
        rebate_before = ({"amount": str(rebate.amount), "collected_on": rebate.collected_on.isoformat(), "note": rebate.note,
                          "operator_user_ids": rebate.operator_user_ids, "form_extra": rebate.form_extra} if rebate is not None else None)
        occurred_at = event.posted_at or event.created_at
        before = {
            "amount": str(event.amount),
            "note": event.note,
            "occurred_at": occurred_at.isoformat() if occurred_at else None,
            "operator_user_ids": event.operator_user_ids,
            "form_extra": jsonable_encoder(event.form_extra),
            "flow_amount": str(flow.amount) if flow else None,
            "flow_note": flow.note if flow else None,
            "flow_operator_user_ids": flow.operator_user_ids if flow else None,
        }
        if sync_inventory_entry_time:
            before["buy_date"] = change.account.buy_date.isoformat() if change.account.buy_date else None
            before["inventory_entry_at"] = (
                change.account.inventory_entry_at.isoformat()
                if change.account.inventory_entry_at else None
            )
        amount_changed = item.amount != Decimal(str(event.amount))
        event.amount = item.amount
        if "note" in item.model_fields_set:
            event.note = item.note
        if (event.event_type == "DELIVER" and event.is_posted
                and (item.occurred_at is not None or item.operator_user_ids is not None)):
            stamp = item.occurred_at.replace(tzinfo=None) if item.occurred_at is not None else None
            sync_delivery_action(db, event, stamp, item.operator_user_ids, actor)
        if item.occurred_at is not None:
            occurred_at = item.occurred_at.replace(tzinfo=None)
            event.occurred_on = occurred_at.date()
            event.posted_at = occurred_at
            if sync_inventory_entry_time:
                change.account.buy_date = occurred_at.date()
                change.account.inventory_entry_at = occurred_at
                change.account.updated_by = actor
            if flow is not None:
                flow.occurred_on = occurred_at.date()
                flow.created_at = occurred_at
            if rebate is not None and rebate.collected_on != occurred_at.date():
                rebate.collected_on = occurred_at.date()
                rebate.updated_by = actor
        _apply_event_form_extra(db, change, item, occurred_at, actor)
        if item.operator_user_ids is not None:
            event.operator_user_ids = item.operator_user_ids
            if flow is not None:
                flow.operator_user_ids = item.operator_user_ids
                flow.updated_by = actor
        _apply_rebate_edit(db, change, item, rebate_before, amount_changed, actor)
        event.updated_by = actor
        if flow is not None and amount_changed and flow.accounting_attribute != "DG_REVENUE":
            flow.amount = item.amount
            flow.updated_by = actor
        after = {
            "amount": str(item.amount),
            "note": event.note,
            "occurred_at": (event.posted_at or event.created_at).isoformat()
            if event.posted_at or event.created_at
            else None,
            "operator_user_ids": event.operator_user_ids,
            "form_extra": jsonable_encoder(event.form_extra),
            "flow_amount": str(flow.amount) if flow else None,
            "flow_note": flow.note if flow else None,
            "flow_operator_user_ids": flow.operator_user_ids if flow else None,
        }
        if sync_inventory_entry_time:
            after["buy_date"] = change.account.buy_date.isoformat()
            after["inventory_entry_at"] = (
                change.account.inventory_entry_at.isoformat()
                if change.account.inventory_entry_at else None
            )
        if flow is not None:
            link = {"flow_no": flow.flow_no, "pool_id": flow.pool_id, "direction": flow.direction,
                    "event_no": event.event_no, "order_id": event.order_id, "entry_source": "ORDER_DETAIL"}
            before.update(link)
            after.update(link)
            if any(before[key] != after[key] for key in ("flow_amount", "flow_note", "flow_operator_user_ids", "occurred_at")):
                def snapshot(values):
                    return {**link, "amount": values["flow_amount"], "note": values["flow_note"],
                            "operator_user_ids": values["flow_operator_user_ids"], "occurred_at": values["occurred_at"]}

                record_audit(db, action="CASHFLOW_UPDATE", entity_type="cashflow", entity_id=flow.flow_no,
                             actor=actor, before=snapshot(before), after=snapshot(after), flush=False)
        record_audit(
            db,
            action="ORDER_UPDATE",
            entity_type="inventory_event_edit",
            entity_id=event.id,
            actor=actor,
            before=before,
            after=after,
            flush=False,
        )
    if changes:
        # 调用方接下来会从数据库重新校验编辑后的时间线。
        db.flush()
