"""API-01 分期异常数据及数据库约束防御。"""

from __future__ import annotations

from integration.shared.installment_service_data import TODAY, _account, _order, _contract, _pickup_overdue, _raw_sql

from decimal import Decimal

import pytest
from sqlalchemy import select, text

from app.core.errors import Conflict, NotFound, Validation
from app.domain.enums import (
    InstallmentContractType,
    InstallmentStatus)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import InstallmentSchedule
from app.business.installments.dispositions import recovery as inst_recovery
from app.business.installments.dispositions.cancel import cancel_installment as inst_cancel
from app.business.installments.repayments.pay import pay
from app.business.installments.repayments import settlement as inst_settlement

def test_recover_rejects_order_without_account(seeded_db):
    """未关联库存账号的订单 → 不物化快照，直接报「没有可回收的账号」。

    用 TH + PICKUP_SALE 组合：建单合法且天然不带库存账号（HS+STOCK_SALE 会
    强制要求账号在库，DG 订单不提供分期出售）。
    """
    order = _order(seeded_db, order_type="TH")
    contract = _contract(
        seeded_db,
        order.id,
        contract_type=InstallmentContractType.PICKUP_SALE.value,
    )
    # create_order 对未指定账号的订单会自动建内联库存；此处显式清空关联，
    # 构造「订单无库存账号」场景（本用例前提），否则会走到账号回收而非拦截。
    order.account_id = None
    seeded_db.flush()
    contract.status = InstallmentStatus.OVERDUE.value
    seeded_db.flush()
    with pytest.raises(Validation, match="分期合约没有可回收的账号"):
        inst_recovery.recover_account(
            seeded_db, contract.id, occurred_on=TODAY, actor="pytest", note="回收", recovery_cost=0
        )  # 1062-1065

def test_recover_rejects_inactive_original_owner(seeded_db):
    """分期回收不得将新库存订单分配给已停用的原负责人。"""
    from app.domain.users import User
    from app.domain.trade_models.order import Order
    from app.domain.trade_models.account import Account

    order, contract = _pickup_overdue(seeded_db, "inactive-owner")
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [2]}
    seeded_db.get(User, 2).is_active = False
    seeded_db.flush()
    orders = set(seeded_db.scalars(select(Order.id)))
    accounts = set(seeded_db.scalars(select(Account.id)))
    with pytest.raises(Validation, match="入库操作人"):
        inst_recovery.recover_account(
            seeded_db, contract.id, occurred_on=TODAY, actor="pytest", note="回收", recovery_cost=0,
        )
    assert set(seeded_db.scalars(select(Order.id))) == orders
    assert set(seeded_db.scalars(select(Account.id))) == accounts
    assert contract.status == InstallmentStatus.OVERDUE.value and order.business_operator_ids[0] == 2


def test_recover_rejects_duplicate_recovery(seeded_db):
    order, contract = _pickup_overdue(seeded_db, "recover-dup-account")
    inst_recovery.recover_account(
        seeded_db, contract.id, occurred_on=TODAY, actor="pytest", note="回收", recovery_cost=0
    )
    seeded_db.refresh(contract)
    contract.status = InstallmentStatus.OVERDUE.value  # 回到可回收状态再登记一次
    seeded_db.flush()
    with pytest.raises(Conflict, match="该分期合约已登记回收"):
        inst_recovery.recover_account(
            seeded_db, contract.id, occurred_on=TODAY, actor="pytest", note="回收", recovery_cost=0
        )  # 1069-1076

# ------------------------------------------------- 外键 / 精度保证的不可达防御
def test_create_stock_sale_rejects_dangling_account(seeded_db):
    """orders.account_id 悬空 → STOCK_SALE 建单拒绝（L315）。

    FK `orders.account_id → accounts.id ON DELETE SET NULL` 保证正常路径不会留下
    悬空引用；这里用独立连接绕过外键，复现直连脏数据场景。
    """
    account = _account(seeded_db, "ACC-315")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    seeded_db.flush()
    _raw_sql(seeded_db, "UPDATE orders SET account_id = 999315 WHERE id = %s", (order.id,))
    with pytest.raises(Validation, match="STOCK_SALE 要求账号已入库且已在库"):
        _contract(
            seeded_db,
            order.id,
            contract_type=InstallmentContractType.STOCK_SALE.value,
        )

def test_cancel_rejects_dangling_order(seeded_db):
    """installments.order_id 悬空 → 取消分期报「所属订单不存在」（L676）。"""
    _, contract = _pickup_overdue(seeded_db, "ACC-676")
    _raw_sql(
        seeded_db,
        "UPDATE installments SET order_id = 999676 WHERE id = %s",
        (contract.id,),
    )
    with pytest.raises(NotFound, match="分期合约所属订单不存在"):
        inst_cancel(
            seeded_db, contract.id, cancelled_on=TODAY, actor="pytest", reason="脏数据",
            refund_amount=Decimal("0"), refund_pool_id=None,
        )

