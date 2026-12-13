"""ARTWORK-01 双端共享、模型任务和成品证据。"""
from io import BytesIO
from types import SimpleNamespace

from PIL import Image
import pytest

from app.core.security import CurrentUser
from app.settings.auth.session import get_current_user
from app.workbench.artwork import assets, dispatch, vision


@pytest.fixture()
def picture(tmp_path, monkeypatch):
    monkeypatch.setattr(assets, "get_settings", lambda: SimpleNamespace(attachment_storage_path=tmp_path))
    image = Image.new("RGB", (120, 180), "red")
    file = BytesIO()
    image.save(file, "PNG")
    return file.getvalue()


def upload(client, picture, key="img1", purpose="REFERENCE"):
    return client.post("/api/artwork/assets", files={"file": ("example.png", picture, "image/png")},
                       data={"purpose": purpose}, headers={"Idempotency-Key": key, "X-Dev-User": "admin"})


def test_learning_shared_access_and_replay(client, app, picture):
    def employee(uid):
        return CurrentUser(id=uid, username=f"member{uid}", roles=(), permissions=frozenset({"artwork.use"}),
                           team_ids=frozenset({uid}))
    app.dependency_overrides[get_current_user] = lambda: employee(41)
    assert upload(client, b"invalid", "bad").status_code == 422
    response = upload(client, picture)
    assert response.status_code == 201, response.text
    assert response.json() == upload(client, picture).json()
    asset = response.json()["id"]
    url = f"/api/artwork/assets/{asset}/content"
    app.dependency_overrides[get_current_user] = lambda: employee(42)
    assert client.get(url).status_code == 404
    app.dependency_overrides[get_current_user] = lambda: employee(41)
    data = {"reference_asset_id": asset}
    for _ in range(2):
        assert client.post("/api/artwork/samples", headers={"Idempotency-Key": "learn"}, json=data).status_code == 201
    app.dependency_overrides[get_current_user] = lambda: employee(42)
    records = client.get("/api/artwork/samples").json()
    assert records["total"] == 1 and records["items"][0]["status"] == "WAITING_CONFIG"
    assert client.get(url).content == picture
    assert client.get(url + "?variant=preview").headers["content-type"] == "image/jpeg"
    assert client.get("/api/artwork-settings/configuration").status_code == 403
    app.dependency_overrides[get_current_user] = lambda: CurrentUser(id=43, username="other")
    for path in (url, url + "?variant=preview", "/api/artwork/samples", "/api/artwork/jobs"):
        assert client.get(path).status_code == 403


def test_paired_device_and_learning(client, db, picture, headers):
    base = "/api/artwork-settings"
    worker = "/api/artwork-executor"
    created = client.post(base + "/devices", headers=headers, json={"name": "测试电脑"})
    code = created.json()["code"]
    token = client.post(worker + "/pair", json={"code": code}).json()["token"]
    assert client.post(worker + "/pair", json={"code": code}).status_code == 403
    identity = {"X-Artwork-Device": token}
    device = client.get(base + "/devices", headers=headers).json()[0]["id"]
    settings = dict(mode="LOCAL", endpoint="https://api.openai.com/v1", model="test", expected_revision=0, device_id=device)
    saved = client.put(base + "/configuration", json=settings, headers=headers)
    assert saved.status_code == 200, saved.text
    asset = upload(client, picture).json()["id"]
    response = client.post("/api/artwork/samples", headers={**headers, "Idempotency-Key": "learn"},
                           json={"reference_asset_id": asset})
    assert response.status_code == 201, response.text
    task = client.post(worker + "/claim", headers=identity).json()["job"]
    assert client.post(worker + "/claim", headers=identity).json()["job"] is None
    lease = {**identity, "X-Artwork-Lease": task["lease"]}
    prefix = worker + "/jobs/" + str(task["id"])
    assert client.get(prefix + f"/assets/{asset}", headers=lease).content == picture
    assert client.get(prefix + "/assets/9999", headers=lease).status_code == 403
    result = {"techniques": ["大图在前"], "style": {"featured": 1}}
    finish = client.post(prefix + "/finish", json={"result": result}, headers=lease)
    assert finish.json()["status"] == "SUCCEEDED", finish.text
    assert client.get("/api/artwork/samples", headers=headers).json()["items"][0]["status"] == "SUCCEEDED"
    assert client.post(base + f"/devices/{device}/revoke", headers=headers).status_code == 200
    assert client.post(worker + "/claim", headers=identity).status_code == 403


