"""AIFINDER-01 四类 AI 专项训练的即时生效、撤回、权限与检索范围。"""


def test_training_review_edit_and_withdraw_gate_corrected_example(client, db, headers, operator_headers):
    """业务人员反馈与修改直接生效，撤回、启用与评测受权限和版本约束。"""
    from sqlalchemy import select
    from app.domain.foundation import AuditLog
    from app.shared.ai.ai_training import training_hint

    path = "/api/ai-training/finder"
    draft = {"feedback": "correct", "input": "找号预算一千", "output": "预算一万", "correction": "预算1000元"}
    data = {**draft, "request_id": "draft-1"}
    created = client.post(path, json=data, headers=operator_headers)
    assert created.status_code == 200, created.text
    item = created.json()
    assert item["status"] == "approved" and item["version"] == 1 and "request_id" not in item
    assert client.post(path, json=data, headers=operator_headers).json() == item
    assert client.post(path, json={**data, "correction": "改动"}, headers=operator_headers).status_code == 409
    hint = training_hint(db, "finder", draft["input"])
    assert "预算1000元" in hint and "预算一万" not in hint
    assert not training_hint(db, "finder", "找号预算一千五")
    assert not training_hint(db, "description", draft["input"])

    url = f'{path}/{item["id"]}'
    withdrawal = {"version": 1, "status": "withdrawn"}
    assert client.get(path, headers=operator_headers).status_code == 403
    assert client.post(url + "/review", json=withdrawal, headers=operator_headers).status_code == 403
    result = client.post(url + "/evaluate", json={"version": 1, "accurate": False}, headers=headers)
    assert result.json()["accurate"] is False
    assert "预算1000元" in training_hint(db, "finder", draft["input"])
    assert client.post(url + "/review", json=withdrawal, headers=headers).status_code == 409
    modified = client.put(url, json={**draft, "version": 2, "correction": "最多1000"}, headers=headers).json()
    assert modified["status"] == "approved" and modified["accurate"] is None
    assert "最多1000" in training_hint(db, "finder", draft["input"])
    removed = client.post(url + "/review", json={**withdrawal, "version": 3}, headers=headers)
    assert removed.json()["status"] == "withdrawn" and not training_hint(db, "finder", draft["input"])
    enabled = client.post(url + "/review", json={"version": 4, "status": "approved"}, headers=headers)
    assert enabled.json()["status"] == "approved" and "最多1000" in training_hint(db, "finder", draft["input"])
    logs = db.scalars(select(AuditLog).where(AuditLog.entity_id == item["id"])).all()
    assert len(logs) == 5 and all("预算" not in repr((log.before_json, log.after_json)) for log in logs)


def test_new_feedback_does_not_activate_pending_history(client, db, headers):
    """保留历史待启用状态，只有显式启用或修改该条才可参与调用。"""
    from app.domain.options import OptionSet
    from app.shared.ai.ai_training import training_hint
    from app.shared.options.fixed_option_codes import AI_TRAINING_CODES

    old = {"id": "old", "version": 1, "status": "pending", "accurate": None, "game_id": None,
           "feedback": "sample", "input": "旧需求", "output": "旧样本", "correction": "",
           "updated_at": "2026-01-01T00:00:00", "updated_by": "old-user"}
    db.add(OptionSet(code=AI_TRAINING_CODES["finder"], group="SYSTEM", label="找号", editable=False, options=[old]))
    db.flush()
    path = "/api/ai-training/finder"
    data = {"input": "新需求", "output": "新样本", "feedback": "sample", "request_id": "draft"}
    assert client.post(path, json=data, headers=headers).status_code == 200
    stats = client.get(path, headers=headers).json()["stats"]
    assert stats["approved"] == stats["pending"] == 1
    assert not training_hint(db, "finder", old["input"])
    assert "新样本" in training_hint(db, "finder", "新需求")
    enabled = client.post(path + "/old/review", json={"version": 1, "status": "approved"}, headers=headers)
    assert enabled.status_code == 200 and "旧样本" in training_hint(db, "finder", old["input"])


def test_training_feedback_permissions_rates_and_private_dictionaries(client, headers, viewer_headers):
    """四类数据经专用接口隔离，人工评测和采纳率使用独立分母。"""
    from app.shared.options.fixed_option_codes import AI_TRAINING_CODES, GAME_KNOWLEDGE_CODE

    base = "/api/ai-training/"
    for code in [GAME_KNOWLEDGE_CODE, *AI_TRAINING_CODES.values()]:
        response = client.post("/api/option-sets", headers=headers, json={"code": code, "label": "占用", "options": []})
        assert response.status_code == 422
    sample = {"input": "确认购买意向", "output": "询价", "request_id": "one", "feedback": "sample"}
    for feature in AI_TRAINING_CODES:
        path = base + feature
        assert client.get(path, headers=viewer_headers).status_code == 403
        assert client.post(path, headers=viewer_headers, json=sample).status_code == 403
        assert client.post(path, headers=headers, json=sample).status_code == 200
        stats = client.get(path, headers=headers).json()["stats"]
        assert stats["total"] == 1 and stats["accuracy"] is None and stats["adoption_rate"] is None
    path = base + "acquisition"
    corrected = {**sample, "feedback": "correct", "request_id": "two"}
    assert client.post(path, headers=headers, json=corrected).status_code == 422
    corrected["correction"] = "有意购买"
    adopted = {**sample, "feedback": "adopt", "request_id": "three"}
    for data, accurate in [(corrected, False), (adopted, True)]:
        item = client.post(path, headers=headers, json=data).json()
        response = client.post(f'{path}/{item["id"]}/evaluate', headers=headers,
                               json={"version": 1, "accurate": accurate})
        assert response.status_code == 200
    stats = client.get(path, headers=headers).json()["stats"]
    assert stats["total"] == stats["approved"] == 3 and stats["pending"] == 0 and stats["evaluated"] == 2
    assert stats["accuracy"] == stats["adoption_rate"] == stats["correction_rate"] == 50
    public = client.get("/api/option-sets", headers=viewer_headers)
    assert public.status_code == 200
    for code in AI_TRAINING_CODES.values():
        assert code not in public.text
        assert client.get(f"/api/option-sets/{code}", headers=headers).status_code == 404
        assert client.delete(f"/api/option-sets/{code}", headers=headers).status_code == 422


