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
    for action in ("learn", "regenerate"):
        response = client.post(path + "/" + action, headers={**headers, "Idempotency-Key": action}, json={})
        assert response.status_code == 201, response.text
        assert response.json()["id"] != job.id
    assert client.get(path, headers=headers).json()["output_id"] == job.output_id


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
