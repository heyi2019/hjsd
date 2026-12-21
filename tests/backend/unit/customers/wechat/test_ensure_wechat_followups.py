"""WECHAT-01 本机微信跟进补丁的纯单元测试，不连接数据库。"""
import unittest
from unittest.mock import MagicMock, patch

from sqlalchemy import DateTime, Integer, String, Text

from scripts.maintenance import ensure_wechat_followups as repair
from scripts.maintenance import ensure_wechat_sync_tasks as sync_repair


class LocalTargetTests(unittest.TestCase):
    def test_only_exact_local_dev_url_is_accepted(self):
        for host in ('127.0.0.1', 'localhost', '[::1]'):
            try:
                parsed = repair.validate_local_dev_url(f'postgresql+psycopg://u:p@{host}:5433/heijin_erp_dev')
            except ValueError:
                self.fail('本机开发库不应被拒绝')
            self.assertEqual(parsed.database, 'heijin_erp_dev')
        self.assertEqual(repair.validate_local_dev_url('postgresql+psycopg://user:pass@127.0.0.1:5433/heijin_erp_dev').database, 'heijin_erp_dev')
        for url in ('postgresql+psycopg://u:p@remote.example/heijin_erp_dev',
                    'postgresql+psycopg://u:p@127.0.0.1/heijin_erp',
                    'postgresql+psycopg://u:p@127.0.0.1/heijin_erp_dev?host=remote.example',
                    'postgresql+psycopg://u:p@/heijin_erp_dev', 'sqlite:///heijin_erp_dev',
                    'postgresql+psycopg://user:pass@remote.example:5432/heijin_erp_dev',
                    'postgresql+psycopg://user:pass@127.0.0.1:5432/heijin_erp',
                    'postgresql+psycopg://user:pass@127.0.0.1:5432/heijin_erp_dev?host=remote.example',
                    'postgresql+psycopg://user:pass@/heijin_erp_dev',
                    # Each rejection must also be exercised with all other fields valid.
                    'postgresql+psycopg://u:p@remote.example:5433/heijin_erp_dev',
                    'postgresql+psycopg://u:p@127.0.0.1:5432/heijin_erp_dev',
                    'postgresql+psycopg://u:p@127.0.0.1:5433/heijin_erp',
                    'postgresql+psycopg://u:p@127.0.0.1:5433/heijin_erp_dev?host=remote.example',
                    'mysql://u:p@127.0.0.1:5433/heijin_erp_dev'):
            with self.subTest(url=url), self.assertRaises(ValueError):
                repair.validate_local_dev_url(url)

    def test_status_configuration_must_not_be_overwritten_or_use_reserved_values(self):
        repair.validate_status_options([{'value':'custom_01', 'label':'待联系', 'disabled':True}])
        for options in ([{'value':'__KEEP__','label':'保留'}], [{'value':'__CLEAR__','label':'清空'}],
                        [{'value':'x','label':'甲'}, {'value':'x','label':'乙'}],
                        [{'value':'x','label':'甲','extra':'不支持'}], {'value':'wrong'}):
            with self.subTest(options=options), self.assertRaises(ValueError):
                repair.validate_status_options(options)


def valid_inspector():
    inspector = MagicMock()
    inspector.get_columns.return_value = [
        {'name':'id','type':Integer(),'nullable':False,'default':"nextval('wechat_followups_id_seq'::regclass)"},
        {'name':'conversation_id','type':Integer(),'nullable':False,'default':None},
        {'name':'customer_id','type':Integer(),'nullable':True,'default':None},
        {'name':'status_code','type':String(64),'nullable':True,'default':None},
        {'name':'status_label_snapshot','type':String(128),'nullable':True,'default':None},
        {'name':'note','type':Text(),'nullable':True,'default':None},
        {'name':'actor_user_id','type':Integer(),'nullable':False,'default':None},
        {'name':'created_by','type':String(64),'nullable':False,'default':None},
        {'name':'created_at','type':DateTime(),'nullable':False,'default':'now()'},
    ]
    inspector.get_pk_constraint.return_value = {'constrained_columns':['id']}
    inspector.get_foreign_keys.return_value = [
        {'constrained_columns':['conversation_id'], 'referred_table':'wechat_conversations', 'referred_columns':['id'], 'options':{'ondelete':'RESTRICT'}},
        {'constrained_columns':['customer_id'], 'referred_table':'customers', 'referred_columns':['id'], 'options':{'ondelete':'RESTRICT'}},
    ]
    inspector.get_indexes.return_value = [{'name':'ix_wechat_followups_scope_latest','column_names':['conversation_id','customer_id','id'],'unique':False}]
    inspector.get_unique_constraints.return_value = []
    inspector.get_check_constraints.return_value = []
    return inspector


