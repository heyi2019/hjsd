"""仅为已升级的本机开发库补建微信同步任务表。"""
import argparse
import os
from pathlib import Path

from sqlalchemy import create_engine, inspect, text

from app.domain.wechat import WechatSyncTask, WechatSyncTaskItem
from scripts.maintenance.ensure_wechat_followups import validate_local_dev_url

_TABLES = (WechatSyncTask.__table__, WechatSyncTaskItem.__table__)


def _validate_table(inspector, table, dialect):
    actual = {column['name']: column for column in inspector.get_columns(table.name)}
    if set(actual) != set(table.columns.keys()):
        raise ValueError(f'{table.name} 字段不一致')
    for expected in table.columns:
        column = actual[expected.name]
        if column['type'].compile(dialect=dialect) != expected.type.compile(dialect=dialect) or column['nullable'] != expected.nullable:
            raise ValueError(f'{table.name} 字段定义不一致：{expected.name}')
        default = str(column.get('default') or '').strip().lower()
        if expected.name == 'id':
            if not default.startswith('nextval(') or f'{table.name}_id_seq' not in default:
                raise ValueError(f'{table.name} 主键默认值不一致')
        elif expected.name in ('created_at', 'updated_at'):
            if default not in ('now()', 'current_timestamp'):
                raise ValueError(f'{table.name} 时间默认值不一致')
        elif default:
            raise ValueError(f'{table.name} 字段默认值不一致：{expected.name}')
    if inspector.get_pk_constraint(table.name).get('constrained_columns') != ['id']:
        raise ValueError(f'{table.name} 主键不一致')
    expected_unique = {tuple(column.name for column in constraint.columns) for constraint in table.constraints if constraint.__class__.__name__ == 'UniqueConstraint'}
    actual_unique = {tuple(item['column_names']) for item in inspector.get_unique_constraints(table.name)}
    if actual_unique != expected_unique or inspector.get_check_constraints(table.name):
        raise ValueError(f'{table.name} 约束不一致')
    expected_fks = {(tuple(element.parent.name for element in constraint.elements),
                     constraint.referred_table.name, tuple(element.column.name for element in constraint.elements),
                     (constraint.ondelete or '').upper()) for constraint in table.foreign_key_constraints}
    actual_fks = {(tuple(item['constrained_columns']), item['referred_table'], tuple(item['referred_columns']),
                   (item.get('options') or {}).get('ondelete', '').upper()) for item in inspector.get_foreign_keys(table.name)}
    if actual_fks != expected_fks:
        raise ValueError(f'{table.name} 外键不一致')
    actual_indexes = {(item['name'], tuple(item['column_names'])) for item in inspector.get_indexes(table.name) if not item.get('duplicates_constraint')}
    expected_indexes = {(item.name, tuple(column.name for column in item.columns)) for item in table.indexes}
    if actual_indexes != expected_indexes:
        raise ValueError(f'{table.name} 索引不一致')


def _inspect_state(connection):
    inspector = inspect(connection)
    if not inspector.has_table('alembic_version') or connection.execute(text('SELECT version_num FROM alembic_version')).scalars().all() != ['0014']:
        raise ValueError('数据库版本不是 0014，请先核对迁移')
    if not inspector.has_table('wechat_conversations'):
        raise ValueError('微信基础表缺失，请先核对迁移')
    present = {table.name: inspector.has_table(table.name) for table in _TABLES}
    if present['wechat_sync_task_items'] and not present['wechat_sync_tasks']:
        raise ValueError('同步任务分项缺少主表，请先核对')
    for table in _TABLES:
        if present[table.name]:
            _validate_table(inspector, table, connection.dialect)
    return {'missing': [table.name for table in _TABLES if not present[table.name]]}


def ensure_schema(engine, *, apply=False, backup=None):
    validate_local_dev_url(engine.url)
    if not apply:
        with engine.connect() as connection:
            return _inspect_state(connection)
    if backup is None or not Path(backup).is_file():
        raise ValueError('执行补建前须提供已验证可恢复的数据库备份')
    with Path(backup).open('rb') as archive:
        if archive.read(5) != b'PGDMP':
            raise ValueError('数据库备份格式无效')
    with engine.begin() as connection:
        connection.execute(text("SELECT pg_advisory_xact_lock(hashtext('heijin:wechat_sync_tasks_local_repair'))"))
        state = _inspect_state(connection)
        for table in _TABLES:
            if table.name in state['missing']:
                table.create(connection, checkfirst=True)
        return _inspect_state(connection)


def main():
    parser = argparse.ArgumentParser(description='检查或补建本机开发库微信同步任务表')
    parser.add_argument('--apply', action='store_true', help='显式补建缺失的表')
    parser.add_argument('--backup', type=Path, help='执行前已验证可恢复的 PostgreSQL 备份')
    args = parser.parse_args()
    value = os.environ.get('WECHAT_FOLLOWUP_DEV_DATABASE_URL')
    if not value:
        parser.error('须显式设置 WECHAT_FOLLOWUP_DEV_DATABASE_URL')
    engine = create_engine(validate_local_dev_url(value))
    try:
        print(ensure_schema(engine, apply=args.apply, backup=args.backup))
    finally:
        engine.dispose()


if __name__ == '__main__':
    main()
