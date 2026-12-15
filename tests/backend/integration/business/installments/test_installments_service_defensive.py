"""API-01 分期异常数据及数据库约束防御。"""

from __future__ import annotations

from integration.shared.installment_service_data import TODAY, _account, _order, _contract, _pickup_overdue, _raw_sql

from decimal import Decimal

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError

from app.core.errors import Conflict, NotFound, Validation
from app.domain.enums import (
    InstallmentContractType,
    InstallmentStatus)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import InstallmentSchedule
from app.business.installments import recovery as inst_recovery
from app.business.installments.repayments.cancel import cancel_installment as inst_cancel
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

# ------------------------------------------------------- 回收账号出售登记全流程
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

def test_amount_columns_lock_two_decimal_precision(seeded_db):
    """精度锁死在 2 位 → settle_early 的「零头 continue」在 PG 下不可达。

    该 continue 在 settlement.py 的 settle_early 循环里（现行 87 行，
    `outstanding <= 0`），原用例需要构造 received=0.996 的超精度脏行才能触发。
    但金额列是 NUMERIC(18,2)：直写 3 位小数会被 ROUND_HALF_UP 存成 1.00，
    `received + waived < due` 随即不成立、该行连 SQL 都查不出来，永远到不了 continue。

    本用例把「不可达」本身变成可执行断言 —— 若日后有人放宽列精度，这里先红，
    提示守卫重新变为可达、必须恢复脏数据用例：
      1) 结构：三张金额列的 numeric_scale 都是 2；
      2) 存储：直写 '0.996' 落库是 1.00（超精度零头根本进不了表）；
      3) 过滤：该行因 `received + waived < due` 不成立而被 settle_early 的查询排除。
    """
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
    _raw_sql(
        seeded_db,
        "UPDATE installment_schedules SET due_amount = '1.00', "
        "received_amount = '0.996', waived_amount = '0' WHERE installment_id = %s",
        (contract.id,),
    )
    seeded_db.expire_all()
    stored = seeded_db.scalar(
        select(InstallmentSchedule.received_amount).where(
            InstallmentSchedule.installment_id == contract.id
        )
    )
    assert stored == Decimal("1.00"), "NUMERIC(18,2) 应把 0.996 四舍五入成 1.00"

    selected = seeded_db.scalars(
        select(InstallmentSchedule).where(
            InstallmentSchedule.installment_id == contract.id,
            InstallmentSchedule.received_amount + InstallmentSchedule.waived_amount
            < InstallmentSchedule.due_amount,
        )
    ).all()
    assert selected == [], "取整后已无剩余应收，continue 分支拿不到任何行"


def test_overpaid_schedule_rejected_by_check_constraint(seeded_db):
    """received + waived > due 被 CHECK 约束拒绝 → 超额付的行结构上就不存在。

    这是「零头 continue」不可达的第一层保证（另两层见
    test_amount_columns_lock_two_decimal_precision：NUMERIC(18,2) 精度、
    settle_early 的 `received + waived < due` 过滤）。
    """
    _, contract = _pickup_overdue(seeded_db, "ACC-975")
    savepoint = seeded_db.begin_nested()
    with pytest.raises(IntegrityError):
        seeded_db.execute(
            text(
                "UPDATE installment_schedules SET received_amount = due_amount + 5 "
                "WHERE installment_id = :iid AND period_no = 1"
            ),
            {"iid": contract.id},
        )
    savepoint.rollback()


def test_settle_early_filters_settled_rows_but_keeps_one_cent(seeded_db):
    """已付清的行被过滤、只差 1 分仍结清 → 「零头 continue」永远无输入。

    证明 SQL 条件 `received + waived < due` 已把零余额行拦干净，且用的是 `<` 不是
    `<=`，不会误杀真实应收。
    """
    _, contract = _pickup_overdue(seeded_db, "ACC-975")
    periods = seeded_db.scalars(
        select(InstallmentSchedule.period_no)
        .where(InstallmentSchedule.installment_id == contract.id)
        .order_by(InstallmentSchedule.period_no)
    ).all()
    assert periods == [0, 1, 2]

    # period 0 付清（等于）、period 1 也付清：两者都必须被 SQL 过滤掉
    _raw_sql(
        seeded_db,
        "UPDATE installment_schedules SET received_amount = due_amount "
        "WHERE installment_id = %s AND period_no IN (0, 1)",
        (contract.id,),
    )
    # period 2 只差 1 分：必须仍被查出并结清，证明过滤没误杀
    _raw_sql(
        seeded_db,
        "UPDATE installment_schedules SET received_amount = due_amount - 0.01 "
        "WHERE installment_id = %s AND period_no = 2",
        (contract.id,),
    )
    seeded_db.expire_all()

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
