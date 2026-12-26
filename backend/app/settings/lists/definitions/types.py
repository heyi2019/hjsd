from __future__ import annotations

from dataclasses import dataclass
from typing import Literal


@dataclass(frozen=True)
class ListColumn:
    key: str
    label: str
    locked: bool = False
    value_set: str | None = None
    default_fixed: Literal["left", "right"] | None = None


@dataclass(frozen=True)
class ListScope:
    code: str
    label: str
    columns: tuple[ListColumn, ...]
    desktop_only: bool = False