class ExistingSchemaTests(unittest.TestCase):
    def test_complete_expected_schema_is_accepted(self):
        """微信跟进表结构完整时允许继续，避免补建检查无条件拒绝已有表。"""
        repair.validate_existing_table(valid_inspector())

    def test_missing_column_wrong_type_constraint_and_missing_index_are_rejected(self):
        for defect in ('column','type','nullable','primary','foreign_key','index','check','unique','default','wrong_default'):
            inspector = valid_inspector()
            if defect == 'column': inspector.get_columns.return_value.pop()
            elif defect == 'type': inspector.get_columns.return_value[3]['type'] = String(32)
            elif defect == 'nullable': inspector.get_columns.return_value[1]['nullable'] = True
            elif defect == 'primary': inspector.get_pk_constraint.return_value = {'constrained_columns':[]}
            elif defect == 'foreign_key': inspector.get_foreign_keys.return_value.pop()
            elif defect == 'index': inspector.get_indexes.return_value = []
            elif defect == 'check': inspector.get_check_constraints.return_value = [{'name':'unexpected'}]
            elif defect == 'unique': inspector.get_unique_constraints.return_value = [{'name':'unexpected'}]
            elif defect == 'default': inspector.get_columns.return_value[-1]['default'] = None
            else: inspector.get_columns.return_value[-1]['default'] = "'2000-01-01'::timestamp"
            with self.subTest(defect=defect), self.assertRaises(ValueError):
                repair.validate_existing_table(inspector)


class ReadOnlyTests(unittest.TestCase):
    def test_sync_task_repair_rejects_remote_and_requires_backup(self):
        engine = MagicMock()
        engine.url = 'postgresql+psycopg://u:p@remote/heijin_erp_dev'
        with self.assertRaises(ValueError): sync_repair.ensure_schema(engine, apply=True)
        engine.connect.assert_not_called()
        engine.begin.assert_not_called()
        engine.url = repair.validate_local_dev_url('postgresql+psycopg://u:p@127.0.0.1:5433/heijin_erp_dev')
        with self.assertRaises(ValueError): sync_repair.ensure_schema(engine, apply=True)
        engine.begin.assert_not_called()

    def test_multiple_alembic_heads_are_rejected_before_schema_changes(self):
        connection = MagicMock()
        connection.scalar.return_value = '0014'
        connection.execute.return_value.scalars.return_value.all.return_value = ['0014', '0013']
        connection.execute.return_value.first.return_value = None
        inspector = MagicMock()
        inspector.has_table.side_effect = lambda name: name != 'wechat_followups'
        with patch.object(repair, 'inspect', return_value=inspector), self.assertRaises(ValueError):
            repair._inspect_state(connection)

    def test_default_check_does_not_execute_changes(self):
        engine = MagicMock()
        engine.url = repair.validate_local_dev_url('postgresql+psycopg://u:p@127.0.0.1:5433/heijin_erp_dev')
        connection = engine.connect.return_value.__enter__.return_value
        connection.execution_options.return_value = connection
        with patch.object(repair, '_inspect_state', return_value={'table':'missing','options':'missing'}), \
             patch.object(repair.WechatFollowup.__table__, 'create') as create:
            result = repair.ensure_schema(engine)
        self.assertEqual(result, {'table':'missing','options':'missing'})
        create.assert_not_called()
        connection.execute.assert_not_called()
        engine.begin.assert_not_called()

    def test_invalid_url_is_rejected_before_connect(self):
        engine = MagicMock()
        engine.url = 'postgresql+psycopg://u:p@remote/heijin_erp_dev'
        with self.assertRaises(ValueError): repair.ensure_schema(engine, apply=True)
        engine.connect.assert_not_called()
        engine.begin.assert_not_called()

    def test_apply_requires_an_explicit_backup_before_connecting(self):
        engine = MagicMock()
        engine.url = repair.validate_local_dev_url('postgresql+psycopg://u:p@127.0.0.1:5433/heijin_erp_dev')
        with self.assertRaises(ValueError): repair.ensure_schema(engine, apply=True)
        engine.connect.assert_not_called()
        engine.begin.assert_not_called()


if __name__ == '__main__':
    unittest.main()
