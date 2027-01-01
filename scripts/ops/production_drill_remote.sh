#!/usr/bin/env bash
set -Eeuo pipefail

token="${1:-}"
expected_archive_hash="${2:-}"
[[ "$token" =~ ^[0-9a-f]{20}$ && "$expected_archive_hash" =~ ^[0-9a-f]{64}$ ]] || exit 2
stage="/tmp/heijin-server-drill-$token"
database="heijin_erp_drill_$token"
dump="/tmp/heijin-drill-$token.dump"
[[ -d "$stage" && ! -L "$stage" && -f "$stage/source.tar" ]] || exit 2
created=0
snapshot_created=0
cleanup() {
  status=$?
  trap - EXIT HUP INT TERM
  set +e
  cleanup_status=0
  if [[ "$created" == 1 ]]; then
    docker compose exec -T db sh -c 'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "DROP DATABASE IF EXISTS \"$1\" WITH (FORCE)"' sh "$database" </dev/null >/dev/null 2>&1 || cleanup_status=1
  fi
  if [[ "$snapshot_created" == 1 ]]; then
    docker compose exec -T db sh -c 'case "$1" in /tmp/heijin-drill-*.dump) rm -f -- "$1";; *) exit 2;; esac' sh "$dump" </dev/null || cleanup_status=1
  fi
  if [[ "$stage" == "/tmp/heijin-server-drill-$token" && ! -L "$stage" ]]; then
    rm -rf -- "$stage" || cleanup_status=1
  else
    cleanup_status=1
  fi
  if [[ "$cleanup_status" == 0 ]]; then echo '服务器隔离演练资源已清理'; else echo '临时资源清理未完成，请检查服务器隔离资源' >&2; status=1; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
cd /opt/heijin/deploy
# 持有共享锁直至演练资源清理完成，避免清理器误删即将使用的演练镜像。
exec 8>>.local-cd.lock
flock -s -w 180 8

actual_hash="$(sha256sum "$stage/source.tar" | cut -d' ' -f1)"
[[ "$actual_hash" == "$expected_archive_hash" ]] || { echo '候选源码校验失败' >&2; exit 1; }
tar -xf "$stage/source.tar" -C "$stage"
[[ -f "$stage/VERSION" && -f "$stage/backend/alembic.ini" && -f "$stage/deploy/scripts/schema_diff.py" ]] || exit 1
backend_container="$(docker compose ps -q backend)"
[[ -n "$backend_container" ]]
network="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$backend_container")"
[[ "$network" =~ ^[a-zA-Z0-9_.-]+$ ]] || { echo '无法确认服务器网络' >&2; exit 1; }

# 演练脚本使用只读挂载的候选源码，持久镜像只包含解释器和依赖。
runtime_key="$(cd "$stage" && sha256sum backend/Dockerfile backend/requirements.lock.txt | sha256sum | cut -d' ' -f1)"
candidate_image="heijin-drill-runtime:$runtime_key"
if docker image inspect "$candidate_image" >/dev/null 2>&1; then
  echo '==> 复用与候选依赖锁匹配的演练运行层'
else
  echo '==> 构建候选依赖对应的隔离演练运行层'
  docker build --platform linux/amd64 --target runtime-deps -t "$candidate_image" -f "$stage/backend/Dockerfile" "$stage" >"$stage/image-build.log" 2>&1 || { echo '候选演练运行层构建失败' >&2; exit 1; }
fi
[[ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$candidate_image")" == linux/amd64 ]] || { echo '候选演练镜像架构不正确' >&2; exit 1; }

echo '==> 服务器内部创建生产快照，不传输数据'
docker compose exec -T db sh -c '
  set -eu
  test "$POSTGRES_DB" = heijin_erp
  case "$1" in /tmp/heijin-drill-*.dump) ;; *) exit 2;; esac
  umask 077
  (set -C; : > "$1")
