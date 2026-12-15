"""为与合作方校验无关的押金测试准备有效对手方。"""
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.parties import Counterparty


def deposit_counterparty(session: Session) -> int:
    name = "押金测试合作方"
    party = session.scalar(select(Counterparty).where(Counterparty.display_name == name))
    if party is None:
        party = Counterparty(
            counterparty_no=f"TST-{uuid4().hex[:12]}", display_name=name,
            type="PEER", status="ACTIVE", created_by="pytest", updated_by="pytest",
        )
        session.add(party)
        session.flush()
    return party.id