def test_generation_review_versions_and_learning(client, db, picture, headers, monkeypatch):
    config = dict(mode="CLOUD", endpoint="https://api.openai.com/v1", model="test", expected_revision=0, api_key="private-test")
    response = client.put("/api/artwork-settings/configuration", json=config, headers=headers)
    assert response.status_code == 200 and "private-test" not in response.text
    from app.customers.wechat.ai_common import analysis_settings
    from app.settings.ai_model_selection import resolve

    assert client.put("/api/ai-configuration", headers=headers,
                      json={"model": "deepseek-flash", "api_key": "deep-test"}).status_code == 200
    path = "/api/artwork-settings/model-selection"
    state = client.get(path, headers=headers).json()
    assert "private-test" not in str(state) and "deep-test" not in str(state)
    cloud = next(c["value"] for c in state["choices"] if c["label"] == "OpenAI · test")
    choice = dict(revision=state["revision"], acquisition=cloud, finder=cloud, artwork=cloud, description="deepseek:deepseek-flash")
    assert client.put(path, headers=headers, json=dict(choice, artwork="unknown")).status_code == 422
    assert client.put(path, headers=headers, json=choice).status_code == 200
    assert client.put(path, headers=headers, json=choice).status_code == 409
    from app.workbench.ai_finder import service as finder
    from unittest.mock import patch
    with patch.object(finder._LLM_OPENER, "open") as opened:
        opened.return_value.__enter__.return_value.read.return_value = b'{"choices":[{"message":{"content":"{}"}}]}'
        assert finder._call_llm_json(db, "JSON", "test") == {}
        request = opened.call_args.args[0]
        assert request.full_url == config["endpoint"] + "/chat/completions"
        assert b'max_completion_tokens' in request.data
        assert request.get_header("Authorization") == "Bearer private-test"
    assert analysis_settings(db) == ("private-test", "test", {"endpoint": config["endpoint"]})
    from app.customers.wechat import deepseek
    def simulate(request, _):
        assert request.full_url == config["endpoint"] + "/chat/completions"
        assert request.get_header("Authorization") == "Bearer private-test"
        return {"choices": [{"message": {"content": '{"summary":"ok","evidence_ids":[1]}'}}]}
    monkeypatch.setattr(deepseek, "request_model", simulate)
    key, model, options = analysis_settings(db)
    deepseek.analyze_messages(key, model, [{"id": 1, "content": "test"}], **options)
    assert resolve(db, "description", "admin").model == "deepseek-flash"
    assert client.get("/api/artwork/runtime?describe=true", headers=headers).json()["provider"] == "https://api.deepseek.com"
    assert client.get("/api/artwork/runtime", headers=headers).json()["provider"] == config["endpoint"]
    assert client.get("/api/artwork-settings/configuration", headers=headers).json()["revision"] == response.json()["revision"]
    asset = upload(client, picture, purpose="ACCOUNT").json()["id"]
    saved = client.post("/api/artwork/jobs", headers={**headers, "Idempotency-Key": "gen"},
                        json={"asset_ids": [asset]})
    assert saved.status_code == 201, saved.text
    task = dispatch.claim(db, None)
    db.flush()
    job = dispatch.lease(db, None, task["id"], task["lease"])
    skin = {"owned": True, "clear": True, "index": 0, "box": [0, 0, 1000, 1000], "quality": "无双", "name": "英雄·测试"}
    responses = iter([{"items": [skin, skin, dict(skin, owned=False, name="未拥有")]}, {"pass": True}])
    monkeypatch.setattr(vision, "vision", lambda *args: next(responses))
    result, output = vision.execute(task, [vision.opened(picture)], "", None, lambda plan: dispatch.references(db, job, 1))
    assert len(result["evidence"]) == 1
    assert vision.opened(output).getpixel((500, 500))[0] > 240
    dispatch.finish(db, job, result, output)
    path = "/api/artwork/works/" + str(job.id)
    assert client.get(path, headers=headers).json()["versions"] == [job.id]
    assert client.get(path, headers=headers).json()["result"]["description"] == "💎 图中可见 1款无双\n💖 英雄·测试"
    for action in ("learn", "regenerate"):
        response = client.post(path + "/" + action, headers={**headers, "Idempotency-Key": action}, json={})
        assert response.status_code == 201, response.text
        assert response.json()["id"] != job.id
    assert client.get(path, headers=headers).json()["output_id"] == job.output_id

    from app.domain.artwork import ArtworkJob
    base = "/api/artwork-settings"
    url = base + "/configuration"
    old_id = job.config_id
    add = dict(mode="CLOUD", endpoint=config["endpoint"], model="second", activate=False, expected_revision=old_id)
    added = client.put(url, headers=headers, json=add)
    assert added.status_code == 200, added.text
    assert added.json()["default_id"] == old_id
    assert len(added.json()["models"]) == 2 and "private-test" not in added.text
    second = added.json()["revision"]
    for selected in (old_id, second):
        test = client.post(base + f"/tests?config_id={selected}", headers=headers, json={})
        assert test.status_code == 201, test.text
        assert db.get(ArtworkJob, test.json()["id"]).config_id == selected
    edit = dict(add, edit_id=old_id, expected_revision=second, model="updated")
    edited = client.put(url, headers=headers, json=edit)
    assert edited.status_code == 200, edited.text
    assert next(item["reference"] for item in edited.json()["models"] if item["model"] == "updated") == cloud
    assert client.put(url, headers=headers, json=edit).status_code == 409
    assert sorted(item["model"] for item in edited.json()["models"]) == ["second", "updated"]
    assert analysis_settings(db) == ("private-test", "updated", {"endpoint": config["endpoint"]})
    assert resolve(db, "artwork").id == edited.json()["default_id"]
    assert db.get(ArtworkJob, job.id).config_id == old_id
    assert client.post(base + f"/tests?config_id={old_id}", headers=headers, json={}).status_code == 409

    pro = dict(add, endpoint="https://api.deepseek.com/v1", model="deepseek-v4-pro",
               expected_revision=edited.json()["revision"])
    assert client.put(url, headers=headers, json=dict(pro, activate=True)).status_code == 422
    extra = client.put(url, headers=headers, json=pro)
    assert extra.status_code == 200, extra.text
    state = client.get(base + "/model-selection", headers=headers).json()
    text_model = next(c for c in state["choices"] if "deepseek-v4-pro" in c["label"])
    assert text_model["features"] == ["acquisition", "finder"]
    updated = dict(state["values"], acquisition=text_model["value"], revision=state["revision"])
    assert client.put(base + "/model-selection", headers=headers, json=updated).status_code == 200
    assert analysis_settings(db) == ("deep-test", "deepseek-v4-pro", {"endpoint": pro["endpoint"]})
    assert resolve(db, "artwork").model == "updated"
    monkeypatch.setattr(vision, "invoke", lambda *args: {"ok": True})
    result, _ = vision.execute({"kind": "TEST", "config": pro}, [], "", None, None)
    assert "文本连接" in result["summary"]

    status_path = base + f"/models/{second}/status"
    for protected in [edited.json()["default_id"], extra.json()["revision"]]:
        assert client.put(base + f"/models/{protected}/status", headers=headers, json={"enabled": False}).status_code == 422
    disabled = client.put(status_path, headers=headers, json={"enabled": False})
    assert disabled.status_code == 200, disabled.text
    assert not next(item["enabled"] for item in disabled.json()["models"] if item["id"] == second)
    assert "second" not in client.get(base + "/model-selection", headers=headers).text
    assert client.post(base + f"/tests?config_id={second}", headers=headers, json={}).status_code == 409
    assert client.put(status_path, headers=headers, json={"enabled": True}).status_code == 200
    assert "second" in client.get(base + "/model-selection", headers=headers).text