' sh "$dump" </dev/null >"$stage/dump.log" 2>&1
snapshot_created=1
docker compose exec -T db sh -c '
  set -eu
  test "$POSTGRES_DB" = heijin_erp
  exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-privileges -f "$1"
' sh "$dump" </dev/null >>"$stage/dump.log" 2>&1

echo '==> 恢复到服务器独立临时库'
docker compose exec -T db sh -c 'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "CREATE DATABASE \"$1\""' sh "$database" </dev/null >"$stage/create.log" 2>&1
created=1
docker compose exec -T db sh -c 'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "REVOKE CONNECT ON DATABASE \"$1\" FROM PUBLIC"' sh "$database" </dev/null >"$stage/revoke.log" 2>&1
docker compose exec -T db sh -c 'exec pg_restore -U "$POSTGRES_USER" -d "$1" --no-owner --no-privileges --single-transaction "$2"' sh "$database" "$dump" </dev/null >"$stage/restore.log" 2>&1

query_database() {
  docker compose exec -T db sh -c 'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -A -t -c "$2"' sh "$database" "$1" </dev/null
}
rows_sql="SELECT (SELECT count(*) FROM orders), (SELECT count(*) FROM cashflow), (SELECT count(*) FROM pools), (SELECT count(*) FROM teams), (SELECT count(*) FROM users), (SELECT count(*) FROM game_type_options)"
identity_labels="SELECT 'pool:'||id||':'||name AS s FROM pools UNION ALL SELECT 'team:'||id||':'||name FROM teams UNION ALL SELECT 'game:'||id||':'||name FROM game_type_options UNION ALL SELECT 'channel:'||g.id||':'||e.n||':'||coalesce(e.item->>'label',e.item #>> '{}','') FROM game_type_options g CROSS JOIN LATERAL json_array_elements(CASE WHEN json_typeof(g.channel_regions::json)='array' THEN g.channel_regions::json ELSE '[]'::json END) WITH ORDINALITY AS e(item,n)"
labels_body="$identity_labels UNION ALL SELECT 'option:'||o.code||':'||e.n||':'||coalesce(e.item->>'label',e.item #>> '{}','') FROM option_sets o CROSS JOIN LATERAL json_array_elements(CASE WHEN json_typeof(o.options::json)='array' THEN o.options::json ELSE '[]'::json END) WITH ORDINALITY AS e(item,n) WHERE o.code NOT IN ('GAME_REFERENCE_ARCHIVE', 'CUSTOMER_STATUS', 'COUNTERPARTY_STATUS', 'AUDIT_ACTION', 'LEAD_STATUS', 'STUDIO_EXPENSE_POOL', 'REFUND_RESPONSIBILITY', 'QUALITY_SEVERITY', 'POOL_STATUS', 'FUND_FLOW_ACCOUNTING_ATTRIBUTE', 'STUDIO_INCOME_ITEM')"
labels_sql="SELECT md5(coalesce(json_agg(s ORDER BY s)::text,'[]')) FROM ($labels_body) q"
# 明细查询仅在摘要不一致时用于白名单判定（0005 迁移有意新增押金部分损失状态）。
labels_detail_sql="SELECT s FROM ($labels_body) q ORDER BY s"
# 0023 → 0024 的字典逐行校验由 Python 完成，第二份摘要仍校验账户、团队、游戏、渠道。
if [[ "$(query_database 'SELECT version_num FROM alembic_version')" == 0023 ]] &&
   [[ -f "$stage/backend/alembic/squashed_versions/0024_order_operators.py" ]]; then
  labels_body="$identity_labels"
  labels_sql="SELECT md5(coalesce(json_agg(s ORDER BY s)::text,'[]')) FROM ($labels_body) q"
  labels_detail_sql="SELECT s FROM ($labels_body) q ORDER BY s"
fi
before_rows="$(query_database "$rows_sql")"
before_labels="$(query_database "$labels_sql")"
# comm 要求两侧同规则排序；用 LC_ALL=C sort 消除数据库 collation 与 shell 的差异。
query_database "$labels_detail_sql" | LC_ALL=C sort >"$stage/labels-before"
[[ "$(query_database 'SELECT count(*) FROM alembic_version')" == 1 ]]

