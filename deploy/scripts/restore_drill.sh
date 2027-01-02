#!/usr/bin/env bash
# restore_drill.sh —— 恢复演练：把备份/上线包恢复到临时库，跑不变量断言，验完即删。
#
# 用法：
#   bash deploy/scripts/restore_drill.sh                      # 默认演练上线包（release_latest.sha256 指向的那个）
#   bash deploy/scripts/restore_drill.sh backups/xxx.dump     # 演练指定包
#   bash deploy/scripts/restore_drill.sh <dump> "orders=119,stocks=90,users=6"   # 追加精确期望值
#
# 设计要点：
# 1) 只读演练——临时库用完必删（trap 兜底），不碰 dev/test/release 任何一库。
# 2) 不变量恒定校验（迁移版本/业务关联/编号唯一性/术语/结构对代码），与数据量无关，任何包都该过。
#    其中「结构对代码」走 deploy/scripts/schema_diff.py 做列级比对——只数表个数查不出
#    「表齐但少一列」，而那正是老包配新代码上线后的典型 500 来源。
# 3) 精确值用参数传，不写死在脚本里——包内容会变，脚本不该跟着改。
# 4) 退出码：0 全过（或未发布无包可演练的 SKIP）/ 1 有不变量失败 / 2 环境或前置错误。
# 5) cron 无人盯日志：SKIP/失败一律发 macOS 通知，成功不发。

set -euo pipefail
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin

cd "$(dirname "$0")/../.."
REPO_ROOT="$(pwd)"
CONTAINER="${ERP_PG_CONTAINER:-heijin-db-1}"
PGUSER="${ERP_PG_USER:-erp_app}"
DUMP="${1:-}"
EXPECT="${2:-}"
SHA_FILE=""

# 失败/跳过时推 macOS 通知（cron 无终端，日志没人看；通知是唯一触达路径）。
notify() { # $1=标题 $2=正文
  command -v osascript >/dev/null 2>&1 || return 0
  osascript -e "display notification \"$2\" with title \"ERP恢复演练\" subtitle \"$1\"" >/dev/null 2>&1 || true
}

die() { echo "✗ $*" >&2; notify "环境错误" "$*"; exit 2; }
command -v docker >/dev/null 2>&1 || die "找不到 docker（cron 下需先设 PATH）"
docker ps --format '{{.Names}}' | grep -qx "${CONTAINER}" || die "容器 ${CONTAINER} 未运行"

if [ -z "${DUMP}" ]; then
  SHA_FILE="${REPO_ROOT}/backups/release_latest.sha256"
  # 未发布属正常状态（非失败）：日志留痕 SKIP，不告警，等 deploy.sh 首次发布后自动转为真实演练。
  if [ ! -f "${SHA_FILE}" ]; then
    echo "=== 恢复演练 SKIP $(date '+%F %T')：无上线包（${SHA_FILE} 不存在，尚未发布过）==="
    exit 0
  fi
  DUMP="${REPO_ROOT}/$(awk '{print $2}' "${SHA_FILE}")"
fi
[ -f "${DUMP}" ] || die "包不存在：${DUMP}"

TS="$(date +%Y%m%d_%H%M%S)"
DB="heijin_erp_drill_${TS}_$$"
DB_CREATED=0
RESTORE_ERR=$(mktemp "${TMPDIR:-/tmp}/restore-drill.XXXXXXXX") || die "无法创建恢复日志"

cleanup() {
  rm -f "$RESTORE_ERR"
  if [ "$DB_CREATED" = 1 ]; then
    docker exec "${CONTAINER}" psql -v ON_ERROR_STOP=1 -U "${PGUSER}" -d postgres \
      -c "DROP DATABASE IF EXISTS ${DB} WITH (FORCE);" >/dev/null 2>&1 || die "临时库清理失败：${DB}"
  fi
}
trap cleanup EXIT

