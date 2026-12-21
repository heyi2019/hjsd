"""Run on the guest host to rotate or revoke the one active invitation."""
import argparse
from datetime import datetime, timezone, timedelta
import hashlib
import json
import os
from pathlib import Path
import secrets
import tempfile
import time


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("issue", "revoke", "status"))
    parser.add_argument("--hours", type=int, default=24)
    args = parser.parse_args()
    directory = Path(__file__).resolve().parent / "invites"
    directory.mkdir(mode=0o755, exist_ok=True)
    target = directory / "current.json"
    if args.action == "revoke":
        target.unlink(missing_ok=True)
        return
    if args.action == "status":
        expiry = json.loads(target.read_text())["expires"] if target.exists() else 0
        print("seconds remaining", max(0, expiry - int(time.time())))
        return
    if not 1 <= args.hours <= 168:
        parser.error("validity must be 1 to 168 hours")
    code = "".join(secrets.choice("23456789ABCDEFGHJKLMNPQRSTUVWXYZ") for _ in range(12))
    expiry = int(time.time()) + args.hours * 3600
    with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as tmp:
        json.dump({"digest": hashlib.sha256(code.encode()).hexdigest(), "expires": expiry}, tmp)
        os.fchmod(tmp.fileno(), 0o444)
    os.replace(tmp.name, target)
    print(code, datetime.fromtimestamp(expiry, timezone(timedelta(hours=8))).isoformat())


if __name__ == "__main__":
    main()
