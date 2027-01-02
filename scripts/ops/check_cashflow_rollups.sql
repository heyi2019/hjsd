-- 0025 起，在隔离副本用 psql -X -v ON_ERROR_STOP=1 -f 执行。仅输出计数。
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '120s';
DO $audit$
DECLARE
    daily_errors bigint;
    check_errors bigint;
    dirty_days bigint;
    pending_parts bigint;
    enabled_triggers integer;
    invalid_pairs bigint;
BEGIN
    SELECT count(*) INTO enabled_triggers FROM pg_trigger
    WHERE tgrelid = 'cashflow'::regclass AND tgenabled IN ('O','A')
      AND tgname IN ('daily_insert','daily_delete','daily_update','daily_truncate',
                     'check_insert','check_delete','check_update','check_truncate');

    WITH raw AS MATERIALIZED (
        SELECT team_id, pool_id, occurred_on AS day, direction,
               source_type = 'TRANSFER' AS is_transfer, count(*) AS n, sum(amount) AS total
        FROM cashflow
        WHERE deleted_at IS NULL AND (accounting_attribute IS DISTINCT FROM 'DEPOSIT'
              OR direction = 'IN' OR category = 'DEPOSIT_HOLD')
        GROUP BY 1,2,3,4,5
    ), parts AS (
        SELECT * FROM raw
        UNION ALL
        SELECT team_id, pool_id, day, direction, is_transfer, -entries, -amount
        FROM account_daily_parts
    ), mismatched AS (
        SELECT 1 FROM parts GROUP BY team_id, pool_id, day, direction, is_transfer
        HAVING sum(n) <> 0 OR sum(total) <> 0
    ), days AS (
        SELECT team_id, pool_id, day, n,
               CASE WHEN direction='IN' AND NOT is_transfer THEN total END AS inflow,
               CASE WHEN direction='OUT' AND NOT is_transfer THEN total END AS outflow,
               CASE WHEN direction='IN' AND is_transfer THEN total END AS received,
               CASE WHEN direction='OUT' AND is_transfer THEN total END AS sent,
               false AS dirty
        FROM raw
        UNION ALL
        SELECT team_id, pool_id, day, -entries, -inflow, -outflow, -received, -sent, entries IS NULL
        FROM cashflow_check_days
    ), compared AS (
        SELECT bool_or(dirty) AS dirty,
               sum(n) <> 0 OR coalesce(sum(inflow),0) <> 0 OR coalesce(sum(outflow),0) <> 0
               OR coalesce(sum(received),0) <> 0 OR coalesce(sum(sent),0) <> 0 AS differs
        FROM days GROUP BY team_id, pool_id, day
    )
    SELECT (SELECT count(*) FROM mismatched),
           count(*) FILTER (WHERE NOT dirty AND differs), count(*) FILTER (WHERE dirty),
           (SELECT count(*) FROM account_daily_parts WHERE pending)
    INTO daily_errors, check_errors, dirty_days, pending_parts FROM compared;

    RAISE NOTICE 'daily_errors=% check_errors=% dirty_days=% pending_parts=% enabled_triggers=%',
        daily_errors, check_errors, dirty_days, pending_parts, enabled_triggers;
    IF daily_errors <> 0 OR check_errors <> 0 OR enabled_triggers <> 8 THEN
        RAISE EXCEPTION '流水汇总不一致或触发器缺失，请核查原流水和安装状态';
    END IF;
    -- 汇总和原始流水可能同时缺一侧。按工作室和原编号独立核对，不输出单号或金额。
    SELECT count(*) INTO invalid_pairs FROM (
        SELECT team_id, source_id
        FROM cashflow
        WHERE source_type = 'TRANSFER'
        GROUP BY team_id, source_id
        HAVING bool_or(deleted_at IS NULL) AND (
            source_id IS NULL OR source_id ~ '^$|^[[:space:]]|[[:space:]]$'
            OR count(*) <> 2 OR count(deleted_at) <> 0
            OR count(DISTINCT pool_id) <> 2
            OR count(*) FILTER (WHERE direction = 'IN') <> 1
            OR count(*) FILTER (WHERE direction = 'OUT') <> 1
            OR min(amount) <> max(amount) OR min(occurred_on) <> max(occurred_on)
        )
    ) AS violations;
    RAISE NOTICE 'invalid_transfer_groups=%', invalid_pairs;
    IF invalid_pairs <> 0 THEN
        RAISE EXCEPTION '划转配对异常，请通过内部对账核查原始流水';
    END IF;
    IF dirty_days > 0 THEN
        RAISE WARNING '失效日期由业务查询直接回查流水，待后台刷新后须再次核验';
    END IF;
END
$audit$;
ROLLBACK;
