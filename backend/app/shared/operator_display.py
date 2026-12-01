"""业务操作人的只读展示规则，按一批记录预加载员工姓名。"""
from collections.abc import Iterable, Sequence
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.users import User
from app.shared.user_identity import actor_display_names


def employee_names_by_id(db: Session, ids: set[int]) -> dict[int, str]:
    if not ids:
        return {}
    rows = db.execute(select(User.id, User.display_name, User.username).where(User.id.in_(ids)))
    return {user_id: name or username for user_id, name, username in rows}


@dataclass
class OperatorDisplay:
    employees: dict[int, str]
    accounts: dict[str, str]

    @classmethod
    def load(cls, db: Session, records: Iterable[tuple[Sequence[int] | None, str | None]]) -> "OperatorDisplay":
        ids: set[int] = set()
        accounts: set[str] = set()
        for operators, account in records:
            if operators:
                ids.update(operators)
            elif account:
                accounts.add(account)
        return cls(employee_names_by_id(db, ids), actor_display_names(db, list(accounts)))

    def label(self, operators: Sequence[int] | None, account: str | None = None) -> str | None:
        if operators:
            return "、".join(self.employees.get(uid, f"用户 {uid}") for uid in operators)
        return self.accounts.get(account, account) if account else account