def test_training_hints_respect_enabled_game_and_feature(client, db, headers):
    """显式游戏、从文本识别的唯一游戏都要匹配，歧义或游戏停用后不再引用。"""
    from app.domain.foundation import GameTypeOption
    from app.shared.ai.ai_training import training_hint

    game = GameTypeOption(name="游戏甲")
    other = GameTypeOption(name="游戏乙")
    db.add_all([game, other])
    db.flush()
    draft = {"request_id": "ref", "game_id": game.id, "input": "游戏甲皮肤", "feedback": "sample"}
    for feature in ("artwork", "acquisition", "description"):
        path = "/api/ai-training/" + feature
        item = client.post(path, headers=headers, json={**draft, "output": f"专属{feature}"}).json()
        assert item["status"] == "approved" and item["version"] == 1
        assert f"专属{feature}" in training_hint(db, feature, draft["input"])
        assert f"专属{feature}" in training_hint(db, feature, "皮肤优先", game.id)
        assert not training_hint(db, feature, draft["input"], other.id)
        assert not training_hint(db, feature, "游戏甲和游戏乙皮肤")
    game.is_active = False
    db.flush()
    assert not training_hint(db, "artwork", draft["input"], game.id)
    invalid = {**draft, "request_id": "disabled", "output": "停用游戏"}
    assert client.post("/api/ai-training/artwork", headers=headers, json=invalid).status_code == 422


def test_import_training_is_atomic_scoped_and_preserves_status(client, headers, operator_headers):
    for feature in ("finder", "description", "artwork", "acquisition"):
        base = "/api/ai-training/" + feature
        sample = dict(feature=feature, game=None, feedback="sample", input="问", output="答", status="withdrawn")
        def send(items, auth=headers):
            return client.post(base + "/import", headers=auth, json={"items": items})
        assert send([sample], operator_headers).status_code == 403
        assert send([sample, dict(sample, game="不存在游戏")]).status_code == 422
        assert client.get(base, headers=headers).json()["items"] == []
        assert send([sample, sample]).json() == {"created": 1, "skipped": 1}
        assert send([dict(sample, status="approved")]).json()["created"] == 0
        assert client.get(base, headers=headers).json()["items"][0]["status"] == "withdrawn"


def test_training_import_batches_games_and_options(db):
    """同批游戏只读一次，训练库只更新一次，逐条审计并保留倒序和失败回滚。"""
    import pytest
    from sqlalchemy import event, select
    from app.core.errors import Validation
    from app.domain.foundation import AuditLog, GameTypeOption
    from app.domain.options import OptionSet
    from app.settings.ai_training.samples import SampleImport, import_samples
    from app.shared.options.fixed_option_codes import AI_TRAINING_CODES

    game = GameTypeOption(name="导入游戏")
    db.add_all([game, GameTypeOption(name="停用游戏", is_active=False)])
    db.flush()
    items = [dict(feature="finder", game=game.name, feedback="sample", input=str(i), output="答")
             for i in range(10)]
    statements = []

    def capture(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement.lower())

    conn = db.connection()
    event.listen(conn, "before_cursor_execute", capture)
    try:
        payload = SampleImport(items=[*items, items[0]])
        assert import_samples(db, "finder", payload, "tester") == {"created": 10, "skipped": 1}
    finally:
        event.remove(conn, "before_cursor_execute", capture)
    assert sum("from game_type_options" in sql for sql in statements) == 1
    assert sum(sql.startswith("update option_sets") for sql in statements) == 1
    options = select(OptionSet.options).where(OptionSet.code == AI_TRAINING_CODES["finder"])
    saved = db.scalar(options)
    assert [s["input"] for s in saved[:10]] == [i["input"] for i in reversed(items)]
    game.is_active = False
    db.flush()
    assert import_samples(db, "finder", payload, "tester") == {"created": 0, "skipped": 11}
    invalid = [dict(items[0], game=None), dict(items[1], game="停用游戏")]
    with pytest.raises(Validation, match="已启用"):
        import_samples(db, "finder", SampleImport(items=invalid), "tester")
    assert db.scalar(options) == saved
    audits = db.scalars(select(AuditLog.entity_id).where(
        AuditLog.entity_type == "ai_training_sample", AuditLog.actor == "tester")).all()
    assert sorted(audits) == sorted(s["id"] for s in saved[:10])
