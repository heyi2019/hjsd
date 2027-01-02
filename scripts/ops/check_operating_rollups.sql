-- 0025 经营汇总。隔离副本用 psql -X -v ON_ERROR_STOP=1 执行，仅输出计数。
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '120s';
DO $audit$
DECLARE
    order_errors bigint;
    studio_errors bigint;
    enabled integer;
BEGIN
    SELECT count(*) INTO enabled FROM pg_trigger
    WHERE tgrelid = 'cashflow'::regclass AND tgenabled IN ('O','A')
      AND tgname ~ '^(order_cashflow_totals|studio_daily_totals)_(insert|update|delete|truncate)$';

    WITH raw AS (
        SELECT team_id, order_id,
               coalesce(sum(amount) FILTER (WHERE direction='IN'),0) AS income,
               coalesce(sum(amount) FILTER (WHERE direction='OUT'),0) AS expense,
               coalesce(sum(amount) FILTER (WHERE direction='OUT' AND category='BUY'),0) AS cost,
               count(*) AS entries
        FROM cashflow WHERE order_id IS NOT NULL AND deleted_at IS NULL
          AND (accounting_attribute IS DISTINCT FROM 'DEPOSIT' OR direction='IN' OR category='DEPOSIT_HOLD')
        GROUP BY team_id, order_id
    ), stored AS (
        SELECT team_id, order_id, income, expense, cost, entries FROM order_cashflow_totals
        WHERE entries<>0 OR income<>0 OR expense<>0 OR cost<>0
    )
    SELECT count(*) INTO order_errors FROM (
        (TABLE raw EXCEPT ALL TABLE stored) UNION ALL (TABLE stored EXCEPT ALL TABLE raw)
    ) AS delta;

    WITH raw AS (
        SELECT team_id, pool_id, occurred_on, direction, category, sum(amount), count(*)
        FROM cashflow WHERE order_id IS NULL AND ledger_type='STUDIO' AND deleted_at IS NULL
          AND source_type='MANUAL' AND entry_source IS DISTINCT FROM 'PAYROLL'
          AND category NOT IN ('DEPOSIT_HOLD','DEPOSIT_RELEASE','DEPOSIT_LOSS','TRANSFER','REBATE')
          AND (direction,accounting_attribute) IN (('IN','SELF_REVENUE'),('OUT','OPERATING_EXPENSE'))
          AND (direction,category) NOT IN (('IN','投资款'),('OUT','利润提取'))
        GROUP BY team_id, pool_id, occurred_on, direction, category
    ), stored AS (
        SELECT team_id, pool_id, day, direction, category, amount, entries FROM studio_daily_totals
        WHERE entries<>0 OR amount<>0
    )
    SELECT count(*) INTO studio_errors FROM (
        (TABLE raw EXCEPT ALL TABLE stored) UNION ALL (TABLE stored EXCEPT ALL TABLE raw)
    ) AS delta;
    RAISE NOTICE '经营触发器 %，订单差异 %，工作室差异 %', enabled, order_errors, studio_errors;
    IF enabled<>8 OR order_errors<>0 OR studio_errors<>0 THEN
        RAISE EXCEPTION '经营汇总与流水不符，停止启用';
    END IF;
END $audit$;
ROLLBACK;
