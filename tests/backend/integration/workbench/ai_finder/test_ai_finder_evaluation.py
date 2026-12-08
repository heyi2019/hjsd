"""AI 找号样本评测不依赖选号站，模型失败不能作为识别错误。"""
from unittest.mock import patch

from app.workbench.ai_finder.schemas import FinderFilters


def test_evaluation_rejects_result_when_sample_changed_during_request():
    from app.workbench.ai_finder import evaluation

    sample = {"id": "s1", "version": 1, "purpose": "eval", "requirement": "王者", "expected": {"game": "王者荣耀"}}
    updated = {**sample, "version": 2, "expected": {"game": "和平精英"}}
    with patch.object(evaluation.samples, "load", side_effect=[[sample], [updated]]), \
         patch.object(evaluation.glossary, "load", return_value=[]), \
         patch.object(evaluation.service, "parse_with_ai", return_value=FinderFilters(game="王者荣耀")):
        result = evaluation.evaluate_saved_sample(None, "s1")
    assert result["success"] is False
    assert result["actual"] is None
    assert "样本已被修改" in result["notice"]


def test_evaluation_does_not_send_near_duplicate_training_answer():
    from app.workbench.ai_finder import evaluation, service

    entries = [
        {"id": "s1", "purpose": "eval", "requirement": "王者，3000内要天鹅", "expected": {"game": "王者荣耀"}},
        {"id": "s2", "purpose": "train", "requirement": "王者3000内要天鹅", "expected": {"game": "王者荣耀", "keywords": ["天鹅之梦"]}},
    ]
    with patch.object(evaluation.samples, "load", return_value=entries), \
         patch.object(evaluation.glossary, "load", return_value=[]), \
         patch.object(service, "_call_llm_json", return_value=FinderFilters(game="王者荣耀")) as call:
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
         patch.object(evaluation.glossary, "load", return_value=[]), \
         patch.object(evaluation.service, "parse_with_ai", return_value=actual) as call:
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
         patch.object(evaluation.glossary, "load", return_value=[]), \
         patch.object(evaluation.service, "parse_with_ai", return_value=None):
        result = evaluation.evaluate_saved_sample(None, "s1")

    assert result["success"] is False
    assert result["actual"] is None
    assert result["fields"] == {}
    assert result["notice"]


def test_evaluation_missing_sample_never_calls_model():
    from app.core.errors import NotFound
    from app.workbench.ai_finder import evaluation
    import pytest

    with patch.object(evaluation.samples, "load", return_value=[]), \
         patch.object(evaluation.service, "parse_with_ai") as call:
        with pytest.raises(NotFound):
            evaluation.evaluate_saved_sample(None, "missing")
        call.assert_not_called()


def test_training_samples_cannot_be_evaluated():
    from app.core.errors import Validation
    from app.workbench.ai_finder import evaluation
    import pytest

    sample = {"id": "s1", "purpose": "train", "requirement": "王者", "expected": {}}
    with patch.object(evaluation.samples, "load", return_value=[sample]), \
         patch.object(evaluation.service, "parse_with_ai") as call:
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
        "purpose": "eval",
    })
    assert created.status_code == 200, created.text
    sample_id = created.json()["id"]
    with patch("app.workbench.ai_finder.service.parse_with_ai", return_value=FinderFilters(
        game="王者荣耀", price_max=3000, keywords=["孙悟空"])), \
         patch("app.workbench.ai_finder.client.call_api", side_effect=AssertionError("不得访问选号站")):
        response = client.post(f"/api/ai-finder/samples/{sample_id}/evaluate", headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()["success"] is True
    assert all(response.json()["fields"].values())
