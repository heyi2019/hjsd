"""AIFINDER-01 AI 找号样本评测不依赖选号站，模型失败不能作为识别错误。"""
from unittest.mock import MagicMock, patch

from app.workbench.ai_finder.schemas import FinderFilters


def test_evaluation_context_changes_with_model_and_glossary_without_reading_key():
    from sqlalchemy.orm import Session
    from app.workbench.ai_finder import evaluation

    db = MagicMock(spec=Session)
    db.execute.return_value.first.return_value = ("model-a", "time-1")
    first = evaluation._evaluation_context(db, [{"alias": "猴子", "canonical": "孙悟空"}])
    query = str(db.execute.call_args.args[0])
    assert "description" not in query
    db.execute.return_value.first.return_value = ("model-b", "time-1")
    assert first != evaluation._evaluation_context(db, [{"alias": "猴子", "canonical": "孙悟空"}])
    db.execute.return_value.first.return_value = ("model-a", "time-1")
    assert first != evaluation._evaluation_context(db, [{"alias": "猴子", "canonical": "别的"}])


def test_evaluation_approved_validation_reports_snapshot_and_whole_match():
    from app.workbench.ai_finder import evaluation

    sample = {"id": "v1", "version": 2, "status": "approved", "purpose": "validation",
              "requirement": "王者", "expected": {"game": "王者荣耀"}}
    with patch.object(evaluation.samples, "load", return_value=[sample]), \
         patch.object(evaluation.glossary, "search_entries", return_value=[]), \
         patch.object(evaluation, "_evaluation_context", return_value="snapshot-a", create=True), \
         patch.object(evaluation.requirements, "parse_with_ai", return_value=FinderFilters(game="王者荣耀")):
        result = evaluation.evaluate_saved_sample(None, "v1", version=2)
    assert result["status"] == "success"
    assert result["purpose"] == "validation"
    assert result["sample_version"] == 2
    assert result["model_signature"] == "snapshot-a"
    assert result["whole_match"] is True


def test_evaluation_detects_changed_model_or_glossary_during_call():
    from app.workbench.ai_finder import evaluation

    sample = {"id": "v1", "version": 1, "status": "approved", "purpose": "test",
              "requirement": "王者", "expected": {"game": "王者荣耀"}}
    with patch.object(evaluation.samples, "load", return_value=[sample]), \
         patch.object(evaluation.glossary, "search_entries", return_value=[]), \
         patch.object(evaluation, "_evaluation_context", side_effect=["before", "after"], create=True), \
         patch.object(evaluation.requirements, "parse_with_ai", return_value=FinderFilters(game="王者荣耀")):
        result = evaluation.evaluate_saved_sample(None, "v1", version=1)
    assert result["status"] == "stale"
    assert result["success"] is False
    assert result["whole_match"] is None
    assert result["fields"] == {}


def test_evaluation_rejects_unapproved_and_changed_snapshot_before_call():
    from app.core.errors import Conflict, Validation
    from app.workbench.ai_finder import evaluation
    import pytest

    sample = {"id": "s1", "version": 2, "status": "pending", "purpose": "test",
              "requirement": "王者", "expected": {}}
    with patch.object(evaluation.samples, "load", return_value=[sample]), \
         patch.object(evaluation.requirements, "parse_with_ai") as call:
        with pytest.raises(Validation):
            evaluation.evaluate_saved_sample(None, "s1", version=2)
        call.assert_not_called()
    sample["status"] = "approved"
    with patch.object(evaluation.samples, "load", return_value=[sample]), \
         patch.object(evaluation.requirements, "parse_with_ai") as call:
        with pytest.raises(Conflict):
            evaluation.evaluate_saved_sample(None, "s1", version=1)
        call.assert_not_called()


def test_evaluation_rejects_result_when_sample_changed_during_request():
    from app.workbench.ai_finder import evaluation

    sample = {"id": "s1", "version": 1, "purpose": "eval", "requirement": "王者", "expected": {"game": "王者荣耀"}}
    updated = {**sample, "version": 2, "expected": {"game": "和平精英"}}
    with patch.object(evaluation.samples, "load", side_effect=[[sample], [updated]]), \
         patch.object(evaluation.glossary, "search_entries", return_value=[]), \
         patch.object(evaluation.requirements, "parse_with_ai", return_value=FinderFilters(game="王者荣耀")):
        result = evaluation.evaluate_saved_sample(None, "s1")
    assert result["success"] is False
    assert result["actual"] is None
    assert "样本已被修改" in result["notice"]


