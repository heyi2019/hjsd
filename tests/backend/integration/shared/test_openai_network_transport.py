"""OPENAI-01 跨模块模型请求的 TLS 加密和发送后禁止重放。"""
from types import SimpleNamespace

import pytest


def test_openai_network_no_replay_after_send(monkeypatch):
    from contextlib import nullcontext
    from urllib.request import Request
    from app.shared.ai import openai_network as network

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
    from app.shared.ai import openai_channel as channel, openai_network as network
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
