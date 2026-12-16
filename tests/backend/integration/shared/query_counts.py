"""仅记录当前连接在一次业务读取内执行的查询，不保留参数原文。"""
from collections import Counter
from contextlib import contextmanager
from hashlib import sha256

from sqlalchemy import event


@contextmanager
def count_selects(session):
    connection = session.connection()
    counts = Counter()

    def record(_connection, _cursor, statement, parameters, _context, _many):
        if statement.lstrip().upper().startswith(("SELECT", "WITH ")):
            counts[statement, sha256(repr(parameters).encode()).digest()] += 1

    event.listen(connection, "before_cursor_execute", record)
    try:
        yield counts
    finally:
        event.remove(connection, "before_cursor_execute", record)