def test_cancel_rejects_dangling_account(seeded_db):
    """orders.account_id 悬空 → 取消分期报「关联账号不存在」（L739）。"""
    account = _account(
        seeded_db,
        "ACC-739",
        business_mode="DISTRIBUTION",
        inventory_type="PICKUP",
    )
    order = _order(seeded_db, order_type="TH", account_id=account.id)
    contract = _contract(seeded_db, order.id)
    seeded_db.flush()
    _raw_sql(seeded_db, "UPDATE orders SET account_id = 999739 WHERE id = %s", (order.id,))
    with pytest.raises(NotFound, match="分期合约关联账号不存在"):
        inst_cancel(
            seeded_db, contract.id, cancelled_on=TODAY, actor="pytest", reason="脏数据",
            refund_amount=Decimal("0"), refund_pool_id=None,
        )


def test_settle_early_filters_settled_rows_but_keeps_one_cent(seeded_db):
    """首付付清，第一期舍入后付清，第二期还差一分。"""
    scales = dict(
        seeded_db.execute(
            text(
                "SELECT column_name, numeric_scale FROM information_schema.columns "
                "WHERE table_name = 'installment_schedules' "
                "AND column_name IN ('due_amount', 'received_amount', 'waived_amount')"
            )
        ).all()
    )
    assert scales == {"due_amount": 2, "received_amount": 2, "waived_amount": 2}

    _, contract = _pickup_overdue(seeded_db, "ACC-975")
    # 先实际入账，下面单独验证数据库精度，合约实收与流水须保持一致。
    for period_no, amount in enumerate(("100", "300", "299.99")):
        pay(seeded_db, contract.id, period_no=period_no, amount=amount, paid_on=TODAY, actor="pytest", pool_id=1)
    seeded_db.execute(
        text(
            "UPDATE installment_schedules SET received_amount = due_amount - "
            "CASE period_no WHEN 0 THEN 0 WHEN 1 THEN 0.004 WHEN 2 THEN 0.01 END "
            "WHERE installment_id = :iid"
        ),
        {"iid": contract.id},
    )
    seeded_db.expire_all()
    balances = seeded_db.execute(
        select(InstallmentSchedule.period_no, InstallmentSchedule.due_amount - InstallmentSchedule.received_amount)
        .where(InstallmentSchedule.installment_id == contract.id)
        .order_by(InstallmentSchedule.period_no)
    ).all()
    assert balances == [(0, 0), (1, 0), (2, Decimal("0.01"))]

    def _payments():
        return seeded_db.scalars(
            select(Cashflow).where(
                Cashflow.order_id == contract.order_id,
                Cashflow.category == "INSTALLMENT_PAYMENT",
            )
        ).all()

    before = {flow.id for flow in _payments()}
    result = inst_settlement.settle_early(
        seeded_db, contract.id, paid_on=TODAY, actor="pytest", pool_id=1
    )
    assert result.id == contract.id
    assert result.status == "SETTLED" and result.paid_amount == Decimal("700.00")
    created = [flow for flow in _payments() if flow.id not in before]
    assert len(created) == 1, "付清/超额付的行不得重复生成资金明细，只差 1 分的行必须结清"
    assert created[0].amount == Decimal("0.01")

def test_recover_rejects_dangling_order(seeded_db):
    """installments.order_id 悬空 → 回收账号报「没有所属订单」（L1061）。"""
    _, contract = _pickup_overdue(seeded_db, "ACC-1061")
    _raw_sql(
        seeded_db,
        "UPDATE installments SET order_id = 999161 WHERE id = %s",
        (contract.id,),
    )
    with pytest.raises(Validation, match="分期合约没有所属订单"):
        inst_recovery.recover_account(
            seeded_db, contract.id, occurred_on=TODAY, actor="pytest", note="脏数据", recovery_cost=0
        )
def test_recover_rejects_dangling_account(seeded_db):
    """orders.account_id 悬空 → 回收账号报「关联账号不存在」（L1068）。"""
    account = _account(
        seeded_db,
        "ACC-1068",
        business_mode="DISTRIBUTION",
        inventory_type="PICKUP",
    )
    order = _order(seeded_db, order_type="TH", account_id=account.id)
    contract = _contract(seeded_db, order.id)
    contract.status = InstallmentStatus.OVERDUE.value
    seeded_db.flush()
    _raw_sql(seeded_db, "UPDATE orders SET account_id = 999168 WHERE id = %s", (order.id,))
    with pytest.raises(NotFound, match="分期合约关联账号不存在"):
        inst_recovery.recover_account(
            seeded_db, contract.id, occurred_on=TODAY, actor="pytest", note="脏数据", recovery_cost=0
        )
