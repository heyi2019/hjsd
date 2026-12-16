"""OPENAI-01 管理员授权、助手凭证和设备撤销。"""
from app.core.security import CurrentUser


def test_openai_network_approval_revision_and_revocation(client, headers, monkeypatch):
    from app.core.tokens import build_access_token
    from app.shared.ai import openai_channel as channel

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
