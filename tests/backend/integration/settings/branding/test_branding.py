"""BRAND-01 登录前和多工作室共用的系统名称及 Logo，仅管理员可以修改。"""
from base64 import b64encode
from hashlib import sha256
from io import BytesIO

from PIL import Image
from sqlalchemy import select

from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.foundation import AuditLog
from app.domain.options import OptionSet

URL = "/api/settings/branding"
DEFAULT = {"name": "宜游轩 ERP", "logo": None}


def _image(fmt="PNG", color="blue"):
    buffer = BytesIO()
    Image.new("RGB", (24, 12), color).save(buffer, fmt)
    return b64encode(buffer.getvalue()).decode("ascii")


def test_branding_public_read_and_admin_only_write(client, headers, viewer_headers):
    """仅管理员可改全站名称，通用字典及欢迎语授权均不能代替管理员身份。"""
    initial = client.get(URL)
    assert initial.status_code == 200 and initial.json() == DEFAULT
    assert initial.headers["cache-control"] == "no-store"
    body = {"name": " 星海管理  ", "expected": DEFAULT}
    assert client.put(URL, json=body).status_code == 401
    grants = client.put("/api/roles/VIEWER", headers=headers, json={
        "name": "外观维护", "permissions": ["schedule.manage", "option-set.manage"],
    })
    assert grants.status_code == 200, grants.text
    assert client.put(URL, json=body, headers=viewer_headers).status_code == 403
    assert client.get(URL).json() == DEFAULT
    admin = CurrentUser.build(id=42, username="system_admin", roles=["ADMIN"])
    saved = client.put(URL, json=body, headers={"Authorization": "Bearer " + build_access_token(admin)})
    assert saved.status_code == 200, saved.text
    assert saved.json() == client.get(URL).json() == {"name": "星海管理", "logo": None}


def test_branding_logo_replace_rename_clear_and_version_conflict(client, headers, db):
    """改名保留原图，替换或清除后旧地址不可读取，过期草稿不得覆盖新配置。"""
    previous = DEFAULT
    for fmt, color in (("JPEG", "blue"), ("WEBP", "green"), ("PNG", "red")):
        payload = {"expected": previous, "name": "星海", "logo": _image(fmt, color)}
        saved = client.put(URL, headers=headers, json=payload)
        assert saved.status_code == 200, saved.text
        current = saved.json()
        if previous["logo"]:
            assert client.get(f"{URL}/logo/{previous['logo']}").status_code == 404
        previous = current
        path = f"{URL}/logo/{current['logo']}"
        image = client.get(path)
        assert image.status_code == 200 and image.headers["content-type"] == "image/png"
        assert image.headers["x-content-type-options"] == "nosniff"
        assert image.headers["cache-control"] == "no-store"
        assert current == client.get(URL).json() == {"name": "星海", "logo": sha256(image.content).hexdigest()}
        with Image.open(BytesIO(image.content)) as png:
            assert png.format == "PNG" and png.size == (512, 512)
            assert png.getbbox() == (0, 128, 512, 384)

    conflict = client.put(URL, headers=headers, json={**payload, "logo": None})
    assert conflict.status_code == 409 and conflict.json()["code"] == "VERSION_CONFLICT"
    renamed = client.put(URL, headers=headers, json={"expected": current, "name": "星舰"})
    assert renamed.json() == {**current, "name": "星舰"}
    assert client.get(path).content == image.content
    assert client.put(URL, headers=headers, json={**DEFAULT, "expected": renamed.json()}).json() == DEFAULT
    assert client.get(path).status_code == 404
    assert client.get(URL).json() == DEFAULT
    audits = db.scalars(select(AuditLog).where(AuditLog.entity_id == "SYSTEM_BRANDING").order_by(AuditLog.id)).all()
    assert len(audits) == 5
    assert audits[0].before_json == audits[-1].after_json == DEFAULT
    assert audits[-1].before_json == renamed.json()
    assert all(a.actor == "admin" and set(a.before_json) == set(a.after_json) == {"name", "logo"} for a in audits)