echo '==> 在临时库运行候选版本迁移并核对 ORM 结构'
cat > "$stage/run_migration.py" <<'PY'
import os
import re
import subprocess
import sys
from importlib.metadata import version
from pathlib import Path
from runpy import run_path
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from alembic.config import Config
from alembic.script import ScriptDirectory

sys.path.insert(0, '/candidate/backend')
from scripts.release_form_field_impact import verify_0011_options, verify_0012_income_options, verify_audit_action_options, verify_lead_status_options, verify_migration_fields, verify_option_sets

def option_snapshot(connection):
    # 和 deploy.sh 的 option_sets_snapshot 使用相同的字段和顺序。
    rows = connection.execute(text('SELECT id, code, label, "group", editable, options, description FROM option_sets ORDER BY code'))
    return [list(row) for row in rows]


def migration_field_snapshot(engine):
    with engine.connect() as connection:
        revisions = connection.execute(text('SELECT version_num FROM alembic_version')).scalars().all()
        if len(revisions) != 1:
            raise RuntimeError('演练库迁移版本不唯一')
        fields = connection.execute(text(
            'SELECT id, order_type_code, field_key, is_custom FROM order_form_fields ORDER BY id'
        )).all()
        return revisions[0], [tuple(row) for row in fields]

name = os.environ['DRILL_DATABASE']
if not re.fullmatch(r'heijin_erp_drill_[0-9a-f]{20}', name):
    raise SystemExit('invalid temporary database')
source = make_url(os.environ['DATABASE_URL'])
if source.get_backend_name() != 'postgresql' or source.host != 'db' or source.database != 'heijin_erp':
    raise SystemExit('unexpected production database configuration')
env = dict(os.environ)
env['DATABASE_URL'] = source.set(database=name).render_as_string(hide_password=False)
env['PYTHONPATH'] = '/candidate/backend'
dockerfile = Path('/candidate/backend/Dockerfile').read_text(encoding='utf-8')
bases = re.findall(r'(?m)^FROM\s+python:(\d+)\.(\d+)-(?:alpine|slim-bookworm)(?:\s|$)', dockerfile)
if not bases or tuple(map(int, bases[-1])) != sys.version_info[:2]:
    raise SystemExit('服务器运行时 Python 与候选镜像不一致')
locked = Path('/candidate/backend/requirements.lock.txt').read_text(encoding='utf-8').splitlines()
server = Path('/app/requirements.server.txt').read_text(encoding='utf-8').splitlines()
# 镜像只移除本机微博助手的两个包，服务依赖仍须与候选锁逐项一致。
if server != [line for line in locked if not line.startswith(('playwright==', 'pyee=='))]:
    raise SystemExit('服务器依赖清单与候选锁文件不一致')
for line in server:
    if not line or line[0].isspace() or line.startswith('#'):
        continue
    requirement = re.fullmatch(r'([A-Za-z0-9_.-]+)==([^\s;]+)', line)
    if not requirement or version(requirement[1]) != requirement[2]:
        raise SystemExit('服务器运行时依赖与候选锁文件不一致')
engine = create_engine(env['DATABASE_URL'])
with engine.connect() as connection:
    if connection.scalar(text('SELECT current_database()')) != name:
        raise SystemExit('incorrect temporary database')
cfg = Config('/candidate/backend/alembic.ini')
before_revision, before_rows = migration_field_snapshot(engine)
with engine.connect() as connection:
    before_options = option_snapshot(connection)
    before_audit = connection.execute(text("SELECT options FROM option_sets WHERE code='AUDIT_ACTION'")).first()
    before_lead = connection.execute(text("SELECT options FROM option_sets WHERE code='LEAD_STATUS'")).first()
    before_income = connection.execute(text("SELECT options FROM option_sets WHERE code='STUDIO_INCOME_ITEM'")).first()
    before_0011 = dict(connection.execute(text("SELECT code, options FROM option_sets WHERE code IN ('STUDIO_EXPENSE_POOL','REFUND_RESPONSIBILITY','QUALITY_SEVERITY','POOL_STATUS','FUND_FLOW_ACCOUNTING_ATTRIBUTE')")).all())
