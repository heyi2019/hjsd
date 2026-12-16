"""WECHAT-01 模型输入只采用已完成的媒体识别结果。"""
import importlib
import unittest
from types import SimpleNamespace
from unittest.mock import patch


class AnalysisInputTests(unittest.TestCase):
    def test_model_context_distinguishes_employee_counterpart_and_unknown(self):
        from app.customers.wechat.analysis.analysis_input import annotate_senders
        conversation = SimpleNamespace(account='wxid_self123_abcd', source_id='wxid_peer456', kind='PRIVATE')
        rows = [{'sender': value, 'id': i, 'content': '内容', 'sent_at': 100 + i} for i, value in enumerate(('wxid_self123', 'wxid_peer456', 'wxid_other', 'SYSTEM'), 1)]
        annotated = annotate_senders(rows, conversation)
        self.assertEqual([row['sender_role'] for row in annotated], ['SELF', 'COUNTERPARTY', 'UNKNOWN', 'SYSTEM'])
        self.assertTrue(all(row['conversation_kind'] == 'PRIVATE' for row in annotated))
        self.assertNotIn('sender_role', rows[0])
        group = SimpleNamespace(account='wxid_self123_abcd', source_id='group@chatroom', kind='GROUP')
        self.assertEqual(annotate_senders(rows, group)[1]['sender_role'], 'GROUP_MEMBER')
        unknown = SimpleNamespace(account='not_a_proven_id', source_id='wxid_peer456', kind='PRIVATE')
        self.assertEqual(annotate_senders(rows, unknown)[0]['sender_role'], 'UNKNOWN')

    def test_automatic_batch_keeps_one_model_across_segments(self):
        from app.customers.wechat.batch.batch_router import _accept_batch_model
        automatic = SimpleNamespace(input_snapshot={'version': 1}, analysis_model=None)
        self.assertTrue(_accept_batch_model(automatic, 'model-a'))
        self.assertEqual(automatic.analysis_model, 'model-a')
        self.assertTrue(_accept_batch_model(automatic, 'model-a'))
        self.assertFalse(_accept_batch_model(automatic, 'model-b'))
        self.assertEqual(automatic.analysis_model, 'model-a')
        manual = SimpleNamespace(input_snapshot=None, analysis_model=None)
        self.assertTrue(_accept_batch_model(manual, 'model-b'))
        self.assertIsNone(manual.analysis_model)

    def test_only_completed_media_text_replaces_original_message(self):
        try:
            module = importlib.import_module('app.customers.wechat.analysis.analysis_input')
        except ModuleNotFoundError as exc:
            if exc.name == 'app.customers.wechat.analysis.analysis_input':
                raise AssertionError('缺少模型输入选择逻辑') from exc
            raise
        message = SimpleNamespace(content='原始消息')
        for state in ('FAILED', 'PENDING', 'PROCESSING'):
            with self.subTest(state=state):
                voice = SimpleNamespace(status=state, transcript='未完成的语音文本')
                image = SimpleNamespace(status=state, recognition_text='未完成的图片文本')
                self.assertEqual(module.model_content(message, voice, image), '原始消息')
        voice = SimpleNamespace(status='COMPLETE', transcript='已完成语音')
        image = SimpleNamespace(status='COMPLETE', recognition_text='已完成图片')
        self.assertEqual(module.model_content(message, voice, None), '已完成语音')
        self.assertEqual(module.model_content(message, None, image), '已完成图片')
        self.assertEqual(module.model_content(message, None, None), '原始消息')
        empty_voice = SimpleNamespace(status='COMPLETE', transcript='')
        empty_image = SimpleNamespace(status='COMPLETE', recognition_text=None)
        self.assertEqual(module.model_content(message, empty_voice, empty_image), '原始消息')
        self.assertEqual(module.model_content(message, empty_voice, image), '已完成图片')

    def test_snapshot_uses_the_same_completed_recognition_as_model_input(self):
        from app.customers.wechat.batch.batch_snapshot import conversation_snapshot
        from app.customers.wechat.batch.input_fingerprint import build_snapshot

        class FakeSession:
            def execute(self, statement):
                return iter([(7, 1, '客户', 123, '[语音]', 'COMPLETE', '预算五千', None, None),
                             (7, 2, '客户', 124, '[图片]', None, None, 'FAILED', '不应使用')])

        expected = build_snapshot([
            {'id': 1, 'sender': '客户', 'sent_at': 123, 'content': '预算五千'},
            {'id': 2, 'sender': '客户', 'sent_at': 124, 'content': '[图片]'},
        ])
        self.assertEqual(conversation_snapshot(FakeSession(), 7), expected)

    def test_snapshot_reads_media_status_from_database_without_binary_content(self):
        from sqlalchemy import create_engine, event
        from sqlalchemy.orm import Session
        from app.customers.wechat.batch.batch_snapshot import conversation_snapshot
        from app.customers.wechat.batch.input_fingerprint import build_snapshot
        from app.domain.wechat import WechatConversation, WechatMessage
        from app.domain.wechat_ai import WechatVoice, WechatImage

        engine = create_engine('sqlite://')
        statements = []
        event.listen(engine, 'before_cursor_execute', lambda _conn, _cursor, statement, _params, _context, _many: statements.append(statement))
        tables = [WechatConversation.__table__, WechatMessage.__table__, WechatVoice.__table__, WechatImage.__table__]
        for table in tables:
            table.create(engine)
        try:
            with Session(engine) as db:
                db.add(WechatConversation(id=1, owner_id=1, account='a', source_id='s', name='客户', kind='PRIVATE', created_by='test', updated_by='test'))
                db.add_all([
                    WechatMessage(id=1, conversation_id=1, source_id='1', sent_at=123, sender='客户', kind='voice', content='[语音]'),
                    WechatMessage(id=2, conversation_id=1, source_id='2', sent_at=124, sender='客户', kind='image', content='[图片]'),
                    WechatVoice(message_id=1, audio_wav=b'audio', status='COMPLETE', transcript='预算五千', created_by='test', updated_by='test'),
                    WechatImage(message_id=2, image_data=b'image', mime='image/png', status='FAILED', recognition_text='未完成', created_by='test', updated_by='test'),
                ])
                db.commit()
                expected = build_snapshot([
                    {'id': 1, 'sender': '客户', 'sent_at': 123, 'content': '预算五千'},
                    {'id': 2, 'sender': '客户', 'sent_at': 124, 'content': '[图片]'},
                ])
                self.assertEqual(conversation_snapshot(db, 1), expected)
                snapshot_sql = statements[-1].lower()
                self.assertNotIn('audio_wav', snapshot_sql)
                self.assertNotIn('image_data', snapshot_sql)
        finally:
            engine.dispose()

    def test_unchanged_automatic_analysis_skips_the_model(self):
        import json
        from contextlib import ExitStack
        from sqlalchemy import create_engine
        from sqlalchemy.orm import Session
        from app.core.errors import Conflict
        from app.customers.wechat.batch import batch_router as router
        from app.domain.options import OptionSet
        from app.domain.wechat import WechatConversation, WechatMessage
        from app.domain.wechat_ai import WechatAnalysis, WechatBatchAnalysis, WechatBatchAnalysisItem, WechatImage, WechatVoice

        engine = create_engine('sqlite://')
        tables = [OptionSet, WechatConversation, WechatMessage, WechatAnalysis, WechatBatchAnalysis, WechatBatchAnalysisItem, WechatVoice, WechatImage]
        for model in tables:
            model.__table__.create(engine)
        calls = []
        try:
            with Session(engine) as db, ExitStack() as stack:
                db.add(WechatConversation(id=1, owner_id=1, account='a', source_id='s', name='客户', kind='PRIVATE', created_by='test', updated_by='test'))
                db.add(WechatMessage(id=1, conversation_id=1, source_id='1', sent_at=123, sender='客户', kind='text', content='想合作'))
                db.flush()
                replacements = {
                    '_batch_enabled': lambda _db: True,
                    '_owner': lambda *_args: None,
                    'reserve_idempotency': lambda *_args, **_kwargs: (SimpleNamespace(response=None), None),
                    'snapshot_lead_rules': lambda _db: {},
                    # 本用例验证重复分析的跳过逻辑，固定游戏术语和训练示例为空。
                    'analysis_context': lambda _db, _rows: {},
                    'record_audit': lambda *_args, **_kwargs: None,
                    '_settings': lambda _db: ('secret', 'model'),
                    'analyze_messages': lambda key, model, rows, **kwargs: calls.append('part') or {'summary': '片段', 'evidence_ids': [1]},
                    'synthesize_analyses': lambda key, model, parts, **kwargs: calls.append('summary') or {'summary': '整体', 'evidence_ids': [1]},
                }
                for name, replacement in replacements.items():
                    stack.enter_context(patch.object(router, name, replacement))
                user = SimpleNamespace(id=1, username='test', is_admin=True, permissions=frozenset())
                payload = router.BatchCreate(conversation_ids=[1])
                task = router.create_batch(payload, db=db, user=user, idempotency_key='first', automatic=True)
                task_id = task['id']
                with self.assertRaises(Conflict) as conflict:
                    router.create_batch(payload, db=db, user=user, idempotency_key='concurrent', automatic=True)
                self.assertEqual(conflict.exception.details['task_id'], task_id)
                self.assertEqual(calls, [])
                for _ in range(2):
                    router.process_batch(task_id, router.BatchProcess(), db=db, user=user, automatic=True)
                result = router.create_batch(payload, db=db, user=user, idempotency_key='next', automatic=True)
                self.assertEqual(result.status_code, 200)
                self.assertEqual(json.loads(result.body), {'id': None, 'status': 'UP_TO_DATE', 'items': []})
                self.assertEqual(calls, ['part', 'summary'])
        finally:
            engine.dispose()


if __name__ == '__main__':
    unittest.main()
