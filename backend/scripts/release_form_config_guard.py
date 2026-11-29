"""校验本地发布中已审查的旧表单配置在迁移前没有变化。"""
from __future__ import annotations

import hmac
import re
import sys
from pathlib import Path

from sqlalchemy import text


# 在同一快照中检查四项旧定义可能对应的历史扩展键，不读取具体值。
HISTORY_MATCHES_SQL = """
(EXISTS (SELECT 1 FROM order_form_fields f JOIN orders o
 ON (CASE WHEN jsonb_typeof(o.form_extra::jsonb) = 'object' THEN o.form_extra::jsonb ELSE '{}'::jsonb END) ? f.field_key
 WHERE f.order_type_code = 'ORDEREDIT')
 OR EXISTS (SELECT 1 FROM order_form_fields f JOIN cashflow c
 ON (CASE WHEN jsonb_typeof(c.form_extra::jsonb) = 'object' THEN c.form_extra::jsonb ELSE '{}'::jsonb END) ? f.field_key
 WHERE f.order_type_code IN ('FUNDFLOW','FUNDREVERSE','FUNDREPAIR')))
"""

# PostgreSQL 负责规范化 JSON；字段和板块整行及历史键命中状态均纳入，不输出配置内容。
FORM_CONFIG_DIGEST_SQL = f"""
SELECT encode(sha256(convert_to(jsonb_build_object(
  'fields', coalesce((SELECT jsonb_agg(to_jsonb(f) ORDER BY f.id)
    FROM order_form_fields f WHERE f.order_type_code IN
    ('ORDEREDIT','FUNDFLOW','FUNDREVERSE','FUNDREPAIR')), '[]'::jsonb),
  'sections', coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id)
    FROM order_form_section_labels s WHERE s.order_type_code IN
    ('ORDEREDIT','FUNDFLOW','FUNDREVERSE','FUNDREPAIR')), '[]'::jsonb),
  'history_matches', {HISTORY_MATCHES_SQL}
)::text, 'UTF8')), 'hex')
"""

FORM_CONFIG_AUDIT_SQL = f"""
SELECT json_build_object(
  'digest', ({FORM_CONFIG_DIGEST_SQL}),
  'revision', (SELECT json_agg(version_num ORDER BY version_num) FROM alembic_version),
  'fields', coalesce((SELECT json_agg(row_to_json(f) ORDER BY f.id)
    FROM order_form_fields f WHERE f.order_type_code IN
    ('ORDEREDIT','FUNDFLOW','FUNDREVERSE','FUNDREPAIR')), '[]'::json),
  'sections', coalesce((SELECT json_agg(row_to_json(s) ORDER BY s.id)
    FROM order_form_section_labels s WHERE s.order_type_code IN
    ('ORDEREDIT','FUNDFLOW','FUNDREVERSE','FUNDREPAIR')), '[]'::json)
)
"""


def form_config_digest(engine) -> str:
    with engine.begin() as connection:
        connection.execute(text("SET TRANSACTION READ ONLY"))
        digest = connection.scalar(text(FORM_CONFIG_DIGEST_SQL))
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError("无法核实表单配置摘要")
    return digest


def verify_form_config(engine, expected: str) -> None:
    if not re.fullmatch(r"[0-9a-f]{64}", expected):
        raise ValueError("表单配置摘要格式无效")
    if not hmac.compare_digest(form_config_digest(engine), expected):
        raise ValueError("已审查的表单配置发生变化")


def main() -> None:
    if sys.argv[1:] == ["--sql"]:
        print(FORM_CONFIG_DIGEST_SQL.strip() + ";")
        return
    if sys.argv[1:] == ["--audit-sql"]:
        print(FORM_CONFIG_AUDIT_SQL.strip() + ";")
        return
    if len(sys.argv) != 2:
        raise SystemExit("需要提供已审查的表单配置摘要")
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from app.core.database import get_engine
    try:
        verify_form_config(get_engine(), sys.argv[1])
    except Exception:
        raise SystemExit("已审查表单配置校验失败，已中止迁移") from None
    print("已审查表单配置校验通过")


if __name__ == "__main__":
    main()
