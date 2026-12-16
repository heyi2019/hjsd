"""检查或补齐本机已升级开发库的微信批量分析字段。"""
import argparse
import os
from pathlib import Path

from sqlalchemy import Integer, JSON, Text, create_engine, inspect, text

from scripts.maintenance.ensure_wechat_followups import validate_local_dev_url

_COLUMNS = {
    'input_snapshot': (JSON, 'ALTER TABLE wechat_batch_analysis_items ADD COLUMN input_snapshot JSON'),
    'summary_analysis_id': (Integer, 'ALTER TABLE wechat_batch_analysis_items ADD COLUMN summary_analysis_id INTEGER REFERENCES wechat_analyses(id) ON DELETE SET NULL'),
    'analysis_model': (Text, 'ALTER TABLE wechat_batch_analysis_items ADD COLUMN analysis_model TEXT'),
}


def _inspect_state(connection):
    inspector = inspect(connection)
    if not inspector.has_table('alembic_version') or connection.execute(text('SELECT version_num FROM alembic_version')).scalars().all() != ['0014']:
        raise ValueError('数据库版本不是 0014，请先核对迁移')
    if not all(inspector.has_table(name) for name in ('wechat_batch_analysis_items', 'wechat_analyses')):
        raise ValueError('微信分析基础表缺失，请先核对迁移')
    existing = {column['name']: column for column in inspector.get_columns('wechat_batch_analysis_items')}
    for name, (kind, _) in _COLUMNS.items():
        if name in existing and (not isinstance(existing[name]['type'], kind) or not existing[name]['nullable'] or existing[name].get('default') is not None):
            raise ValueError(f'微信分析字段定义不一致：{name}')
    if 'summary_analysis_id' in existing:
        fks = [fk for fk in inspector.get_foreign_keys('wechat_batch_analysis_items') if fk['constrained_columns'] == ['summary_analysis_id']]
        if len(fks) != 1 or fks[0]['referred_table'] != 'wechat_analyses' or fks[0]['referred_columns'] != ['id'] or (fks[0].get('options') or {}).get('ondelete', '').upper() != 'SET NULL':
            raise ValueError('微信分析摘要外键定义不一致')
    return {'missing': [name for name in _COLUMNS if name not in existing]}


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
        connection.execute(text("SELECT pg_advisory_xact_lock(hashtext('heijin:wechat_batch_snapshot_local_repair'))"))
        state = _inspect_state(connection)
        for name in state['missing']:
            connection.execute(text(_COLUMNS[name][1]))
        return _inspect_state(connection)


def main():
    parser = argparse.ArgumentParser(description='检查或补齐本机开发库的微信分析字段')
    parser.add_argument('--apply', action='store_true', help='显式补齐缺失字段')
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
