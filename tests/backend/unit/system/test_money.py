"""MONEY-01 金额精度契约：Decimal 量化、列精度与存储往返。"""
from __future__ import annotations

import random
from decimal import Decimal

import pytest

from app.core.money import (
    Amount,
    PRECISION,
    SCALE,
    require_non_negative,
    require_positive,
    to_money,
)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (Decimal("0.1") + Decimal("0.2"), "0.30"),
        ("1234.565", "1234.57"),
        (1234.564, "1234.56"),
        (0, "0.00"),
        ("0.005", "0.01"),
        ("1234567890123456.78", "1234567890123456.78"),
        ("0.01", "0.01"),
        ("-0.00", "0.00"),
        ("1e3", "1000.00"),
    ],
)
def test_to_money_quantizes_half_up(raw, expected):
    assert str(to_money(raw)) == expected




@pytest.mark.parametrize("bad", [None, True, "abc", float("nan"), float("inf"), "12,34.5"])
def test_invalid_amounts_rejected(bad):
    with pytest.raises(ValueError):
        to_money(bad)


def test_require_positive_and_non_negative():
    with pytest.raises(ValueError):
        require_positive("0.00")
    with pytest.raises(ValueError):
        require_positive("-1.00")
    assert require_positive("0.01") == Decimal("0.01")
    with pytest.raises(ValueError):
        require_non_negative("-0.01")
    assert require_non_negative("0.00") == Decimal("0.00")


def test_extreme_amount_is_rejected_as_validation_error():
    with pytest.raises(ValueError, match="合法金额"):
        to_money("1e1000")


def test_amount_column_roundtrip_is_lossless_at_business_scale():
    """DECIMAL(18,2) 的有效金额写入时必须保持 Decimal 且不丢失分位。"""
    amt = Amount()
    assert (amt.impl.precision, amt.impl.scale) == (PRECISION, SCALE) == (18, 2)
    assert amt.impl.asdecimal is True
    samples = [
        Decimal("0.01"),
        Decimal("1234.56"),
        Decimal("99999999.99"),
        Decimal("9999999999.99"),
        Decimal("9007199254740991.99"),
    ]
    bound = [amt.process_bind_param(s, None) for s in samples]
    assert all(isinstance(value, Decimal) for value in bound)
    out = [amt.process_result_value(value, None) for value in bound]
    assert out == samples
    assert all(isinstance(value, Decimal) for value in out)



def test_amount_bound_sum_matches_decimal():
    """两万笔金额绑定后仍可进行精确的十进制求和。"""
    amt = Amount()
    random.seed(7)
    rows = [Decimal(random.randrange(1, 1000000)) / 100 for _ in range(20000)]
    expected = sum(rows)
    values = [amt.process_bind_param(value, None) for value in rows]
    assert all(isinstance(value, Decimal) for value in values)
    actual = to_money(sum(values))
    assert actual == expected.quantize(Decimal("0.01"))