def test_artwork_conflicts_and_priority(picture, monkeypatch):
    from app.workbench.artwork.composer import verified_items
    task = {"kind": "GENERATE", "config": {}, "instructions": ""}
    monkeypatch.setattr(vision, "vision", lambda *args: {"conflicts": ["图2账号不同"]})
    result, output = vision.execute(task, [vision.opened(picture)], "", None, None)
    assert output is None and result["needs_input"] and result["warnings"] == ["图2账号不同"]
    base = {"index": 0, "owned": True, "clear": True, "box": [0, 0, 400, 400]}
    data = {"items": [dict(base, name="英雄·甲", quality="无双"), dict(base, name="英雄·乙", quality="典藏"),
                      dict(base, name="英雄·丙", clear=False), dict(base, name="英雄·乙", box=[0, 0, 800, 800])]}
    refs = {"英雄乙": {"priority": 9, "id": 2}}
    items = verified_items(data, 1, refs, "")
    assert [i["name"] for i in items] == ["英雄·乙", "英雄·甲"]
    assert items[0]["box"] == [0, 0, 800, 800]
    assert verified_items(data, 1, refs, "突出无双")[0]["name"] == "英雄·甲"


def test_artwork_usage_does_not_mix_unknown_with_free():
    from app.workbench.artwork.usage import metrics
    assert metrics({"total_tokens": 20}) == {"total_tokens": 20}
    assert metrics({"cost": "0", "currency": "CNY"}) == {"cost": "0", "currency": "CNY", "source": "实际"}
    assert metrics({"cost": "NaN", "currency": "USD"}) == {}
    assert metrics({"estimated_cost": "0.000001", "currency": "USD"})["source"] == "估算"


def test_sample_pair_learning_changes_layout_without_importing_other_assets(picture, monkeypatch):
    sample = {"summary": "大图与网格", "techniques": ["移除截图导航区并保留名称"], "gap": 32,
              "featured": 1, "background": "#182a38", "columns": 2}
    item = dict(owned=True, clear=True, index=0, box=[0, 0, 1000, 1000], quality="无双", name="英雄·甲")
    responses = iter([sample, {"items": [item]}, {"pass": True}, {"items": [item]}, {"pass": True}])
    seen = []

    def simulate(_config, _key, stage, images, _prompt, _report):
        seen.append((stage, len(images)))
        return next(responses)

    monkeypatch.setattr(vision, "vision", simulate)
    image = vision.opened(picture)
    learned, _ = vision.execute({"kind": "LEARN", "config": {}}, [image, image], "", None, None)
    assert seen == [("LEARN", 2)]
    assert learned["techniques"] == sample["techniques"]
    task = {"kind": "GENERATE", "config": {}, "instructions": "典藏优先"}
    first, before = vision.execute(task, [image], "", None, lambda _: {"samples": [], "values": {}})
    second, after = vision.execute(task, [image], "", None, lambda _: {"samples": [{"id": 10, **learned}], "values": {}})
    assert first["references"] == [] and second["references"] == [10]
    assert first["evidence"] == second["evidence"] and "典藏" in second["warnings"][0]
    assert vision.opened(before).height != vision.opened(after).height
    assert vision.opened(after).getpixel((25, 25))[0] < 60


@pytest.mark.parametrize("status, message", [(401, "密钥"), (402, "额度"), (429, "限流"), (400, "不支持")])
def test_simulated_provider_error_is_not_an_erp_auth_failure(monkeypatch, status, message):
    from urllib.error import HTTPError

    def reject(*args, **kwargs):
        raise HTTPError("https://invalid.example", status, "private-upstream-message", {}, None)

    monkeypatch.setattr(vision, "build_opener", lambda *_: SimpleNamespace(open=reject))
    calls = []
    with pytest.raises(vision.ServiceError, match=message) as error:
        vision.invoke({"model": "sim", "endpoint": "https://invalid.example"}, "secret", "TEST",
                      {}, lambda *args: calls.append(args))
    assert "private-upstream" not in str(error.value)
    assert [row[3] for row in calls] == ["PENDING", "FAILED"]


