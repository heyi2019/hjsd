"""WECHAT-01 微信聊天分析和语音识别请求的安全契约。"""
import io
import json
import wave
import pytest
from app.customers.wechat.analysis.deepseek import analyze_messages
from app.customers.wechat.analysis.deepseek_client import AnalysisError
from app.customers.wechat.media.deepseek_media import transcribe_wav


class Reply:
    def __init__(self, payload): self.payload = json.dumps(payload).encode()
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def read(self, n=-1): return self.payload


def test_usage_observer_records_response_even_when_analysis_validation_fails():
    from app.customers.wechat.analysis.deepseek_client import observe_usage
    events = []
    rows = [{'id': 1, 'sender': '客户', 'sent_at': 123, 'content': '预算五千'}]
    reply = {'usage': {'prompt_tokens': 10, 'completion_tokens': 4, 'total_tokens': 14, 'prompt_cache_hit_tokens': 3, 'prompt_cache_miss_tokens': 7}, 'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps({'summary': '错误', 'evidence_ids': [999]})}}]}
    with observe_usage(lambda event, payload: events.append((event, payload))):
        with pytest.raises(AnalysisError): analyze_messages('secret', 'deepseek-flash', rows, open_request=lambda *a, **k: Reply(reply))
    assert events == [('start', None), ('response', reply)]


def test_usage_counts_cache_and_reports_unknown_instead_of_guessing():
    from decimal import Decimal
    from app.shared.ai.ai_usage import token_usage, estimate_cost
    usage = token_usage({'usage': {'prompt_tokens': 1000, 'completion_tokens': 500, 'total_tokens': 1500, 'prompt_cache_hit_tokens': 400, 'prompt_cache_miss_tokens': 600}})
    assert usage == {'input': 1000, 'output': 500, 'total': 1500, 'cached': 400, 'uncached': 600}
    assert estimate_cost('deepseek-flash', usage) == Decimal('0.00521600')
    assert estimate_cost('unknown-model', usage) is None
    assert token_usage({'usage': {'prompt_tokens': 100, 'completion_tokens': 3, 'total_tokens': 103}})['cached'] is None
    assert token_usage({'usage': {'prompt_tokens': 10, 'completion_tokens': 3, 'total_tokens': 15}}) is None


def wav_sample(seconds=1):
    f = io.BytesIO()
    with wave.open(f, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(8000); w.writeframes(b'\x00\x00' * (8000 * seconds))
    return f.getvalue()


def test_shared_usage_observer_captures_text_and_voice_requests():
    from app.customers.wechat.analysis.deepseek_client import observe_usage
    from app.customers.wechat.media.deepseek_media import transcribe_wav as transcribe
    events = []
    text_reply = {'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps({'summary': '需求', 'evidence_ids': [1]})}}]}
    voice_reply = {'text': '语音内容', 'duration_ms': 1000}
    with observe_usage(lambda event, payload: events.append((event, payload))):
        analyze_messages('secret', 'model', [{'id': 1, 'content': '需求'}], open_request=lambda *_a, **_k: Reply(text_reply))
        transcribe('secret', wav_sample(), open_request=lambda *_a, **_k: Reply(voice_reply))
    assert events == [('start', None), ('response', text_reply), ('start', None), ('response', voice_reply)]


def test_analysis_rejects_hallucinated_evidence_and_preserves_valid_evidence():
    rows = [{'id': 1, 'sender': '客户', 'sent_at': 123, 'content': '预算五千'}]
    good = {'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps({'summary':'买号','evidence_ids':[1]})}}]}
    result = analyze_messages('secret', 'deepseek-chat', rows, open_request=lambda *a, **k: Reply(good))
    assert result['evidence_ids'] == [1]
    good['choices'][0]['message']['content'] = json.dumps({'summary':'买号','evidence_ids':[2]})
    with pytest.raises(AnalysisError):
        analyze_messages('secret', 'deepseek-chat', rows, open_request=lambda *a, **k: Reply(good))


def test_model_request_preserves_sender_roles_and_warns_against_attribution():
    captured = []
    def open_request(request, **_kwargs):
        captured.append(json.loads(request.data))
        return Reply({'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps({'summary': '待核实', 'evidence_ids': [1]})}}]})
    rows = [{'id': 1, 'sender': 'wxid_abc', 'sender_role': 'SELF', 'conversation_kind': 'PRIVATE', 'sent_at': 123, 'content': '我提供服务'}]
    analyze_messages('secret', 'model', rows, open_request=open_request)
    prompt, submitted = captured[0]['messages']
    assert '不得将员工自己的需求或提议直接当作对方需求或意向' in prompt['content']
    sent = json.loads(submitted['content'])
    assert sent['messages'][0]['sender_role'] == 'SELF'
    assert sent['conversation_kind'] == 'PRIVATE'
    assert 'conversation_kind' not in sent['messages'][0]


def test_structured_opportunity_requires_valid_classification_and_evidence():
    rows = [{'id': 1, 'sender': '客户', 'sent_at': 123, 'content': '想买号，预算五千'}]
    payload = {'summary': '有买号需求', 'evidence_ids': [1], 'business_types': ['BUY'],
               'intention': 'HIGH', 'demand': '预算五千', 'follow_up': '确认区服'}
    def invoke(value):
        result = {'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(value)}}]}
        return analyze_messages('secret', 'model', rows, open_request=lambda *a, **k: Reply(result))
    assert invoke(payload)['lead_data'] == {'business_types': ['BUY'], 'intention': 'HIGH', 'demand': '预算五千', 'follow_up': '确认区服'}
    with pytest.raises(AnalysisError): invoke({**payload, 'business_types': ['UNLISTED']})
    with pytest.raises(AnalysisError): invoke({**payload, 'intention': 'certain'})
    with pytest.raises(AnalysisError): invoke({**payload, 'evidence_ids': []})
    # Older outputs have no structure; retain the summary without inventing a classification.
    assert invoke(dict(payload, reply_draft=' 请问哪个区服？ '))['lead_data']['reply_draft'] == '请问哪个区服？'
    for invalid in (None, 123, ' ', '长' * 301):
        assert 'reply_draft' not in invoke(dict(payload, reply_draft=invalid))['lead_data']
    empty = dict(payload, evidence_ids=[], business_types=[], intention='UNKNOWN', demand=None, follow_up=None)
    assert 'reply_draft' not in invoke(dict(empty, reply_draft='错误建议'))['lead_data']
    assert invoke({'summary': '旧结果', 'evidence_ids': []})['lead_data'] is None


def test_analysis_does_not_send_empty_or_oversized_message_set():
    with pytest.raises(AnalysisError): analyze_messages('secret', 'model', [], open_request=lambda *a, **k: None)
    with pytest.raises(AnalysisError): analyze_messages('secret', 'model', [{'id':1,'content':'x'*50001}], open_request=lambda *a, **k: None)


def test_transcription_checks_format_and_returns_text():
    captured = []
    def opener(req, **kwargs):
        captured.append(req)
        return Reply({'text':'预算五千','duration_ms':1000})
    assert transcribe_wav('secret', wav_sample(), open_request=opener)['text'] == '预算五千'
    assert captured[0].full_url == 'https://api.deepseek.com/v1/tools/asr'
    with pytest.raises(AnalysisError): transcribe_wav('secret', b'invalid', open_request=opener)
    with pytest.raises(AnalysisError): transcribe_wav('secret', wav_sample(121), open_request=opener)
    with pytest.raises(AnalysisError): transcribe_wav('secret', wav_sample()[:-100], open_request=opener)
    assert len(captured) == 1


def test_image_request_uses_vision_capable_model_and_real_image_content():
    import base64
    from app.customers.wechat.media.deepseek_media import recognize_image
    png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=')
    requests=[]
    def opener(req, **kwargs):
        requests.append(json.loads(req.data))
        return Reply({'choices':[{'finish_reason':'stop','message':{'content':'画面有一张游戏截图'}}]})
    result=recognize_image('secret', png, open_request=opener)
    assert result['text'] == '画面有一张游戏截图'
    assert requests[0]['model'] == 'deepseek-flash'
    assert requests[0]['messages'][0]['content'][1]['image_url']['url'].startswith('data:image/png;base64,')
    with pytest.raises(AnalysisError): recognize_image('secret', b'not image', open_request=opener)
    assert len(requests) == 1


def test_synthesis_rejects_evidence_not_found_in_any_segment():
    from app.customers.wechat.analysis.deepseek import synthesize_analyses
    parts=[{'summary':'预算五千','evidence_ids':[1],'end_time':100},{'summary':'预算八千','evidence_ids':[2],'end_time':200}]
    response={'choices':[{'finish_reason':'stop','message':{'content':json.dumps({'summary':'预算八千','evidence_ids':[2]})}}]}
    assert synthesize_analyses('key','model',parts,open_request=lambda *a,**k:Reply(response))['evidence_ids']==[2]
    response['choices'][0]['message']['content']=json.dumps({'summary':'错误','evidence_ids':[3]})
    with pytest.raises(AnalysisError): synthesize_analyses('key','model',parts,open_request=lambda *a,**k:Reply(response))
