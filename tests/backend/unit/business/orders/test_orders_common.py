"""ORDER-01 orders 领域共用校验覆盖（补充 _common 未覆盖分支）。"""
from __future__ import annotations

from decimal import Decimal

import pytest

from app.core.errors import Validation
from app.core.input_validation import non_negative_amount
from app.business.orders.participant_schema import CustomerDraftInput, CounterpartyDraftInput


def test_non_negative_money_rejects_negative_value():
    with pytest.raises(Validation):
        non_negative_amount(Decimal("-1"), field="amount")


def test_non_negative_money_rejects_non_numeric_string():
    with pytest.raises(Validation):
        non_negative_amount("not-a-number", field="amount")


def test_participant_drafts_accept_new_profile_fields():
    customer = CustomerDraftInput(display_name="客户甲", role="SELLER", extra_values={"region": "华南"})
    supplier = CounterpartyDraftInput(display_name="供货方甲", type="PEER", role="PEER", source="渠道", extra_values={"level": "A"})
    assert customer.model_dump()["extra_values"] == {"region": "华南"}
    assert supplier.model_dump()["source"] == "渠道"
    assert supplier.model_dump()["extra_values"] == {"level": "A"}