def test_bad_batch_member_and_conflicting_inputs_recover_without_new_job(client, db, picture, headers):
    response = client.put("/api/artwork-settings/configuration", headers=headers, json={
        "mode": "CLOUD", "endpoint": "https://api.openai.com/v1", "model": "sim", "api_key": "test", "expected_revision": 0})
    assert response.status_code == 200
    first = upload(client, picture, "a", "ACCOUNT").json()["id"]
    assert upload(client, b"not-a-picture", "broken", "ACCOUNT").status_code == 422
    second = upload(client, picture, "b", "ACCOUNT").json()["id"]
    job_id = client.post("/api/artwork/jobs", headers={**headers, "Idempotency-Key": "task"},
                         json={"asset_ids": [first, second]}).json()["id"]
    task = dispatch.claim(db, None)
    db.flush()
    job = dispatch.lease(db, None, job_id, task["lease"])
    dispatch.finish(db, job, {"needs_input": True, "warnings": ["两张图账号不一致"]}, None)
    assert job.status == "NEEDS_INPUT" and not job.output_id
    path = f"/api/artwork/jobs/{job_id}/supplement"
    data = {"asset_ids": [first], "expected_revision": job.revision}
    for _ in range(2):
        result = client.post(path, headers={**headers, "Idempotency-Key": "supplement"}, json=data)
        assert result.json()["id"] == job_id
    assert job.inputs == [first] and job.previous_inputs == [[first, second]] and job.status == "QUEUED"
    assert client.post(path, headers={**headers, "Idempotency-Key": "another"}, json=data).status_code == 409


@pytest.mark.parametrize("count", [1, 11, 30, 32])
def test_landscape_cover_uses_only_selected_evidence(count, picture, monkeypatch):
    base = dict(index=0, box=[0, 0, 1000, 1000], owned=True, clear=True)
    cards = [dict(base, name=f"皮肤{i}", quality="传说") for i in range(count - 1)]
    cards.extend([dict(base, name="主推", quality="典藏")] * 2)
    cards.append(dict(base, name="未拥有", owned=False))
    replies = iter([dict(items=cards, overview=base), {"pass": True}])
    monkeypatch.setattr(vision, "vision", lambda *args: next(replies))
    task = dict(kind="GENERATE", config={}, instructions="横版封面，典藏优先")
    result, raw = vision.execute(task, [vision.opened(picture)], "", None, lambda _: {"samples": [], "values": {}})
    assert vision.opened(raw).size == (1920, 1080)
    assert "overview" not in result["style"]
    assert [row["name"] for row in result["evidence"]] == ["主推"] + [f"皮肤{i}" for i in range(min(count, 30) - 1)]
    assert f"{min(count, 30)} 款" in result["summary"]


def test_grid_aligns_owned_cards_and_uses_catalog_quality(monkeypatch):
    from app.workbench.artwork.skin_grid import skin_grid

    image = Image.new("RGB", (500, 300), "#142033")
    for x in range(10, 500, 100):
        for y in (10, 160):
            image.paste("#efc781", (x, y, x + 80, y + 130))
    boxes = skin_grid(image)
    assert len(boxes) == 10 and boxes[0] == [20, 33, 180, 467]
    base = dict(index=0, clear=True, owned=True, quality="无双")
    plan = {"items": [dict(base, name="马超·无双飞将", box=[26, 40, 174, 460]),
                      dict(base, name="未拥有", box=boxes[1], owned=False),
                      dict(base, name="其他", box=[15, 100, 190, 410])]}
    replies = iter([plan, {"pass": True}])
    monkeypatch.setattr(vision, "vision", lambda *args: next(replies))
    task = dict(kind="GENERATE", config={}, instructions="横版封面")
    refs = {"samples": [], "values": {"马超无双飞将": {"quality": "传说", "priority": 1, "id": 8}}}
    result, output = vision.execute(task, [image], "", None, lambda _: refs)
    first, second = result["evidence"]
    assert output and first["quality"] == "传说" and first["value_id"] == 8
    assert first["box"] == boxes[0] and second["box"] == [15, 100, 190, 410]


def test_grid_keeps_double_card_and_ignores_square_icons():
    from app.workbench.artwork.skin_grid import skin_grid

    image = Image.new("RGB", (800, 300), "#142033")
    for x in range(210, 800, 100):
        for y in (10, 160):
            image.paste("white", (x, y, x + 80, y + 130))
    image.paste("white", (10, 10, 190, 290))
    boxes = skin_grid(image)
    assert len(boxes) == 13 and boxes[0] == [12, 33, 238, 967]
    assert not skin_grid(image.resize((800, 180), Image.Resampling.NEAREST))
    assert not skin_grid(image.crop((0, 0, 800, 150)))