def test_branding_rejects_invalid_names_and_images_atomically(client, headers):
    """拒绝空值、控制字符、损坏、动画和超限图片，不更新名称或原图。"""
    saved = client.put(URL, headers=headers, json={"expected": DEFAULT, "name": "星海", "logo": _image()}).json()
    path = f"{URL}/logo/{saved['logo']}"
    for name in ("", "  ", "a\nb", "a\x00", "\t星海", "a\u202eb", "星" * 33):
        assert client.put(URL, headers=headers, json={"expected": saved, "name": name}).status_code == 422
    animated = BytesIO()
    Image.new("RGBA", (2, 2), "red").save(
        animated, "PNG", save_all=True, append_images=[Image.new("RGBA", (2, 2), "blue")],
    )
    for logo in ("", "invalid!", _image("GIF"), b64encode(animated.getvalue()).decode("ascii"),
                 b64encode(b"a" * (5 * 1024 * 1024 + 1)).decode("ascii")):
        response = client.put(URL, headers=headers, json={"expected": saved, "name": "新名称", "logo": logo})
        assert response.status_code == 422 and (not logo or logo not in response.text)
    assert client.get(URL).json() == saved
    assert client.get(path).status_code == 200


def test_branding_shared_across_teams_and_private_to_dedicated_api(client, headers, db):
    """首个工作室历史归属补录不得带走全站配置，切换工作室始终使用同一套名称和 Logo。"""
    codes = {"SYSTEM_BRANDING", "SYSTEM_BRANDING_LOGO"}
    for code in codes:
        assert client.post("/api/option-sets", headers=headers, json={"code": code, "label": "抢占"}).status_code == 422
    saved = client.put(URL, headers=headers, json={"expected": DEFAULT, "name": "星海", "logo": _image()}).json()
    assert not codes.intersection(item["code"] for item in client.get("/api/option-sets", headers=headers).json()["items"])
    for code in codes:
        path = "/api/option-sets/" + code
        assert client.get(path, headers=headers).status_code == 404
        assert client.put(path, headers=headers, json={"label": "修改"}).status_code == 422
        assert client.delete(path, headers=headers).status_code == 422
    legacy = "TEST_LEGACY_OPTION"
    assert client.post("/api/option-sets", headers=headers, json={"code": legacy, "label": "旧词典"}).status_code == 201
    for i in (1, 2):
        team = client.post("/api/teams", headers=headers, json={"name": f"工作室{i}"})
        assert team.status_code == 201, team.text
        selected = {**headers, "X-Team-Id": str(team.json()["id"])}
        assert client.get(URL).json() == saved
        # 同表的历史业务词典仍按原规则归入首个工作室。
        assert client.get(f"/api/option-sets/{legacy}", headers=selected).status_code == (200 if i == 1 else 404)
        updated = client.put(URL, headers=selected, json={"expected": saved, "name": f"星海{i}"})
        assert updated.status_code == 200, updated.text
        saved = updated.json()
        assert client.get(URL).json() == saved
        assert client.get(f"{URL}/logo/{saved['logo']}").status_code == 200
    table = OptionSet.__table__
    assert db.connection().scalars(select(table.c.team_id).where(table.c.code.in_(codes))).all() == [None, None]


def test_branding_manifest_tracks_name_and_current_logo(client, headers):
    """安装清单跟随名称和图片，清除 Logo 后不再引用旧图。"""
    path = URL + "/manifest.webmanifest"
    initial = client.get(path)
    assert initial.status_code == 200
    assert initial.headers["content-type"] == "application/manifest+json"
    assert initial.headers["cache-control"] == "no-store"
    assert initial.json()["name"] == DEFAULT["name"]
    assert initial.json()["icons"][0]["src"] == "/android-icon-192.png"
    saved = client.put(URL, headers=headers, json={"expected": DEFAULT, "name": "星河", "logo": _image()}).json()
    manifest = client.get(path).json()
    assert manifest["start_url"] == manifest["scope"] == "/"
    assert manifest["short_name"] == manifest["name"] == "星河"
    assert manifest["icons"] == [{"src": f"{URL}/logo/{saved['logo']}", "sizes": "512x512", "type": "image/png"}]
    cleared = client.put(URL, headers=headers, json={"expected": saved, "name": "<星河>", "logo": None})
    assert cleared.status_code == 200
    icon = client.get(path).json()["icons"][0]
    assert icon["src"].startswith("data:image/svg+xml,") and "<" not in icon["src"]
