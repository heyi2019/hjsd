-- 限隔离副本执行。仅返回结构和配置编码，不读取业务行、审计明细或选项内容。
BEGIN READ ONLY;
SELECT json_build_object(
    'format', 1,
    'revision', (SELECT version_num FROM public.alembic_version),
    'tables', ARRAY(SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1),
    'columns', ARRAY(SELECT table_name || '.' || column_name FROM information_schema.columns
                     WHERE table_schema='public' ORDER BY 1),
    'options', ARRAY(SELECT DISTINCT code FROM public.option_sets ORDER BY 1),
    'sequences', ARRAY(SELECT DISTINCT sequence_key FROM public.document_sequences ORDER BY 1),
    'scopes', ARRAY(SELECT DISTINCT order_type_code FROM public.order_form_fields WHERE NOT is_custom ORDER BY 1)
);
ROLLBACK;
