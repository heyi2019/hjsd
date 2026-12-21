"""Run on the guest host to rotate or revoke the one active invitation."""
import argparse
from datetime import datetime, timezone, timedelta
from pathlib import Path
from invitations import change, status
import time


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("issue", "revoke", "status"))
    parser.add_argument("--hours", type=int, default=24)
    parser.add_argument("--team", type=int, default=1)
    args = parser.parse_args()
    directory = Path(__file__).resolve().parent / "invites"
    directory.mkdir(mode=0o755, exist_ok=True)
    if args.action == "status":
        expiry = status(directory, args.team)["expires"] or 0
        print("seconds remaining", max(0, expiry - int(time.time())))
        return
    if not 1 <= args.hours <= 168:
        parser.error("validity must be 1 to 168 hours")
    result = change(directory, args.team, args.action == "issue", None, args.hours)
    if result["code"]:
        print(result["code"], datetime.fromtimestamp(result["expires"], timezone(timedelta(hours=8))).isoformat())


if __name__ == "__main__":
    main()
