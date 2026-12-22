"""API-01 工作台五时段调度模型的纯校验规则（无数据库依赖）。"""
from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.workbench.overview.day_schedule import DayPeriod, DaySchedule, _DEFAULT, _stored


def _valid_data() -> dict:
    return {
        "predawn": {"start": "00:00", "greeting": "凌晨好"},
        "morning": {"start": "06:00", "greeting": "上午好"},
        "noon": {"start": "11:00", "greeting": "中午好"},
        "afternoon": {"start": "13:00", "greeting": "下午好"},
        "evening": {"start": "18:00", "greeting": "晚上好"},
    }


def test_default_schedule_is_valid_and_stored_falls_back_to_it():
    assert DaySchedule.model_validate(_valid_data()) == _DEFAULT
    assert _stored(None) == _DEFAULT
    assert _stored([_valid_data()]) == _DEFAULT


def test_schedule_start_times_must_increase_strictly():
    data = _valid_data()
    data["noon"]["start"] = "06:00"
    with pytest.raises(ValidationError, match="须严格递增"):
        DaySchedule.model_validate(data)


@pytest.mark.parametrize("bad_start", ["24:00", "9:00", "06:60", "06:00:00"])
def test_period_start_requires_hh_mm(bad_start: str):
    with pytest.raises(ValidationError):
        DayPeriod(start=bad_start, greeting="上午好")


@pytest.mark.parametrize("bad_greeting", ["", "   ", "你" * 41])
def test_period_greeting_requires_non_blank_short_text(bad_greeting: str):
    with pytest.raises(ValidationError):
        DayPeriod(start="06:00", greeting=bad_greeting)


def test_period_image_requires_sha256_hex_digest():
    with pytest.raises(ValidationError):
        DayPeriod(start="06:00", greeting="上午好", image="not-a-digest")
    assert DayPeriod(start="06:00", greeting="上午好", image="a" * 64).image == "a" * 64
