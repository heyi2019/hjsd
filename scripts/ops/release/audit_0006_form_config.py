"""在同一生产只读快照内核查 0006 旧表单配置并取得摘要。"""
from __future__ import annotations

import base64
import importlib.util
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
KEYS = (
    "order_type_code", "field_key", "label", "field_type", "options", "flow_direction",
    "required", "required_when", "is_active", "sort_order", "locked", "is_custom", "section", "note",
)


def audit_0006_form_config(revision: str, *, ssh_prefix: list[str] | None = None) -> str:
    baseline = json.loads((ROOT / "scripts/ops/release/0006_form_config_baseline.json").read_text(encoding="utf-8"))
    if not isinstance(baseline, list) or len(baseline) != 22:
        raise ValueError("表单配置基线无效")
    encoded = base64.b64encode(json.dumps(baseline, ensure_ascii=False).encode()).decode("ascii")
    spec = importlib.util.spec_from_file_location("release_form_config_guard", ROOT / "backend/scripts/release_form_config_guard.py")
    if not spec or not spec.loader:
        raise ValueError("无法读取表单配置审查规则")
    guard = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(guard)
    projection = ", ".join(f"'{key}', f.item->'{key}'" for key in KEYS)
    sql = f"""
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH inspected AS (SELECT ({guard.FORM_CONFIG_AUDIT_SQL})::jsonb AS data)
SELECT json_build_object(
 'digest', data->>'digest', 'revision', data->'revision', 'history_matches', {guard.HISTORY_MATCHES_SQL},
 'matches', data->'sections' = '[]'::jsonb AND
   (SELECT coalesce(jsonb_agg(jsonb_build_object({projection})
      ORDER BY f.item->>'order_type_code' COLLATE \"C\", f.item->>'field_key' COLLATE \"C\"), '[]'::jsonb)
    FROM jsonb_array_elements(data->'fields') AS f(item)) =
      convert_from(decode('{encoded}', 'base64'), 'UTF8')::jsonb)
FROM inspected;
COMMIT;
"""
    remote = """set -euo pipefail
cd /opt/heijin/deploy
docker compose exec -T db sh -c 'exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'HEIJIN_AUDIT_SQL'
""" + sql + "\nHEIJIN_AUDIT_SQL\n"
    result = subprocess.check_output(
        [*(ssh_prefix or ["ssh"]), "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "heijin-prod", "bash", "-s"],
        input=remote, text=True,
    )
    try:
        data = json.loads(result)
    except (TypeError, json.JSONDecodeError) as exc:
        raise ValueError("无法读取生产表单配置核查结果") from exc
    if not isinstance(data, dict) or data.get("revision") != [revision]:
        raise ValueError("生产迁移版本在表单配置核查时发生变化")
    digest = data.get("digest")
    if data.get("history_matches") is not False:
        raise ValueError("生产历史扩展数据可能关联旧表单，已中止发布")
    if data.get("matches") is not True or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError("生产表单配置与已审查系统基线不一致，已中止发布")
    return digest