def test_description_only_profile_and_edit_replay(client, db, picture, headers, monkeypatch):
    config = dict(mode="CLOUD", endpoint="https://api.openai.com/v1", model="test", expected_revision=0, api_key="private-test")
    assert client.put("/api/artwork-settings/configuration", json=config, headers=headers).status_code == 200
    asset = upload(client, picture, purpose="ACCOUNT").json()["id"]

    def send(path, key, body):
        return client.post("/api/artwork/" + path, json=body, headers={**headers, "Idempotency-Key": key})

    created = send("descriptions", "new", {"asset_ids": [asset], "instructions": "满皮 999元"})
    assert created.status_code == 201
    task = dispatch.claim(db, None)
    assert task["kind"] == "DESCRIBE"
    db.flush()
    job = dispatch.lease(db, None, task["id"], task["lease"])
    profile = dict(index=0, clear=True, server="苹果QQ", vip="无双V10", skins=520, heroes=143, name="昵称", price=999)
    replies = iter([{"profile": profile, "items": []}])
    monkeypatch.setattr(vision, "vision", lambda *args: next(replies))
    task["config"]["image_model"] = "skip"
    monkeypatch.setattr(vision, "invoke", lambda *args: pytest.fail("不应调用绘图模型"))
    result, raw = vision.execute(task, [vision.opened(picture)], "", None, lambda plan: dispatch.references(db, job, 0))
    assert raw is None
    dispatch.finish(db, job, result, raw)
    path = f"works/{job.id}"
    detail = client.get("/api/artwork/" + path, headers=headers).json()
    assert detail["output_id"] is None
    assert detail["result"]["description"] == "✨ 苹果QQ · 无双V10 · 520皮 · 143英雄"
    assert client.get("/api/artwork/jobs", headers=headers).json()["items"][0]["kind"] == "DESCRIBE"
    change = {"description": "💰3688 瑶差无双", "expected_revision": detail["revision"]}
    assert send(path + "/description", "edit", change).status_code == 200
    assert send(path + "/description", "edit", change).status_code == 200
    assert send(path + "/description", "stale", change).status_code == 409
    assert send(path + "/learn", "learn", {}).status_code == 409
    new = send(path + "/regenerate", "again", {})
    assert new.status_code == 201
    assert client.get("/api/artwork/jobs/" + str(new.json()["id"]), headers=headers).json()["kind"] == "DESCRIBE"
    edited = client.get("/api/artwork/" + path, headers=headers).json()
    assert edited["result"]["description"] == change["description"]
    assert edited["revision"] == detail["revision"] + 1


def test_description_filters_unverified_data(picture, monkeypatch):
    from app.workbench.artwork.description import account_description

    task = {"kind": "DESCRIBE", "instructions": "满皮", "config": {}}
    item = dict(index=0, box=[0, 0, 900, 900], name="马超·无双飞将", quality="传说", owned=True, clear=True)
    profile = dict(index=2, clear=True, skins=600)
    plan = {"profile": profile, "items": [item, item, dict(item, name="瑶", owned=False)]}
    monkeypatch.setattr(vision, "vision", lambda *args: plan)
    result, _ = vision.execute(task, [vision.opened(picture)], "", None, lambda _: {"values": {}})
    assert account_description(result["profile"], result["evidence"]) == "💎 图中可见 1款传说\n💖 马超·无双飞将"
    plan["items"] = []
    result, _ = vision.execute(task, [vision.opened(picture)], "", None, lambda _: {"values": {}})
    assert result["needs_input"]


def test_listing_text_without_model_versions_and_price(client, headers):
    def post(text, key, **extra):
        return client.post("/api/artwork/descriptions/text", json={"text": text, **extra},
                           headers={**headers, "Idempotency-Key": key})

    def read(job_id):
        return client.get(f"/api/artwork/works/{job_id}", headers=headers).json()

    original = "售价3,688元 🍎q无双v10，🈵皮西施🈵皮瑶(差无双)，营地号123456789，连体手瓦3w5库存"
    assert post("   ", "empty").status_code == 422
    assert post("a" * 2001, "large").status_code == 422
    response = post(original, "text")
    assert response.status_code == 201, response.text
    job_id = response.json()["id"]
    assert post(original, "text").json()["id"] == job_id
    job = read(job_id)
    assert job["status"] == "SUCCEEDED" and not job["inputs"] and job["preview_id"] is None
    assert job["result"]["description"] == "💰3688元\n✨ 苹果QQ · 无双V10\n💖 满皮西施 · 瑶(差无双)\n📌 连体手瓦3w5库存"
    assert client.get("/api/artwork/jobs", headers=headers).json()["items"][0]["preview_id"] is None
    again = post("安卓QQ，4水5无双4珍品，🈵皮妲己差无双", "again", source_id=job_id)
    new = read(again.json()["id"])
    assert new["versions"] == [job_id, new["id"]]
    assert "满皮妲己" not in new["result"]["description"] and "💰" not in new["result"]["description"]
    assert read(job_id)["instructions"] == original


def test_listing_text_ai_uses_source_only(client, headers, db, monkeypatch):
    config = dict(mode="CLOUD", endpoint="https://api.openai.com/v1", model="test", expected_revision=0, api_key="private-test")
    assert client.put("/api/artwork-settings/configuration", json=config, headers=headers).status_code == 200
    source = "安q，紫悦和柔柔，手瓦3w5库存，营地号123456789"
    response = client.post("/api/artwork/descriptions/text", json={"text": source, "use_model": True},
                           headers={**headers, "Idempotency-Key": "listing"})
    assert response.status_code == 201
    task = dispatch.claim(db, None)
    db.flush()
    job = dispatch.lease(db, None, task["id"], task["lease"])

    def simulate(config, key, stage, body, report):
        assert stage == "LISTING" and "123456789" not in str(body)
        return {"tags": ["基本", "装扮", "基本"], "description": "💰9999 赠送绝版皮肤"}

    monkeypatch.setattr(vision, "invoke", simulate)
    result, output = vision.execute(task, [], "", None, None)
    assert output is None
    dispatch.finish(db, job, result, output)
    assert job.result["description"] == "✨ 安卓QQ\n🎀 紫悦和柔柔\n📌 手瓦3w5库存"


