"""需要一致读取的资金和经营查询共用的事务快照。"""
from typing import Annotated

from fastapi import Depends
from sqlalchemy.engine import Connection
from sqlalchemy.orm import Session

from app.core.database import get_db


def report_snapshot(db: Annotated[Session, Depends(get_db)]) -> None:
    """鉴权及报表各次读取共用同一事务快照，保留导出审计写入。"""
    bind = db.get_bind()
    # 调用方已经启动外部事务时沿用其隔离级别，禁止中途修改。
    if not db.in_transaction() and not (isinstance(bind, Connection) and bind.in_transaction()):
        db.connection(execution_options={"isolation_level": "REPEATABLE READ"})