# 先以旧版表结构执行与生产 --check 相同的只读业务检查。
subprocess.run(['python3', '-c', """
import os
from sqlalchemy import text
from app.core.database import get_session_factory
from app.workbench.ai_finder.release_training import run
with get_session_factory()() as session:
    session.execute(text("SET TRANSACTION READ ONLY"))
    if session.scalar(text("SELECT current_database()")) != os.environ["DRILL_DATABASE"]:
        raise RuntimeError("预检目标不是演练库")
    run(session, apply=False)
    session.rollback()
"""], env=env, check=True)
subprocess.run(['alembic', 'upgrade', 'head'], env=env, check=True)
after_revision, after_rows = migration_field_snapshot(engine)
verify_migration_fields(before_revision, after_revision, before_rows, after_rows, cfg)
with engine.connect() as connection:
    after_options = option_snapshot(connection)
    after_audit = connection.execute(text("SELECT options FROM option_sets WHERE code='AUDIT_ACTION'")).first()
    after_lead = connection.execute(text("SELECT options FROM option_sets WHERE code='LEAD_STATUS'")).first()
    after_income = connection.execute(text("SELECT options FROM option_sets WHERE code='STUDIO_INCOME_ITEM'")).first()
    after_0011 = dict(connection.execute(text("SELECT code, options FROM option_sets WHERE code IN ('STUDIO_EXPENSE_POOL','REFUND_RESPONSIBILITY','QUALITY_SEVERITY','POOL_STATUS','FUND_FLOW_ACCOUNTING_ATTRIBUTE')")).all())
verify_option_sets(before_revision, after_revision, before_options, after_options, cfg)
if (before_audit is None) != (after_audit is None):
    raise RuntimeError('审计动作字典被新增或删除')
scripts = ScriptDirectory.from_config(cfg)
crossed_0012 = any(revision.revision == '0012' for revision in scripts.iterate_revisions(after_revision, before_revision))
if (before_income is not None and before_income[0] is None) or (after_income is not None and after_income[0] is None):
    raise ValueError('收入科目选项为空值，无法核对')
verify_0012_income_options(before_income[0] if before_income else None, after_income[0] if after_income else None, migration_applied=crossed_0012)
if (before_lead is None) != (after_lead is None):
    raise RuntimeError('需求状态字典被新增或删除')
crossed_0011 = any(revision.revision == '0011' for revision in scripts.iterate_revisions(after_revision, before_revision))
if (before_revision, after_revision) != ('0023', '0024'):
    verify_0011_options(before_0011, after_0011, migration_applied=crossed_0011)
crossed_0010 = any(revision.revision == '0010' for revision in scripts.iterate_revisions(after_revision, before_revision))
verify_lead_status_options(before_lead[0] if before_lead else None, after_lead[0] if after_lead else None, migration_applied=crossed_0010)
crossed_0008 = any(revision.revision == '0008' for revision in scripts.iterate_revisions(after_revision, before_revision))
labels = run_path('/candidate/backend/alembic/steps_0008/0010_audit_action_labels.py')['LABELS']
crossed_0017 = any(revision.revision == '0017' for revision in scripts.iterate_revisions(after_revision, before_revision))
if (before_revision, after_revision) != ('0023', '0024'):
    verify_audit_action_options(before_audit[0] if before_audit else None, after_audit[0] if after_audit else None,
                                labels, migration_applied=crossed_0008, crossed_0017=crossed_0017)