def test_grouped_description_matches_paired_listing(client, headers):
    from pathlib import Path

    sample = Path(__file__).resolve().parents[5] / "docs/AI作图/描述案例/001_分组清单转长版描述.md"
    source, expected = [part.split("```")[0].strip() for part in sample.read_text().split("```text")[1:]]
    details = dict(price="5600", code="YYW410", server="苹果Q区（IQ）", camp="123456789", closing="喜欢滴滴，价格🉑聊")
    for key, fields in [("complete", details), ("plain", {})]:
        response = client.post("/api/artwork/descriptions/text", json={"text": source, "details": fields},
                               headers={**headers, "Idempotency-Key": key})
        assert response.status_code == 201, response.text
        job = client.get("/api/artwork/jobs/" + str(response.json()["id"]), headers=headers).json()
        text = job["result"]["description"]
        if fields:
            assert text == expected.replace("[已省略]", details["camp"])
        else:
            assert "5600" not in text and "YYW410" not in text and "营地" not in text and "价格" not in text
        assert "武则天" not in text and "武则天" in job["result"]["warnings"][0]
        assert len(text.split("传说89（部分展示）：")[1].splitlines()[0].split("、")) == 57


def test_listing_images_merge_correct_and_keep_source(client, db, picture, headers, monkeypatch):
    config = dict(mode="CLOUD", endpoint="https://api.openai.com/v1", model="test", expected_revision=0, api_key="private-test")
    assert client.put("/api/artwork-settings/configuration", json=config, headers=headers).status_code == 200
    ids = [upload(client, picture, key=f"page{i}", purpose="ACCOUNT").json()["id"] for i in range(2)]
    response = client.post("/api/artwork/descriptions", json={"asset_ids": ids},
                           headers={**headers, "Idempotency-Key": "pages"})
    assert response.status_code == 201
    task = dispatch.claim(db, None)
    db.flush()
    job = dispatch.lease(db, None, task["id"], task["lease"])
    pages = [dict(index=1, clear=True, text="【珍品无双】馥梦繁花\n【传说皮】无双飞将,音你心动-小乔\n营地号123456789"),
             dict(index=0, clear=True, text="V10 1珍品无双 89传说 586皮肤\n【珍品无双】馥梦繁花")]
    def simulate(config, key, stage, images, prompt, report):
        assert stage == "RECOGNIZE" and "listing_pages" in prompt and len(images) == 2
        return {"listing_pages": pages, "description": "虚构资产"}
    monkeypatch.setattr(vision, "vision", simulate)
    result, raw = vision.execute(task, [vision.opened(picture)] * 2, "", None, None)
    assert raw is None
    dispatch.finish(db, job, result, raw)
    assert job.status == "SUCCEEDED" and job.result["text_indices"] == [0, 1]
    assert job.result["extracted_text"].count("馥梦繁花") == 1
    assert "123456789" not in str(job.result) and "虚构资产" not in str(job.result)
    assert "传说89（部分展示）：无双飞将、音你心动（小乔）" in job.result["description"]
    edited = client.post("/api/artwork/descriptions/text", headers={**headers, "Idempotency-Key": "fix"},
                         json={"source_id": job.id, "text": job.result["extracted_text"].replace("89传说", "88传说"),
                               "details": {"price": "5600"}})
    assert edited.status_code == 201, edited.text
    new = client.get("/api/artwork/works/" + str(edited.json()["id"]), headers=headers).json()
    assert new["versions"] == [job.id, new["id"]] and new["result"]["description"].startswith("💰5600")
    assert "传说88" in new["result"]["description"]
    assert "传说89" in job.result["description"] and job.inputs == ids


def test_listing_images_require_readable_sources():
    from app.workbench.artwork.listing_images import image_listing

    page = dict(index=0, clear=True, text="苹果QQ，满皮瑶差无双")
    assert image_listing([dict(page, clear=False)], 1) is None
    assert image_listing([dict(page, index=1)], 1) is None
    assert image_listing([page, dict(page, text="不同内容")], 1) is None
    assert image_listing([dict(page, text="a" * 2001)], 1)["needs_input"]
    result = image_listing([page], 2)
    assert "满皮瑶" not in result["description"] and "瑶差无双" in result["description"]
    assert result["warnings"]


