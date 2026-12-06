"""工资项目配置管理。"""
from sqlalchemy.orm import Session

from app.core.errors import NotFound, Validation
from app.domain.payroll import PayrollProject
from app.shared.audit import record_audit


def create_project(db: Session, *, name: str, kind: str, actor: str) -> PayrollProject:
    name = name.strip()
    if not name or len(name) > 100 or kind not in {"BONUS", "DEDUCTION"}:
        raise Validation("工资项目名称或类型无效")
    project = PayrollProject(name=name, kind=kind, created_by=actor, updated_by=actor)
    db.add(project)
    db.flush()
    record_audit(db, action="PAYROLL_PROJECT_CREATE", entity_type="payroll_project", entity_id=project.id,
                 actor=actor, after={"name": name, "kind": kind})
    return project


def update_project(db: Session, *, project_id: int, name: str, active: bool, actor: str) -> PayrollProject:
    project = db.get(PayrollProject, project_id, with_for_update=True)
    if project is None:
        raise NotFound("工资项目不存在")
    name = name.strip()
    if not name or len(name) > 100:
        raise Validation("工资项目名称无效")
    before = {"name": project.name, "active": project.active}
    project.name, project.active, project.updated_by = name, active, actor
    record_audit(db, action="PAYROLL_PROJECT_UPDATE", entity_type="payroll_project", entity_id=project.id,
                 actor=actor, before=before, after={"name": name, "active": active})
    return project