subprocess.run(['python3', '-m', 'scripts.ensure_idempotency_records', '--apply'], env=env, check=True)
subprocess.run(['python3', '/candidate/deploy/scripts/schema_diff.py', name], env=env, check=True)
subprocess.run(['python3', '-m', 'app.workbench.ai_finder.release_training', '--drill'], env=env, check=True)
expected = ScriptDirectory.from_config(cfg).get_current_head()
with engine.connect() as connection:
    if connection.scalar(text('SELECT version_num FROM alembic_version')) != expected:
        raise SystemExit('临时库迁移编号与候选版本不一致')
engine.dispose()
PY
chmod 600 "$stage/run_migration.py"
if ! docker run --rm --network "$network" --env-file /opt/heijin/deploy/.env -e "DRILL_DATABASE=$database" \
  -v "$stage/VERSION:/candidate/VERSION:ro" -v "$stage/backend:/candidate/backend:ro" -v "$stage/deploy:/candidate/deploy:ro" \
  -v "$stage/run_migration.py:/candidate/run_migration.py:ro" -w /candidate/backend \
  --entrypoint python3 "$candidate_image" /candidate/run_migration.py </dev/null >"$stage/migration.log" 2>&1; then
  echo '候选代码迁移或结构比对失败' >&2
  sed -n '/ORM 表数/p; /^    -/p' "$stage/migration.log" >&2
  python3 - "$stage/migration.log" <<'PY'
import re
import sys
text = open(sys.argv[1], encoding='utf-8', errors='replace').read()
for name in dict.fromkeys(re.findall(r'(?m)^([A-Za-z_][A-Za-z0-9_.]*(?:Error|Exception|Validation)):', text)):
    print('异常类型:', name, file=sys.stderr)
for name in dict.fromkeys(re.findall(r"No module named ['\"]([A-Za-z0-9_.]+)['\"]", text)):
    print('缺少模块:', name, file=sys.stderr)
for location in re.findall(r'File "(/candidate/[^\"]+)", line ([0-9]+)', text):
    print('代码位置:', *location, file=sys.stderr)
PY
  exit 1
fi

after_rows="$(query_database "$rows_sql")"
after_labels="$(query_database "$labels_sql")"
[[ "$before_rows" == "$after_rows" ]] || { echo '迁移前后主要记录数量不同' >&2; exit 1; }
if [[ "$before_labels" != "$after_labels" ]]; then
  # 摘要不一致时允许唯一豁免：0005 迁移有意新增押金部分损失状态。
  # 必须满足：无任何配置被删除/改名，且新增项精确匹配 DEPOSIT_STATUS 的「部分损失」。
  query_database "$labels_detail_sql" | LC_ALL=C sort >"$stage/labels-after"
  comm -23 "$stage/labels-before" "$stage/labels-after" >"$stage/labels-removed"
  comm -13 "$stage/labels-before" "$stage/labels-after" >"$stage/labels-added"
  if [[ -s "$stage/labels-removed" ]]; then
    echo '迁移删除或改写了配置名称，禁止发布：' >&2
    cat "$stage/labels-removed" >&2
    exit 1
  fi
  unexpected="$(grep -vE '^option:DEPOSIT_STATUS:[0-9]+:部分损失$' "$stage/labels-added" || true)"
  if [[ -n "$unexpected" ]]; then
    echo '迁移出现白名单之外的配置名称变更，禁止发布：' >&2
    printf '%s\n' "$unexpected" >&2
    exit 1
  fi
  echo "配置名称摘要变化已核验：仅新增押金部分损失状态（$(wc -l < "$stage/labels-added") 项），属 0005 迁移预期"
fi
sed -n '/ORM 表数/p' "$stage/migration.log"
echo '迁移版本、主要记录数和配置名称摘要核验通过'

echo '==> 售出表单配置已由版本迁移检查'
query_database "SELECT order_type_code,count(*) FROM order_form_fields WHERE order_type_code IN ('SALEREC','SALETH','SALEDG') GROUP BY order_type_code ORDER BY order_type_code"