def test_evaluation_does_not_send_near_duplicate_training_answer():
    from app.workbench.ai_finder import evaluation, model_client

    entries = [
        {"id": "s1", "purpose": "eval", "requirement": "王者，3000内要天鹅", "expected": {"game": "王者荣耀"}},
        {"id": "s2", "purpose": "train", "requirement": "王者3000内要天鹅", "expected": {"game": "王者荣耀", "keywords": ["天鹅之梦"]}},
    ]
    with patch.object(evaluation.samples, "load", return_value=entries), \
         patch.object(evaluation.glossary, "search_entries", return_value=[]), \
         patch.object(model_client, "call_json", return_value=FinderFilters(game="王者荣耀")) as call:
        evaluation.evaluate_saved_sample(object(), "s1")
    assert "历史训练样本" not in call.call_args.args[1]
    assert "天鹅之梦" not in call.call_args.args[1]


def test_evaluation_compares_actual_fields_with_saved_expected():
    from app.workbench.ai_finder import evaluation

    sample = {"id": "s1", "purpose": "eval", "requirement": "王者猴子", "expected": {
        "game": "王者荣耀", "price_max": 3000, "keywords": ["天鹅", "孙悟空"],
        "exclude_keywords": ["实名不可改"],
    }}
    actual = FinderFilters(game="王者荣耀", price_max=3000,
                           keywords=["孙悟空", "天鹅"], exclude_keywords=[])
    with patch.object(evaluation.samples, "load", return_value=[sample]), \
         patch.object(evaluation.glossary, "search_entries", return_value=[]), \
         patch.object(evaluation.requirements, "parse_with_ai", return_value=actual) as call:
        result = evaluation.evaluate_saved_sample(None, "s1")

    assert result["success"] is True
    assert result["actual"]["keywords"] == ["孙悟空", "天鹅"]
    assert result["fields"]["keywords"] is True
    assert result["fields"]["exclude_keywords"] is False
    assert result["elapsed_ms"] >= 0
    assert call.call_count == 1


def test_evaluation_model_failure_is_not_a_field_mismatch():
    from app.workbench.ai_finder import evaluation

    sample = {"id": "s1", "purpose": "eval", "requirement": "找王者", "expected": {"game": "王者荣耀"}}
    with patch.object(evaluation.samples, "load", return_value=[sample]), \
         patch.object(evaluation.glossary, "search_entries", return_value=[]), \
         patch.object(evaluation.requirements, "parse_with_ai", return_value=None):
        result = evaluation.evaluate_saved_sample(None, "s1")

    assert result["success"] is False
    assert result["actual"] is None
    assert result["fields"] == {}
    assert result["notice"]


def test_evaluation_rejects_invalid_model_budget_as_failure():
    import io
    import json
    from app.workbench.ai_finder import evaluation, model_client

    sample = {"id": "s1", "purpose": "test", "version": 1, "status": "approved",
              "requirement": "王者三千内", "expected": {"game": "王者荣耀", "price_max": 3000}}

    def respond(request, timeout):
        payload = {"choices": [{"finish_reason": "stop", "message": {
            "content": '{"game":"王者荣耀","price_max":-3000}',
        }}]}
        return io.BytesIO(json.dumps(payload).encode())

    with patch.object(evaluation.samples, "load", return_value=[sample]), \
         patch.object(evaluation.glossary, "search_entries", return_value=[]), \
         patch.object(model_client, "_load_llm", return_value=("test-key", "test-model", "https://api.deepseek.com")), \
         patch.object(model_client._LLM_OPENER, "open", side_effect=respond):
        result = evaluation.evaluate_saved_sample(None, "s1")
    assert result["status"] == "model_failed"
    assert result["actual"] is None and result["whole_match"] is None
    assert result["fields"] == {}


def test_evaluation_missing_sample_never_calls_model():
    from app.core.errors import NotFound
    from app.workbench.ai_finder import evaluation
    import pytest

    with patch.object(evaluation.samples, "load", return_value=[]), \
         patch.object(evaluation.requirements, "parse_with_ai") as call:
        with pytest.raises(NotFound):
            evaluation.evaluate_saved_sample(None, "missing")
        call.assert_not_called()


def test_training_samples_cannot_be_evaluated():
    from app.core.errors import Validation
    from app.workbench.ai_finder import evaluation
    import pytest

    sample = {"id": "s1", "purpose": "train", "requirement": "王者", "expected": {}}
    with patch.object(evaluation.samples, "load", return_value=[sample]), \
         patch.object(evaluation.requirements, "parse_with_ai") as call:
        with pytest.raises(Validation):
            evaluation.evaluate_saved_sample(None, "s1")
        call.assert_not_called()


def test_evaluation_requires_management_permission(client, viewer_headers):
    response = client.post("/api/ai-finder/samples/missing/evaluate", headers=viewer_headers)
    assert response.status_code == 403