echo "=== 恢复演练 $(date '+%F %T') ==="
echo "包   : $(basename "${DUMP}")（$(wc -c < "${DUMP}" | tr -d ' ') B）"

# 有 sidecar 就校验哈希，没有则跳过（不阻断演练）
SIDECAR="${SHA_FILE:-${DUMP}.sha256}"
if [ -f "${SIDECAR}" ]; then
  # 每日备份记录文件名，上线包可能记录相对路径。始终计算本次恢复文件的摘要。
  expected_sha=$(awk '{print $1}' "$SIDECAR")
  actual_sha=$(shasum -a 256 < "$DUMP" | awk '{print $1}') || die "备份摘要计算失败"
  if [ "$actual_sha" = "$expected_sha" ]; then
    echo "哈希 : ✅ 与 sidecar 一致"
  else
    echo "哈希 : ❌ 与 sidecar 不一致，已中止" >&2
    notify "哈希不一致" "$(basename "${DUMP}") 与 sidecar 校验不符，已中止"
    exit 2
  fi
fi

TOC_ALL=$(docker exec -i "${CONTAINER}" pg_restore -l < "${DUMP}" | grep -cE '^[0-9]+;' || true)
TOC_DATA=$(docker exec -i "${CONTAINER}" pg_restore -l < "${DUMP}" | grep -c 'TABLE DATA' || true)
echo "TOC  : 对象 ${TOC_ALL} 条 / TABLE DATA ${TOC_DATA} 条"

docker exec "${CONTAINER}" psql -v ON_ERROR_STOP=1 -U "${PGUSER}" -d postgres \
  -c "CREATE DATABASE ${DB} OWNER ${PGUSER};" >/dev/null 2>&1 || die "建临时库失败"
DB_CREATED=1

echo "恢复 : --no-owner --single-transaction → ${DB}"
if ! docker exec -i "${CONTAINER}" pg_restore -U "${PGUSER}" -d "${DB}" \
      --no-owner --single-transaction < "${DUMP}" 2>"$RESTORE_ERR"; then
  echo "✗ 恢复失败，pg_restore 输出：" >&2
  tail -5 "$RESTORE_ERR" >&2
  notify "恢复失败" "$(basename "${DUMP}") 未能恢复，详见 /tmp/heijin_restore_drill.log"
  exit 2
fi
echo "恢复 : ✅ 无错误"

