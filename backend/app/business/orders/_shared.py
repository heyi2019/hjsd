"""订单参与方角色校验。"""
from collections.abc import Sequence

from app.core.errors import ErrorCode, Validation
from app.domain.enums import CounterpartyRole, CustomerRole


_CUSTOMER_ROLES_BY_ORDER_TYPE: dict[str, frozenset[str]] = {
    "HS": frozenset({"SELLER", "BUYER", "INSTALLMENT_CUSTOMER"}),
    "TH": frozenset({"BUYER"}),
    "DG": frozenset({"CONSIGNOR"}),
}
_COUNTERPARTY_ROLES_BY_ORDER_TYPE: dict[str, frozenset[str]] = {
    "HS": frozenset(),
    "TH": frozenset({"PEER"}),
    "DG": frozenset({"PLATFORM"}),
}


def _validate_participant_roles(
    order_type: str,
    customer_roles: Sequence[tuple[int, str]],
    counterparty_roles: Sequence[tuple[int, str]],
) -> None:
    customer_seen: set[tuple[int, str]] = set()
    for _participant_id, role in customer_roles:
        if role not in CustomerRole.values():
            raise Validation(
                f"客户角色必须为 {CustomerRole.values()}",
                code=ErrorCode.PARTICIPANT_ROLE_INVALID,
                details={"role": role},
            )
        allowed_roles = _CUSTOMER_ROLES_BY_ORDER_TYPE.get(order_type)
        if allowed_roles is not None and role not in allowed_roles:
            raise Validation(
                f"{order_type} 不允许客户角色 {role}",
                code=ErrorCode.PARTICIPANT_ROLE_INVALID,
                details={"order_type": order_type, "role": role},
            )
        if isinstance(_participant_id, bool) or not isinstance(_participant_id, int) or _participant_id <= 0:
            raise Validation(
                "客户参与方 ID 必须为正整数",
                code=ErrorCode.PARTICIPANT_ROLE_INVALID,
                details={"customer_id": _participant_id, "role": role},
            )
        key = (_participant_id, role)
        if key in customer_seen:
            raise Validation(
                "同一客户同一角色不可重复",
                code=ErrorCode.PARTICIPANT_ROLE_INVALID,
                details={"customer_id": key[0], "role": role},
            )
        customer_seen.add(key)
    counterparty_seen: set[tuple[int, str]] = set()
    for _participant_id, role in counterparty_roles:
        if role not in CounterpartyRole.values():
            raise Validation(
                f"合作方角色必须为 {CounterpartyRole.values()}",
                code=ErrorCode.PARTICIPANT_ROLE_INVALID,
                details={"role": role},
            )
        allowed_roles = _COUNTERPARTY_ROLES_BY_ORDER_TYPE.get(order_type)
        if allowed_roles is not None and role not in allowed_roles:
            raise Validation(
                f"{order_type} 不允许合作方角色 {role}",
                code=ErrorCode.PARTICIPANT_ROLE_INVALID,
                details={"order_type": order_type, "role": role},
            )
        if isinstance(_participant_id, bool) or not isinstance(_participant_id, int) or _participant_id <= 0:
            raise Validation(
                "合作方参与方 ID 必须为正整数",
                code=ErrorCode.PARTICIPANT_ROLE_INVALID,
                details={"counterparty_id": _participant_id, "role": role},
            )
        key = (_participant_id, role)
        if key in counterparty_seen:
            raise Validation(
                "同一合作方同一角色不可重复",
                code=ErrorCode.PARTICIPANT_ROLE_INVALID,
                details={"counterparty_id": key[0], "role": role},
            )
        counterparty_seen.add(key)
