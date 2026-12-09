"""汇总订单详情中的运营动作。"""
from __future__ import annotations

from typing import TYPE_CHECKING

from app.business.shared.listing_state import operation_platform_text
from app.core.money import to_money

from .events import latest_operation
from .schemas import DetailOperationRowOut

if TYPE_CHECKING:
    from .execution_schemas import AccountExecutionOrderOut


def build_operation_rows(
    orders: list[AccountExecutionOrderOut],
    *,
    account_description: str | None = None,
    account_images: list[str] | None = None,
) -> list[DetailOperationRowOut]:
    consignment = latest_operation(orders, "CONSIGNMENT")
    unlist = latest_operation(orders, "UNLIST")
    description = latest_operation(orders, "DESCRIPTION")
    image = latest_operation(orders, "IMAGE")
    consignment_platform = operation_platform_text(consignment.operation_type, consignment.form_extra) if consignment else ""
    price = consignment.form_extra.get("consignment_price") if consignment else None
    listed_content = consignment_platform
    if price not in (None, ""):
        listed_content = f"{listed_content} / 寄售价 ¥{to_money(price):,.2f}" if listed_content else f"寄售价 ¥{to_money(price):,.2f}"
    unlisted_content = operation_platform_text(unlist.operation_type, unlist.form_extra) if unlist else ""
    unlisted_action = "本系统下架" if unlist and unlist.form_extra.get("platform_unlist_scope") == "SYSTEM" else "下架平台"
    return [
        DetailOperationRowOut(key="consignment", action="上架平台", content=listed_content or "-", occurred_at=consignment.occurred_at if consignment else None, operator=consignment.operator if consignment else "-", event_id=consignment.id if consignment else None),
        DetailOperationRowOut(key="unlist", action=unlisted_action, content=unlisted_content or "-", occurred_at=unlist.occurred_at if unlist else None, operator=unlist.operator if unlist else "-", event_id=unlist.id if unlist else None),
        DetailOperationRowOut(key="description", action="描述", content=account_description or "-", occurred_at=description.occurred_at if description else None, operator=description.operator if description else "-", event_id=description.id if description else None),
        DetailOperationRowOut(key="images", action="作图", content=f"已上传 {len(account_images or [])} 张" if account_images else "-", occurred_at=image.occurred_at if image else None, operator=image.operator if image else "-", event_id=image.id if image else None),
    ]