def test_evaluation_endpoint_uses_saved_sample_without_contacting_website(client, headers):
    created = client.post("/api/ai-finder/samples", headers=headers, json={
        "requirement": "王者三千内要猴子", "expected": {
            "game": "王者荣耀", "price_max": 3000, "keywords": ["孙悟空"]},
        "purpose": "test",
    })
    assert created.status_code == 200, created.text
    sample_id = created.json()["id"]
    with patch("app.workbench.ai_finder.requirements.parse_with_ai", return_value=FinderFilters(
        game="王者荣耀", price_max=3000, keywords=["孙悟空"])), \
         patch("app.workbench.ai_finder.client.call_api", side_effect=AssertionError("不得访问选号站")):
        response = client.post(f"/api/ai-finder/samples/{sample_id}/evaluate", headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()["success"] is True
    assert all(response.json()["fields"].values())


def test_approved_finder_feedback_used_for_search_but_excluded_from_evaluation(client, headers, db):
    """同一句话的专项纠正只给业务解析，评测与生成待核对建议均不引用答案。"""
    from app.settings.field_definitions.games.game_catalog import CatalogDraft, save_entry
    from app.settings.field_definitions.games.game_types import create_game_type
    from app.workbench.ai_finder import glossary, model_client, requirements

    game = create_game_type(db, name="示例游戏", actor="pytest")
    save_entry(db, game.id, CatalogDraft(kind="hero", name="孙悟空", aliases=["猴哥"]), "pytest")
    requirement = "示例游戏找猴哥"
    training = "/api/ai-training/finder"
    submitted = client.post(training, headers=headers, json={
        "request_id": "feedback-1", "game_id": game.id, "input": requirement, "feedback": "correct",
        "output": "被纠正的结果", "correction": "专项参考答案",
    })
    assert submitted.status_code == 200, submitted.text
    assert submitted.json()["status"] == "approved"
    samples = "/api/ai-finder/samples"
    created = client.post(samples, headers=headers, json={
        "requirement": requirement, "purpose": "test", "expected": {"game": game.name},
    })
    url = f'{samples}/{created.json()["id"]}'
    with patch.object(model_client, "call_json", return_value=FinderFilters(game=game.name)) as call:
        requirements.parse_with_ai(db, requirement, glossary.search_entries(db))
        evaluated = client.post(url + "/evaluate", headers=headers)
        suggested = client.post(samples + "/suggest", headers=headers, json={"requirement": requirement})
    assert evaluated.status_code == suggested.status_code == 200
    business, evaluation, suggestion = [args.args[1] for args in call.call_args_list]
    assert "专项参考答案" in business and "被纠正的结果" not in business
    assert "专项参考答案" not in evaluation and "专项参考答案" not in suggestion
    assert all("猴哥 → 孙悟空" in prompt for prompt in (business, evaluation, suggestion))


def test_finder_failed_config_and_retries_log_only_safe_diagnostics(monkeypatch, caplog):
    """配置异常和重试耗尽均记录一次，不暴露输入和上游异常原文。"""
    from types import SimpleNamespace
    from app.workbench.ai_finder import model_client as client

    def fail(*args, **kwargs):
        raise RuntimeError("private-sentinel")

    monkeypatch.setattr(client, "resolve", lambda *_: SimpleNamespace(secret=b"private-sentinel"))
    monkeypatch.setattr(client, "cipher", fail)
    assert client._load_llm(None) is None
    assert caplog.messages == ["找号模型配置解码失败"]
    caplog.clear()
    monkeypatch.setattr(client, "_load_llm", lambda _: ("private-sentinel", "model", client.DEEPSEEK))
    monkeypatch.setattr(client, "current_team", lambda _: 1)
    monkeypatch.setattr(client, "open_model", fail)
    monkeypatch.setattr(client, "finder_event", lambda *a, **kw: None)
    assert client.call_json(None, "private-sentinel", "private-sentinel", attempts=2) is None
    assert caplog.messages == ["找号模型调用失败，尝试 2 次，解析异常 0 次，校验异常 0 次，模型请求异常"]
    assert "private-sentinel" not in caplog.text

    caplog.clear()
    response = MagicMock()
    response.__enter__.return_value.read.side_effect = [
        b'{"choices":[{"message":{"content":"private-sentinel"}}]}',
        b'{"choices":[{"message":{"content":"{}"}}]}',
    ]
    monkeypatch.setattr(client, "open_model", lambda *args, **kwargs: response)
    assert client.call_json(None, "test", "test", attempts=2, validate=fail) is None
    assert caplog.messages == ["找号模型调用失败，尝试 2 次，解析异常 1 次，校验异常 1 次，回复格式异常"]
    assert "private-sentinel" not in caplog.text
