"""DEPLOY-01 镜像分层传输、损坏修复及完整离线包回读。"""
import gzip
import hashlib
import io
import json
import random
import runpy
import sys
import tarfile

import _repo
import pytest

SCRIPT = _repo.REPO_ROOT / "scripts/ops/release/image_layers.py"
LAYERS = runpy.run_path(str(SCRIPT))


def package(tmp_path, page):
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w") as archive:
        for name, data in [("browser", random.Random(1).randbytes(65536)), ("page", page)]:
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    bundle = tmp_path / "bundle.gz"
    sizes = LAYERS["pack"](raw, bundle)
    assert gzip.decompress(bundle.read_bytes()) == raw.getvalue()
    return bundle, sizes, hashlib.sha256(bundle.read_bytes()).hexdigest()


def transfer(tmp_path, args):
    command = [sys.executable, "-c", """
import runpy,sys
from pathlib import Path
stage = Path(sys.argv[2])
runpy.run_path(sys.argv[1])['receive'](stage, stage / 'cache', sys.stdin.buffer, sys.stdout)
""", str(SCRIPT), str(tmp_path)]
    sent = LAYERS["send"](command, *args)
    assert (tmp_path / "images.tar.gz").read_bytes() == args[0].read_bytes()
    return sent


def test_release_image_layers_cold_warm_and_changed_page(tmp_path, monkeypatch):
    # Exercise background compression with a real file, and compare the serial format.
    monkeypatch.setattr(LAYERS["os"], "cpu_count", lambda: 4)
    with (tmp_path / "raw.tar").open("w+b") as raw:
        with tarfile.open(fileobj=raw, mode="w") as archive:
            for i in range(3):
                info = tarfile.TarInfo(str(i))
                info.size = 8 * 1024 * 1024
                archive.addfile(info, io.BytesIO(bytes([i]) * info.size))
        parallel = tmp_path / "parallel.gz"
        serial = tmp_path / "serial.gz"
        sizes = LAYERS["pack"](raw, parallel)
        monkeypatch.setattr(LAYERS["os"], "cpu_count", lambda: 1)
        assert LAYERS["pack"](raw, serial) == sizes
        assert parallel.read_bytes() == serial.read_bytes()

    first = package(tmp_path, b"first")
    assert transfer(tmp_path, first) >= 65536
    assert transfer(tmp_path, first) == 0
    assert 0 < transfer(tmp_path, package(tmp_path, b"other")) < 1024
    assert 0 < transfer(tmp_path, package(tmp_path, b"first")) < 1024


def test_release_image_layers_repair_only_damaged_member(tmp_path):
    args = package(tmp_path, b"first")
    transfer(tmp_path, args)
    key, size = LAYERS["index"](*args)[1]
    cached = tmp_path / "cache" / key
    cached.write_bytes(b"x" * size)
    assert transfer(tmp_path, args) == size
    cached.unlink()
    assert transfer(tmp_path, args) == size


def test_release_image_layers_reject_invalid_index_and_digest(tmp_path):
    bundle, sizes, digest = package(tmp_path, b"page")
    with pytest.raises(ValueError, match="索引"):
        LAYERS["index"](bundle, sizes[:-1], digest)
    with pytest.raises(ValueError, match="校验"):
        LAYERS["index"](bundle, sizes, "0" * 64)


@pytest.mark.parametrize("payload", [b"", b"wrong", b"right"])
def test_release_image_layers_fail_closed_before_docker_load(tmp_path, payload):
    key = hashlib.sha256(b"right").hexdigest()
    request = json.dumps([[[key, 5]], "0" * 64]).encode() + b"\n" + payload
    with pytest.raises(ValueError, match="校验失败|传输不完整"):
        LAYERS["receive"](tmp_path, tmp_path / "cache", io.BytesIO(request), io.StringIO())
    assert not (tmp_path / "images.tar.gz").exists()
    assert (tmp_path / "cache" / key).exists() == (payload == b"right")
