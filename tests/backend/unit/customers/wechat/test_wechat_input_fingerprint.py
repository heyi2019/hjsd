"""WECHAT-01 纯内存验证自动分析输入的分段快照，不依赖数据库或第三方库。"""
import importlib
import json
import unittest


def module():
    try:
        return importlib.import_module('app.customers.wechat.batch.input_fingerprint')
    except ModuleNotFoundError as exc:
        if exc.name == 'app.customers.wechat.batch.input_fingerprint':
            raise AssertionError('缺少微信分析输入指纹实现') from exc
        raise


def row(number, content='合成内容', **extra):
    return {'id': number, 'sender': '合成员工', 'sent_at': 100 + number, 'content': content, **extra}


class InputFingerprintTests(unittest.TestCase):
    def test_empty_snapshot_is_valid_and_legacy_missing_is_not_a_match(self):
        fingerprint = module()
        snapshot = fingerprint.build_snapshot(iter(()))
        self.assertEqual(snapshot['version'], 1)
        self.assertEqual((snapshot['total'], snapshot['max_message_id'], snapshot['segments']), (0, 0, []))
        self.assertEqual(len(snapshot['fingerprint']), 64)
        self.assertTrue(fingerprint.snapshot_matches(iter(()), snapshot))
        self.assertFalse(fingerprint.snapshot_matches(iter(()), None))

    def test_segments_respect_200_messages_and_50000_characters(self):
        fingerprint = module()
        snapshot = fingerprint.build_snapshot(row(i, '') for i in range(1, 202))
        self.assertEqual([part['count'] for part in snapshot['segments']], [200, 1])
        self.assertEqual([part['end_id'] for part in snapshot['segments']], [200, 201])
        chars = fingerprint.build_snapshot([row(1, '甲' * 25000), row(2, '乙' * 25000), row(3, '丙')])
        self.assertEqual([part['count'] for part in chars['segments']], [2, 1])
        with self.assertRaises(fingerprint.FingerprintInputError):
            fingerprint.build_snapshot([row(1, '甲' * 50001)])

    def test_fingerprint_uses_exact_model_input_not_other_metadata(self):
        fingerprint = module()
        original = [row(1, 'a|b\n中文', media_status='PENDING', model='A'), row(3, '')]
        snapshot = fingerprint.build_snapshot(original)
        self.assertTrue(fingerprint.snapshot_matches([row(1, 'a|b\n中文', media_status='FAILED', model='B'), row(3, '')], snapshot))
        for changed in ([row(1, 'a|b\n中文 '), row(3, '')], [row(2, 'a|b\n中文'), row(3, '')],
                        [{**row(1, 'a|b\n中文'), 'sender': '另一个人'}, row(3, '')],
                        [{**row(1, 'a|b\n中文'), 'sent_at': 999}, row(3, '')], [row(1, 'a|b\n中文')]):
            self.assertFalse(fingerprint.snapshot_matches(changed, snapshot))
        self.assertNotIn('a|b', json.dumps(snapshot, ensure_ascii=False))
        self.assertNotIn('合成员工', json.dumps(snapshot, ensure_ascii=False))
        self.assertFalse(fingerprint.snapshot_matches([row(1, 'e\u0301')], fingerprint.build_snapshot([row(1, 'é')])))

    def test_single_segment_match_detects_mutation_and_bad_metadata(self):
        fingerprint = module()
        rows = [row(1), row(2), row(4)]
        segment = fingerprint.build_snapshot(rows)['segments'][0]
        self.assertTrue(fingerprint.segment_matches(iter(rows), segment))
        self.assertFalse(fingerprint.segment_matches([row(1), row(2, '改过'), row(4)], segment))
        self.assertFalse(fingerprint.segment_matches(rows, {**segment, 'digest': 'x' * 64}))
        self.assertFalse(fingerprint.segment_matches(rows, {**segment, 'count': 4}))

    def test_invalid_and_unordered_inputs_cannot_be_recorded_or_matched(self):
        fingerprint = module()
        for bad in ([row(1), row(1)], [row(2), row(1)], [row(True)], [row(0)],
                    [{**row(1), 'sent_at': True}], [{**row(1), 'sender': None}],
                    [{**row(1), 'sender': 'a' * 129}], [{**row(1), 'sent_at': 0}],
                    [{**row(1), 'content': None}], [row(1, '\ud800')]):
            with self.subTest(bad=bad):
                with self.assertRaises(fingerprint.FingerprintInputError):
                    fingerprint.build_snapshot(bad)
        good = fingerprint.build_snapshot([row(1)])
        self.assertFalse(fingerprint.snapshot_matches([row(1), row(1)], good))
        self.assertFalse(fingerprint.snapshot_matches([row(1)], {**good, 'version': 2}))
        self.assertFalse(fingerprint.snapshot_matches([row(1)], {**good, 'segments': []}))
        self.assertFalse(fingerprint.snapshot_matches([row(1)], {**good, 'fingerprint': '0' * 64}))

    def test_generator_is_consumed_once_and_all_segments_are_checked(self):
        fingerprint = module()
        def once():
            for i in range(1, 602):
                yield row(i)
        snapshot = fingerprint.build_snapshot(once())
        self.assertEqual([part['count'] for part in snapshot['segments']], [200, 200, 200, 1])
        self.assertTrue(fingerprint.snapshot_matches(once(), snapshot))
        changed = (row(i, '新转写' if i == 401 else '合成内容') for i in range(1, 602))
        self.assertFalse(fingerprint.snapshot_matches(changed, snapshot))

    def test_high_unicode_counts_characters_and_oversize_is_rejected(self):
        fingerprint = module()
        high = chr(0x10FFFF)
        rows = [row(1, high * 50000), row(2, '😊')]
        snapshot = fingerprint.build_snapshot(rows)
        self.assertEqual([part['count'] for part in snapshot['segments']], [1, 1])
        self.assertTrue(fingerprint.snapshot_matches(rows, snapshot))
        with self.assertRaises(fingerprint.FingerprintInputError):
            fingerprint.build_snapshot([row(1, high * 50001)])

    def test_transcript_change_invalidates_original_snapshot_without_overwriting_it(self):
        fingerprint = module()
        initial = [row(1, '[语音占位]', status='PENDING'), row(2, '其他消息')]
        snapshot = fingerprint.build_snapshot(initial)
        before = json.dumps(snapshot, sort_keys=True)
        unchanged = [row(1, '[语音占位]', status='FAILED'), row(2, '其他消息')]
        changed = [row(1, '新的语音转写'), row(2, '其他消息')]
        self.assertTrue(fingerprint.snapshot_matches(unchanged, snapshot))
        self.assertFalse(fingerprint.segment_matches(changed, snapshot['segments'][0]))
        self.assertFalse(fingerprint.snapshot_matches(changed, snapshot))
        self.assertEqual(json.dumps(snapshot, sort_keys=True), before)

    def test_newer_message_changes_full_snapshot_but_not_frozen_upper_bound(self):
        fingerprint = module()
        old = [row(1), row(4)]
        snapshot = fingerprint.build_snapshot(old)
        after = [*old, row(9, '后续消息')]
        self.assertFalse(fingerprint.snapshot_matches(after, snapshot))
        frozen_range = (item for item in after if item['id'] <= snapshot['max_message_id'])
        self.assertTrue(fingerprint.snapshot_matches(frozen_range, snapshot))


if __name__ == '__main__':
    unittest.main()
