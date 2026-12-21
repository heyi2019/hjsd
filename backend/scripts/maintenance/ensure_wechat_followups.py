"""本机已升级开发库的微信跟进表检查和补建。"""
import argparse
import os
from pathlib import Path

from sqlalchemy import DateTime, Integer, String, Text, create_engine, inspect, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.engine import make_url
from pydantic import ValidationError
from app.domain import parties
from app.domain.options import OptionSet
from app.domain.wechat import WechatFollowup
from app.settings.options.schemas import OptionItem
from app.shared.options.fixed_option_codes import WECHAT_FOLLOWUP_RESERVED_CODES, WECHAT_FOLLOWUP_STATUS_CODE

_REGISTERED_MODELS = (parties,)  # 注册客户外键


def validate_local_dev_url(value):
    try:
        url = make_url(str(value))
    except Exception as exc:
        raise ValueError('数据库地址无效') from exc
    if (url.drivername not in ('postgresql', 'postgresql+psycopg')
            or url.host not in ('127.0.0.1', 'localhost', '::1')
            or url.port != 5433 or url.database != 'heijin_erp_dev' or url.query):
        raise ValueError('仅允许指定本机开发数据库')
    return url


def validate_status_options(options):
    if not isinstance(options, list):
        raise ValueError('跟进状态配置格式无效')
    seen = set()
    for raw in options:
        try:
            item = OptionItem.model_validate(raw)
        except (ValidationError, TypeError) as exc:
            raise ValueError('跟进状态配置格式无效') from exc
        if (not item.value.strip() or len(item.value) > 64 or not item.label.strip()
                or len(item.label) > 128 or item.value in seen or item.value in WECHAT_FOLLOWUP_RESERVED_CODES):
            raise ValueError('跟进状态编码或名称无效')
        seen.add(item.value)


def validate_existing_table(inspector):
    """拒绝结构不一致的旧表，避免对未知数据执行补建。"""
    expected = {
        'id': (Integer, None, False), 'conversation_id': (Integer, None, False),
        'customer_id': (Integer, None, True), 'status_code': (String, 64, True),
        'status_label_snapshot': (String, 128, True), 'note': (Text, None, True),
        'actor_user_id': (Integer, None, False), 'created_by': (String, 64, False),
        'created_at': (DateTime, None, False),
    }
    columns = {item['name']: item for item in inspector.get_columns('wechat_followups')}
    if 'team_id' in columns:
        expected['team_id'] = (Integer, None, True)
    if set(columns) != set(expected):
        raise ValueError('微信跟进表字段不一致')
    for name, (kind, length, nullable) in expected.items():
        column = columns[name]
        if (not isinstance(column['type'], kind) or column['nullable'] != nullable
                or (length is not None and getattr(column['type'], 'length', None) != length)):
            raise ValueError('微信跟进表字段定义不一致')
    id_default = str(columns['id'].get('default') or '')
    time_default = str(columns['created_at'].get('default') or '').strip().lower()
    if (not id_default.startswith('nextval(') or 'wechat_followups_id_seq' not in id_default
            or time_default not in ('now()', 'current_timestamp') or getattr(columns['created_at']['type'], 'timezone', False)):
        raise ValueError('微信跟进表默认值不一致')
    if inspector.get_pk_constraint('wechat_followups').get('constrained_columns') != ['id']:
        raise ValueError('微信跟进表主键不一致')
    actual_fks = {(tuple(fk['constrained_columns']), fk['referred_table'], tuple(fk['referred_columns']),
                   (fk.get('options') or {}).get('ondelete', '').upper())
                  for fk in inspector.get_foreign_keys('wechat_followups')}
    expected_fks = {(('conversation_id',), 'wechat_conversations', ('id',), 'RESTRICT'),
                    (('customer_id',), 'customers', ('id',), 'RESTRICT')}
    if 'team_id' in columns:
        expected_fks.add((('team_id',), 'teams', ('id',), 'RESTRICT'))
    if actual_fks != expected_fks:
        raise ValueError('微信跟进表外键不一致')
    indexes = inspector.get_indexes('wechat_followups')
    if not any(index.get('name') == 'ix_wechat_followups_scope_latest'
               and index.get('column_names') == ['conversation_id', 'customer_id', 'id']
               and not index.get('unique') for index in indexes):
        raise ValueError('微信跟进表索引不一致')
    if inspector.get_unique_constraints('wechat_followups') or inspector.get_check_constraints('wechat_followups'):
        raise ValueError('微信跟进表存在未预期约束')


def _inspect_state(connection):
    inspector = inspect(connection)
    if not inspector.has_table('alembic_version') or connection.execute(text('SELECT version_num FROM alembic_version')).scalars().all() != ['0014']:
        raise ValueError('数据库版本不是 0014，请先核对迁移')
    if not all(inspector.has_table(name) for name in ('wechat_conversations', 'customers', 'option_sets')):
        raise ValueError('基础表缺失，请先核对迁移')
    table_exists = inspector.has_table('wechat_followups')
    if table_exists:
        validate_existing_table(inspector)
    row = connection.execute(select(OptionSet.options).where(OptionSet.code == WECHAT_FOLLOWUP_STATUS_CODE)).first()
    if row is not None:
        validate_status_options(row[0])
    return {'table': 'present' if table_exists else 'missing', 'options': 'present' if row is not None else 'missing'}


def ensure_schema(engine, *, apply=False, backup=None):
    validate_local_dev_url(engine.url)
    if apply:
        if backup is None or not Path(backup).is_file():
            raise ValueError('执行补建前须提供已验证的数据库备份')
        with Path(backup).open('rb') as archive:
            if archive.read(5) != b'PGDMP':
                raise ValueError('数据库备份格式无效')
    if not apply:
        with engine.connect() as connection:
            return _inspect_state(connection.execution_options(isolation_level='READ COMMITTED'))
    with engine.begin() as connection:
        connection.execute(text("SELECT pg_advisory_xact_lock(hashtext('heijin:wechat_followups_local_repair'))"))
        state = _inspect_state(connection)
        if state['table'] == 'missing':
            WechatFollowup.__table__.create(connection, checkfirst=True)
            state['table'] = 'created'
        if state['options'] == 'missing':
            connection.execute(insert(OptionSet).values(code=WECHAT_FOLLOWUP_STATUS_CODE, label='微信跟进状态',
                group='CUSTOMER', editable=True, options=[], created_by='system', updated_by='system')
                .on_conflict_do_nothing())
            state['options'] = 'created'
        _inspect_state(connection)
        return state


def main():
    parser = argparse.ArgumentParser(description='检查或补建本机开发库微信跟进表')
    parser.add_argument('--apply', action='store_true', help='显式补建缺失的表及空状态字典')
    parser.add_argument('--backup', type=Path, help='执行前已验证可恢复的 PostgreSQL 备份')
    args = parser.parse_args()
    value = os.environ.get('WECHAT_FOLLOWUP_DEV_DATABASE_URL')
    if not value:
        parser.error('须显式设置 WECHAT_FOLLOWUP_DEV_DATABASE_URL')
    url = validate_local_dev_url(value)
    engine = create_engine(url)
    try:
        print(ensure_schema(engine, apply=args.apply, backup=args.backup))
    finally:
        engine.dispose()


if __name__ == '__main__':
    main()
