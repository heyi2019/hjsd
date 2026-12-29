"""订单执行详情与编辑接口。"""

from typing import Literal

from app.shared.idempotency import reserve_idempotency
from fastapi import Header, APIRouter, Depends, Path, Query
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Conflict, NotFound, PermissionDenied, Validation
from app.core.security import (
    PERM_ORDER_READ,
    PERM_ORDER_EVENT_POST,
    PERM_ORDER_UPDATE,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.shared.orders.order_access import get_order as orders_get_order
from app.business.orders.editing.editor import edit_execution_detail
from app.business.orders.editing.schemas import ExecutionEditRequest
from app.business.shared.order_detail.view.execution import load_order_execution_action, load_order_execution_detail
from app.business.shared.order_detail.view.execution_schemas import AccountExecutionDetailOut, OrderExecutionActionOut
from app.business.shared.order_detail.view.image_previews import (
    account_image_versions, deferred_account_images, image_version, preview_account_images, preview_image,
)
from app.business.inventory.profile import get_account


router = APIRouter(tags=["ORD-01/02 订单与事件"])


read_orders = require_permissions(PERM_ORDER_READ)
edit_order_detail = require_permissions(PERM_ORDER_UPDATE)

@router.get("/orders/{order_id}/execution-detail", response_model=AccountExecutionDetailOut | OrderExecutionActionOut)
def order_execution_detail(
    order_id: int,
    image_previews: bool = Query(default=False),
    defer_images: bool = Query(default=False),
    action: Literal["rebate", "offsale"] | None = Query(default=None),
    db: Session = Depends(get_db),
    user: CurrentUser = read_orders,
) -> AccountExecutionDetailOut | OrderExecutionActionOut:
    """查询一个订单及其强绑定账号的执行详情，动作入口可请求最小数据。"""
    if action is not None:
        return load_order_execution_action(db, order_id, user, consignment=action == "offsale")
    detail = load_order_execution_detail(db, order_id, user)
    # 仅交互详情可按权限返回密码，导出复用的装配器默认不输出。
    detail.account._include_password = user.can_view_game_password()
    if image_previews:
        versions = account_image_versions(detail.account)
        account = deferred_account_images(detail.account, versions) if defer_images else preview_account_images(detail.account)
        return detail.model_copy(update={
            "account": account, "image_previews": True, "image_versions": versions,
        })
    return detail.model_copy(update={"image_versions": account_image_versions(detail.account)})


@router.get("/orders/{order_id}/execution-images/{field}/{index}")
def order_execution_image(
    order_id: int,
    field: Literal["secondary_images", "wallet_realname_images", "account_images"],
    index: int = Path(ge=0),
    version: str | None = Query(default=None),
    thumbnail: bool = Query(default=False),
    db: Session = Depends(get_db),
    user: CurrentUser = read_orders,
) -> dict[str, str]:
    order = orders_get_order(db, order_id, user)
    if order.account_id is None:
        raise NotFound("订单未关联库存账号")
    account = get_account(db, order.account_id, user)
    images = getattr(account, field) or []
    if index >= len(images):
        raise NotFound("图片不存在")
    if version is not None and image_version(images[index]) != version:
        raise Conflict("图片已更新，请刷新详情后重试")
    if thumbnail:
        preview = preview_image(images[index])
        if preview is None:
            raise Validation("无法生成缩略图，请点击预览查看原件")
        return {"image": preview}
    return {"image": images[index]}


@router.patch("/orders/{order_id}/execution-edit")
def update_order_execution_detail(
    order_id: int,
    payload: ExecutionEditRequest,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    db: Session = Depends(get_db),
    user: CurrentUser = edit_order_detail,
) -> dict[str, bool]:
    """保存一个订单及其强绑定账号的详情编辑。"""
    if payload.new_events and not user.has(PERM_ORDER_EVENT_POST):
        raise PermissionDenied("当前角色无权登记运营事件")
    order = orders_get_order(db, order_id, user)
    if order.account_id is None:
        raise Validation("订单未关联库存账号", details={"order_id": order_id})
    record = None
    if payload.new_events and idempotency_key:
        record, replay = reserve_idempotency(db, user_id=user.id, scope=f"orders/{order_id}/execution-edit",
                                             key=idempotency_key, payload=payload)
        if replay is not None:
            orders_get_order(db, order_id, user)
            return replay
    edit_execution_detail(db, order_id, payload, user)
    if record is not None:
        record.response = {"ok": True}
    return {"ok": True}

__all__ = ["router"]
