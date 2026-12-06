"""REVERSAL-03 下线冲销写入后，不同账簿和方向均不能生成反向流水。"""
from datetime import date

import pytest
from sqlalchemy import select

from app.core.errors import Validation
from app.domain.trade_models.cashflow import Cashflow
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.cashflow.writes.reverse import reverse_cashflow


@pytest.mark.parametrize("direction", ["IN", "OUT"])
@pytest.mark.parametrize("ledger_type", ["BUSINESS", "STUDIO"])
def test_reversal_service_rejects_new_writes(seeded_db, direction, ledger_type):
    attribute = "SELF_REVENUE" if direction == "IN" else "OPERATING_EXPENSE"
    flow = create_cashflow(seeded_db, pool_id=1, occurred_on=date(2026, 10, 17),
        direction=direction, ledger_type=ledger_type, accounting_attribute=attribute,
        category="OTHER", amount="10", actor="pytest")
    with pytest.raises(Validation, match="冲销已下线"):
        reverse_cashflow(seeded_db, flow.id, reversed_on=date(2026, 10, 17),
                         actor="pytest", reason="误登记")
    assert seeded_db.scalar(select(Cashflow.id).where(
        Cashflow.source_type == "REVERSAL", Cashflow.source_id == flow.flow_no)) is None