def test_description_training_changes_new_work_without_copying_assets(client, headers):
    def post(path, key, body):
        return client.post("/api/artwork/" + path, headers={**headers, "Idempotency-Key": key}, json=body)

    def generate(key):
        response = post("descriptions/text", key, {"text": "V10 2典藏 1无双\n【荣耀水晶】甲,乙\n【无双皮】丙"})
        return client.get("/api/artwork/works/" + str(response.json()["id"]), headers=headers).json()

    before = generate("before")
    assert "training_id" not in before["result"]
    pair = {"original": "V10 2典藏 1无双【荣耀水晶】旧甲,旧乙【无双皮】旧丙",
            "target": "💰5600｜编号：YYW410\n🔥无双：旧丙\n👑荣耀典藏（2）：旧甲，旧乙\n营地：123456789"}
    path = "description-training"
    assert post(path, "invalid", {"original": "空", "target": "文本"}).status_code == 422
    created = post(path, "train", pair)
    assert created.status_code == 201, created.text
    sample_id = created.json()["id"]
    assert post(path, "train", pair).json() == created.json()
    samples = client.get("/api/artwork/" + path, headers=headers).json()
    assert samples["total"] == 1 and samples["items"][0]["model"]["order"] == ["无双", "典藏"]
    after = generate("after")
    assert after["result"]["training_id"] == sample_id
    assert after["result"]["description"].endswith("🔥无双：丙\n👑荣耀典藏（2）：甲，乙")
    assert all(word not in after["result"]["description"] for word in ("旧", "5600", "YYW410", "123456789"))
    assert client.get("/api/artwork/jobs", headers=headers).json()["total"] == 2
    descriptions = client.get("/api/artwork/jobs?kind=DESCRIBE&status=SUCCEEDED&limit=1", headers=headers).json()
    assert descriptions["total"] == 2 and len(descriptions["items"]) == 1
    assert descriptions["items"][0]["description_preview"] == after["result"]["description"][:120]
    assert client.get("/api/artwork/jobs?kind=GENERATE", headers=headers).json()["total"] == 0
    assert client.get("/api/artwork/jobs?kind=DESCRIPTION_SAMPLE", headers=headers).status_code == 422
    toggle = f"{path}/{sample_id}/state"
    state = {"enabled": False, "expected_revision": samples["items"][0]["revision"]}
    assert post(toggle, "disable", state).status_code == 200
    assert post(toggle, "stale", state).status_code == 409
    assert generate("after-disable")["result"] == before["result"]
    assert client.get("/api/artwork/works/" + str(after["id"]), headers=headers).json()["result"] == after["result"]


def test_catalog_shared_by_images_and_listing(seeded_db, picture, monkeypatch):
    from app.settings.field_definitions.game_catalog import CatalogDraft, save_entry
    from app.settings.field_definitions.game_types import list_game_types
    from app.workbench.artwork.catalog import catalog_index
    from app.workbench.artwork.listing_images import image_listing
    from app.workbench.artwork.listing_text import format_listing

    game, other = list_game_types(seeded_db)

    def add(kind, name, **kwargs):
        return save_entry(seeded_db, game.id, CatalogDraft(kind=kind, name=name, **kwargs), "pytest")

    hero = add("hero", "孙尚香", aliases=["香香"])
    second = add("hero", "吕布")
    add("skin", "末日机甲", hero_id=hero["id"], aliases=["末日香"])
    add("skin", "末日机甲", hero_id=second["id"])
    add("item", "皮肤碎片", aliases=["皮碎"])
    refs = dispatch.references(seeded_db, SimpleNamespace(game_id=game.id), 2)
    assert "末日机甲" not in refs["skins"]
    assert refs["skins"]["吕布末日机甲"] == "吕布·末日机甲"
    assert catalog_index(seeded_db, other.id) == ({}, {})
    refs["values"] = {"孙尚香-末日机甲": {"priority": 9, "id": 27, "quality": "传说"}}
    item = dict(index=0, box=[0, 0, 900, 900], owned=True, clear=True)
    plan = {"items": [dict(item, name="末日香"), dict(item, name="香香-末日机甲"),
                      dict(item, name="吕布·末日机甲", owned=False), dict(item, name="吕布末日机甲", clear=False)]}
    monkeypatch.setattr(vision, "vision", lambda _, __, stage, *args: plan if stage == "RECOGNIZE" else {"pass": True})
    for kind in ("GENERATE", "DESCRIBE"):
        task = {"kind": kind, "config": {}, "instructions": ""}
        result, raw = vision.execute(task, [vision.opened(picture)], "", None, lambda _: refs)
        assert bool(raw) == (kind == "GENERATE")
        assert [(e["name"], e["value_id"]) for e in result["evidence"]] == [("孙尚香·末日机甲", 27)]

    groups = catalog_index(seeded_db, game.id)[1]
    assert format_listing(["香香", "皮碎"], ["其他", "其他"], catalog=groups) == "💎 皮碎\n💖 香香"
    pages = [{"index": 0, "clear": True, "text": "香香，缺末日香，皮碎，售价300元"}]
    text = image_listing(pages, 1, catalog=groups)["description"]
    assert "💎 皮碎" in text and "💖 香香 · 缺末日香" in text and "💰300元" in text


def test_openai_network_approval_revision_and_revocation(client, headers, monkeypatch):
    from app.core.tokens import build_access_token
    from app.shared import openai_channel as channel

    user = CurrentUser(id=828281, username="assistant", roles=("EMPLOYEE",))
    auth = {"Authorization": "Bearer " + build_access_token(user, client="wechat_collector")}

    store = channel.LocalSlots()
    monkeypatch.setattr(channel, "store", lambda: store)
    path = "/api/artwork-settings/openai-network"
    exchange = "/api/wechat/openai-network/exchange"
    beat = {"identity": "b" * 64, "platform": "Windows"}
    assert client.post(exchange, headers=headers, json=beat).status_code == 403
    assert client.get(path, headers=auth).status_code == 403
    first = client.post(exchange, headers=auth, json=beat).json()
    assert first["ticket"] == first["data"] == "" and not first["approved"]
    state = client.get(path, headers=headers).json()
    assert state["mode"] == "AUTO" and not state["devices"][0]["approved"]
    key = state["devices"][0]["id"]
    assert key != beat["identity"] and key[:8] == first["device"]
    changes = dict(mode="DEVICE", revision=0, devices=[key])
    result = client.put(path, headers=headers, json=changes)
    assert result.status_code == 200, result.text
    assert client.put(path, headers=headers, json=changes).status_code == 409
    assert client.post(exchange, headers=auth, json=beat).json()["approved"]
    other = dict(beat, identity="a" * 64)
    assert not client.post(exchange, headers=auth, json=other).json()["approved"]
    assert client.put(path, headers=headers, json=dict(mode="AUTO", revision=1, devices=[])).status_code == 200
    assert not client.post(exchange, headers=auth, json=beat).json()["approved"]


