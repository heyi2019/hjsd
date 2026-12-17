"""Short-lived copies of parsed import workbooks. A cache miss requires re-upload."""
from collections import OrderedDict
from dataclasses import dataclass
from hashlib import sha256
from secrets import token_urlsafe
from sys import getsizeof
from threading import Lock, Timer
from time import monotonic

from app.business.orders.importing.parsing.parser import ImportTable

_TTL = 300
_MAX_BYTES = 32 * 1024 * 1024
_MAX_ENTRIES = 16


@dataclass(frozen=True, slots=True)
class Workbook:
    user_id: int
    session_digest: bytes
    mapping: str
    tables: dict[str, ImportTable]
    expires: float
    size: int


_workbooks: OrderedDict[str, Workbook] = OrderedDict()
_lock = Lock()
_size = 0
_expiry_timer: Timer | None = None


def _remove(key: str) -> None:
    global _size
    _size -= _workbooks.pop(key).size


def _expire(now: float) -> None:
    for key, entry in list(_workbooks.items()):
        if entry.expires <= now:
            _remove(key)


def _schedule_expiry_locked(now: float) -> None:
    global _expiry_timer
    if _expiry_timer is not None or not _workbooks:
        return
    delay = max(0, min(entry.expires for entry in _workbooks.values()) - now)
    _expiry_timer = Timer(delay, _expire_workbooks)
    _expiry_timer.daemon = True
    _expiry_timer.start()


def _expire_workbooks() -> None:
    global _expiry_timer
    with _lock:
        _expiry_timer = None
        now = monotonic()
        _expire(now)
        _schedule_expiry_locked(now)


def remember_workbook(user_id: int, authorization: str, mapping: str, tables: dict[str, ImportTable]) -> str | None:
    size = getsizeof(tables) + getsizeof(mapping)
    for table in tables.values():
        size += getsizeof(table) + getsizeof(table.rows) + getsizeof(table.headers)
        size += sum(map(getsizeof, table.headers))
        for row in table.rows:
            size += getsizeof(row) + getsizeof(row.values) + getsizeof(row.sheet) + sum(map(getsizeof, row.values))
            if size > _MAX_BYTES:
                return None
    now = monotonic()
    key = token_urlsafe(24)
    with _lock:
        global _size
        _expire(now)
        while _workbooks and (_size + size > _MAX_BYTES or len(_workbooks) >= _MAX_ENTRIES):
            _remove(next(iter(_workbooks)))
        _workbooks[key] = Workbook(user_id, sha256(authorization.encode()).digest(), mapping, tables, now + _TTL, size)
        _size += size
        _schedule_expiry_locked(now)
    return key


def find_workbook(key: str, user_id: int, authorization: str, mapping: str) -> dict[str, ImportTable] | None:
    with _lock:
        _expire(monotonic())
        entry = _workbooks.get(key)
        if entry is None or (entry.user_id, entry.session_digest, entry.mapping) != (
            user_id, sha256(authorization.encode()).digest(), mapping,
        ):
            return None
        _workbooks.move_to_end(key)
        return entry.tables