REPORT=$(docker exec "${CONTAINER}" psql -U "${PGUSER}" -d "${DB}" -tAc "
select 'tables='||(select count(*) from information_schema.tables where table_schema='public')
  ||' version='||coalesce((select version_num from alembic_version),'NONE')
  ||' orders='||(select count(*) from orders)
  ||' stocks='||(select count(*) from stocks)
  ||' cashflow='||(select count(*) from cashflow)
  ||' events='||(select count(*) from order_events)
  ||' users='||(select count(*) from users)
  ||' customers='||(select count(*) from customers)
  ||' fields='||(select count(*) from order_form_fields)
  ||' optionsets='||(select count(*) from option_sets)
  ||' pools='||(select count(*) from pools)
  ||' sequences='||(select count(*) from document_sequences)
  ||' orphan_stocks='||(select count(*) from orders o where o.account_id is not null
      and not exists (select from stocks s where s.id=o.account_id))
  ||' orphan_events='||(select count(*) from order_events e where not exists (select from orders o where o.id=e.order_id))
  ||' orphan_flows='||(select count(*) from cashflow c where c.order_id is not null
      and not exists (select from orders o where o.id=c.order_id))
  ||' orphan_contracts='||(select count(*) from installments i where not exists (select from orders o where o.id=i.order_id))
  ||' orphan_periods='||(select count(*) from installment_schedules s where not exists
      (select from installments i where i.id=s.installment_id))
  ||' negative_flows='||(select count(*) from cashflow where amount<0)
  ||' duplicate_stocks='||(select count(*) from (select team_id,stock_no from stocks group by 1,2 having count(*)>1) d)
  ||' duplicate_events='||(select count(*) from (select team_id,event_no from order_events group by 1,2 having count(*)>1) d)
  ||' duplicate_orders='||(select count(*) from (select team_id,order_no from orders group by 1,2 having count(*)>1) d)
  ||' duplicate_flows='||(select count(*) from (select team_id,flow_no from cashflow group by 1,2 having count(*)>1) d)
  ||' 作废残留='||(select count(*) from option_sets where options::text like '%作废%')
  ||' cancel标签='||coalesce((select string_agg(distinct o->>'label','/')
                              from option_sets s, json_array_elements(s.options) o
                              where s.code='ORDER_EVENT_TYPE' and (o->>'value')='CANCEL'),'无');") \
  || die "统计查询失败（表结构可能与脚本假设不符）"

FAIL=0
echo "--- 不变量（任何包都该过）---"
check_eq() { # $1=键 $2=期望
  local got
  got=$(echo "${REPORT}" | tr ' ' '\n' | awk -F= -v k="$1" '$1==k{print $2}')
  if [ "${got}" = "$2" ]; then
    printf '  ✅ %-11s %s\n' "$1" "${got}"
  else
    printf '  ❌ %-11s 期望 %s，实际 %s\n' "$1" "$2" "${got:-空}"
    FAIL=1
  fi
}
# 业务配置数量因工作室而异，精确数量由演练方按包传入。
PY="${ERP_DRILL_PYTHON:-/Users/aries/Applications/Python_3.13/bin/python3}"
export PYTHONPATH="$REPO_ROOT/dependencies/python313-runtime:$REPO_ROOT/backend${PYTHONPATH:+:$PYTHONPATH}"
HEAD_REV=$("$PY" -c 'from alembic.config import Config
from alembic.script import ScriptDirectory
print(ScriptDirectory.from_config(Config("backend/alembic.ini")).get_current_head() or "")') || die "读取迁移版本失败"
[ -n "$HEAD_REV" ] || die "未找到迁移版本"
check_eq version "$HEAD_REV"
for key in orphan_stocks orphan_events orphan_flows orphan_contracts orphan_periods negative_flows \
           duplicate_stocks duplicate_events duplicate_orders duplicate_flows; do
  check_eq "$key" 0
done
check_eq 作废残留 0
check_eq cancel标签 取消

# 结构必须与当前代码的 ORM 一致。表数对得上不等于列对得上，
# 老包配新代码上线后第一个读该列的请求就 500，而恢复演练原本看不见这一层。
echo "--- 结构对代码（列级）---"
if "${PY}" "${REPO_ROOT}/deploy/scripts/schema_diff.py" "${DB}"; then
  printf '  ✅ %-11s 与当前 ORM 无差异\n' schema
else
  rc=$?
  if [ "${rc}" -eq 2 ]; then
    printf '  ❌ %-11s 比对无法运行（环境问题，非结构差异，见上）\n' schema
  else
    printf '  ❌ %-11s 与当前 ORM 有差异（缺列/多列/类型不符）\n' schema
  fi
  FAIL=1
fi

echo "--- 内容量 ---"
echo "${REPORT}" | tr ' ' '\n' | grep -E '^(orders|stocks|cashflow|events|users|customers|fields|optionsets|pools|sequences|tables)=' | sed 's/^/  /'

if [ -n "${EXPECT}" ]; then
  echo "--- 精确期望 ---"
  IFS=',' read -ra PAIRS <<< "${EXPECT}"
  for pair in "${PAIRS[@]}"; do
    check_eq "${pair%%=*}" "${pair##*=}"
  done
fi

if [ "${FAIL}" -ne 0 ]; then
  echo "=== 结论：❌ 有不变量或期望值不符 ==="
  notify "演练失败" "不变量或期望值不符，详见 /tmp/heijin_restore_drill.log"
  exit 1
fi
trap - EXIT
cleanup
echo "=== 结论：✅ 全部通过（临时库 ${DB} 已删除）==="