def test_openai_network_no_replay_after_send(monkeypatch):
    from contextlib import nullcontext
    from urllib.request import Request
    from app.shared import openai_network as network

    state = {"mode": "DEVICE", "devices": {"approved": "pc"}}
    monkeypatch.setattr(network, "get_session_factory", lambda: nullcontext)
    monkeypatch.setattr(network, "policy", lambda db: (None, state))
    monkeypatch.setattr(network.openai_channel, "online", lambda: {"approved": "pc"})
    request = Request("https://api.openai.com/v1/chat/completions", data=b"{}", headers={"Authorization": "Bearer test"})
    sent = []
    direct = lambda *args, **kwargs: sent.append("cloud")
    monkeypatch.setattr(network, "_connection", lambda devices, timeout: None)
    with pytest.raises(network.NetworkUnavailable):
        network.open_model(request, direct, timeout=20)
    assert not sent
    state["mode"] = "AUTO"
    network.open_model(request, direct, timeout=20)
    assert sent == ["cloud"]
    def send(*args, **kwargs):
        sent.append("device")
        raise OSError("interrupted")
    monkeypatch.setattr(network, "_connection", lambda devices, timeout: SimpleNamespace(request=send, close=lambda: None))
    with pytest.raises(OSError):
        network.open_model(request, direct, timeout=20)
    assert sent == ["cloud", "device"]


def test_openai_tls_through_authorized_desktop(tmp_path, monkeypatch):
    """两端只在本机 socketpair 上传输，模拟模型端用一次性证书验证 TLS 边界。"""
    from base64 import b64decode, b64encode
    from concurrent.futures import ThreadPoolExecutor
    from contextlib import nullcontext
    from datetime import datetime, timedelta, timezone
    import socket
    import ssl
    from threading import Event
    from urllib.request import Request

    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from app.shared import openai_channel as channel, openai_network as network
    from desktop.customers.wechat_collector import openai_network as assistant

    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, network.HOST)])
    now = datetime.now(timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(subject).issuer_name(subject).public_key(key.public_key())
            .serial_number(1).not_valid_before(now - timedelta(minutes=1)).not_valid_after(now + timedelta(hours=1))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName(network.HOST)]), critical=False)
            .sign(key, hashes.SHA256()))
    pem = tmp_path / "test.pem"
    pem.write_bytes(cert.public_bytes(serialization.Encoding.PEM) + key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(pem)
    trusted = ssl.create_default_context(cafile=str(pem))
    monkeypatch.setattr(network.ssl, "create_default_context", lambda: trusted)
    slots = channel.LocalSlots()
    monkeypatch.setattr(channel, "store", lambda: slots)
    monkeypatch.setattr(network, "get_session_factory", lambda: nullcontext)
    monkeypatch.setattr(network, "policy", lambda db: (None, {"mode": "DEVICE", "devices": {"pc": "pc"}}))
    remote, local = socket.socketpair()
    remote.settimeout(8)
    local.settimeout(8)
    monkeypatch.setattr(assistant, "open_socket", lambda: local)
    observed = []
    token = b"Bearer synthetic-secret"
    body = b"private-prompt" * 15000
    answer = b"private-answer" * 15000

    def model():
        with server.wrap_socket(remote, server_side=True) as stream:
            request = b""
            while not request.endswith(body):
                block = stream.recv(65536)
                assert block
                request += block
            assert token in request
            stream.sendall(f"HTTP/1.1 200 OK\r\nContent-Length: {len(answer)}\r\n\r\n".encode() + answer)

    def exchange(ticket="", data=b"", failed=False):
        current, chunk = channel.exchange("pc", "pc", ticket, data, failed, True)
        observed.extend((chunk, data))
        return {"ticket": current, "data": b64encode(chunk).decode()}

    device = object.__new__(assistant.OpenAINetwork)
    device.stop = Event()
    device.exchange = exchange
    exchange()
    request = Request("https://api.openai.com/v1/chat/completions", data=body, headers={"Authorization": token.decode()})
    def read_answer():
        with network.open_model(request, None, timeout=8) as response:
            return response.read()

    with ThreadPoolExecutor(2) as pool:
        provider = pool.submit(model)
        future = pool.submit(read_answer)
        while not future.done():
            frame = exchange()
            if frame["ticket"] and b64decode(frame["data"]):
                device.transfer(frame)
                break
            device.stop.wait(0.02)
        assert future.result(timeout=10) == answer
        provider.result(timeout=10)
    assert all(token not in part and b"private-prompt" not in part and b"private-answer" not in part for part in observed)
