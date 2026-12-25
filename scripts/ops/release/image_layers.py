"""Split docker save into independent gzip members, then transfer missing members over SSH."""
from __future__ import annotations

import fcntl
import gzip
import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path


def blocks(stream, size):
    while size:
        data = stream.read(min(size, 1024 * 1024))
        if not data:
            raise ValueError("镜像层传输不完整")
        size -= len(data)
        yield data


def _compress(source, length, output):
    with gzip.GzipFile(filename="", mode="wb", fileobj=output, mtime=0, compresslevel=1) as member:
        for data in blocks(source, length):
            member.write(data)


def _compress_at(fd, start, length, output):
    # pread keeps background reads independent of the main tar stream.
    class Reader:
        def read(self, size):
            nonlocal start
            data = os.pread(fd, size, start)
            start += len(data)
            return data

    _compress(Reader(), length, output)
    output.seek(0)


def pack(raw, destination: Path) -> list[int]:
    """Preserve member order and bytes while compressing independent large layers."""
    raw.seek(0)
    with tarfile.open(fileobj=raw, mode="r:") as archive:
        spans = [(item.offset_data, item.size) for item in archive if item.isfile() and item.size]
    end = raw.seek(0, os.SEEK_END)
    raw.seek(0)
    sizes = []
    # Stream the largest layer directly. Bound temporary files to two runners-up.
    large = sorted(spans, key=lambda span: span[1], reverse=True)
    pending = {}
    with ExitStack() as stack, ThreadPoolExecutor(max_workers=2) as pool, destination.open("wb") as output:
        if hasattr(os, "pread") and (os.cpu_count() or 1) >= 4:
            for start, length in large[1:3]:
                if length < 8 * 1024 * 1024:
                    break
                try:
                    fd = raw.fileno()
                except (AttributeError, OSError):
                    break
                temp = stack.enter_context(tempfile.TemporaryFile())
                pending[start] = (pool.submit(_compress_at, fd, start, length, temp), temp)
        for start, size in [*spans, (end, 0)]:
            for length in (start - raw.tell(), size):
                if not length:
                    continue
                if length < 0:
                    raise ValueError("镜像归档偏移无效")
                offset = output.tell()
                if raw.tell() in pending:
                    future, temp = pending.pop(raw.tell())
                    future.result()
                    shutil.copyfileobj(temp, output, 1024 * 1024)
                    raw.seek(length, os.SEEK_CUR)
                else:
                    _compress(raw, length, output)
                sizes.append(output.tell() - offset)
    return sizes


def index(path: Path, sizes, checksum):
    if not sizes or any(type(n) is not int or n <= 0 for n in sizes) or sum(sizes) != path.stat().st_size:
        raise ValueError("镜像分层索引错误")
    parts = []
    full = hashlib.sha256()
    with path.open("rb") as source:
        for size in sizes:
            digest = hashlib.sha256()
            for data in blocks(source, size):
                digest.update(data)
                full.update(data)
            parts.append((digest.hexdigest(), size))
    if full.hexdigest() != checksum:
        raise ValueError("镜像包校验失败")
    return parts


def valid(path, key, size):
    if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
        return False
    with path.open("rb") as stream:
        digest = hashlib.sha256()
        for data in blocks(stream, size):
            digest.update(data)
        return digest.hexdigest() == key


def receive(stage: Path, cache: Path, source, reply):
    parts, checksum = json.loads(source.readline(1024 * 1024))
    if not parts or any(not re.fullmatch("[0-9a-f]{64}", key) or type(n) is not int or n <= 0 for key, n in parts):
        raise ValueError("无效镜像层")
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (cache / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        unique = dict(parts)
        missing = [key for key, n in unique.items() if not valid(cache / key, key, n)]
        print(json.dumps(missing), file=reply, flush=True)
        for key in missing:
            with tempfile.TemporaryDirectory(dir=cache) as folder:
                pending = Path(folder) / "layer"
                digest = hashlib.sha256()
                with pending.open("xb") as temp:
                    for data in blocks(source, unique[key]):
                        digest.update(data)
                        temp.write(data)
                if digest.hexdigest() != key:
                    raise ValueError("镜像层校验失败")
                os.replace(pending, cache / key)
        full = hashlib.sha256()
        with (stage / "images.partial").open("xb") as output:
            for key, n in parts:
                with (cache / key).open("rb") as layer:
                    for data in blocks(layer, n):
                        full.update(data)
                        output.write(data)
        if full.hexdigest() != checksum:
            raise ValueError("服务端组装镜像校验失败")
        os.replace(stage / "images.partial", stage / "images.tar.gz")
        # Only this transfer cache is bounded. Docker images and rollback snapshots are independent.
        for item in cache.iterdir():
            if re.fullmatch("[0-9a-f]{64}", item.name) and item.name not in unique:
                item.unlink()


def send(command, path: Path, sizes, checksum):
    parts = index(path, sizes, checksum)
    offsets = {}
    offset = 0
    for key, n in parts:
        offsets[key] = (offset, n)
        offset += n
    sent = 0
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        assert proc.stdin and proc.stdout
        proc.stdin.write(json.dumps([parts, checksum]).encode() + b"\n")
        proc.stdin.flush()
        missing = json.loads(proc.stdout.readline(1024 * 1024))
        if not isinstance(missing, list) or len(set(missing)) != len(missing) or not set(missing) <= offsets.keys():
            raise ValueError("服务器返回无效镜像层清单")
        with path.open("rb") as source:
            for key in missing:
                start, n = offsets[key]
                source.seek(start)
                for data in blocks(source, n):
                    proc.stdin.write(data)
                sent += n
        proc.stdin.close()
        if proc.wait():
            raise RuntimeError("镜像层传输或组装失败，未执行部署")
    print(f"==> 镜像分片新增 {len(missing)}/{len(offsets)}，上传 {sent:,} / {offset:,} 字节", flush=True)
    return sent


def upload(ssh, stage, path, sizes, checksum):
    script = Path(__file__).read_text(encoding="utf-8")
    command = "python3 -c " + shlex.quote(script) + " " + shlex.quote(stage)
    return send([*ssh, command], path, sizes, checksum)


if __name__ == "__main__":
    target = Path(sys.argv[1])
    if not re.fullmatch(r"/tmp/heijin-local-cd\.[A-Za-z0-9]{10}", str(target)) or target.is_symlink():
        raise ValueError("镜像暂存目录无效")
    os.umask(0o077)
    receive(target, Path("/opt/heijin/.image-layer-cache"), sys.stdin.buffer, sys.stdout)
