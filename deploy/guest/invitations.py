"""Per-team public invitation records shared by the read-only preview, CLI and issuer."""
from contextlib import contextmanager
import fcntl
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import tempfile
import time


def path_for(directory: Path, team: int) -> Path:
    if type(team) is not int or team < 1:
        raise ValueError("invalid team")
    # Existing shared links belong to the original 宜游轩 workspace.
    return directory / ("current.json" if team == 1 else f"team-{team}.json")


@contextmanager
def locked(directory):
    handle = os.open(directory, os.O_DIRECTORY | os.O_RDONLY)
    try:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield
    finally:
        os.close(handle)


def read_record(target):
    try:
        return json.loads(target.read_text())
    except FileNotFoundError:
        return {}


def status(directory, team):
    item = read_record(path_for(directory, team))
    expires = item.get("expires", 0)
    return {"expires": expires if expires > time.time() else None,
            "revision": item.get("revision", str(expires))}


def change(directory, team, enabled, expected, hours=24):
    target = path_for(directory, team)
    with locked(directory):
        if expected is not None and status(directory, team)["revision"] != expected:
            return None
        code = None
        record = {"revision": secrets.token_hex(12), "expires": 0, "digest": ""}
        if enabled:
            code = "".join(secrets.choice("23456789ABCDEFGHJKLMNPQRSTUVWXYZ") for _ in range(12))
            record.update(digest=hashlib.sha256(code.encode()).hexdigest(), expires=int(time.time()) + hours * 3600)
        with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as tmp:
            json.dump(record, tmp)
            os.fchmod(tmp.fileno(), 0o444)
        os.replace(tmp.name, target)
        return {**status(directory, team), "code": code}


def remaining_seconds(directory, code):
    digest = hashlib.sha256(code.encode()).hexdigest()
    for target in [directory / "current.json", *directory.glob("team-*.json")]:
        item = read_record(target)
        if hmac.compare_digest(digest, item.get("digest", "")):
            return max(0, item["expires"] - int(time.time()))
    return 0
