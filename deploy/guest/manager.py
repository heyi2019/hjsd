"""Employee-only invitation management. Runs outside the public preview network."""
import http.client
import json
import logging
from pathlib import Path

from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from invitations import change, status

DIRECTORY = Path("/invites")
log = logging.getLogger("uvicorn.error")


def employee_read(path, authorization):
    # Fixed ERP upstream only. Never follow a redirect or accept a dev identity.
    conn = http.client.HTTPConnection("backend", 8123, timeout=4)
    try:
        conn.request("GET", path, headers={"Authorization": authorization})
        response = conn.getresponse()
        if response.status in (401, 403):
            raise PermissionError
        if response.status != 200:
            raise ConnectionError
        return json.load(response)
    finally:
        conn.close()


def manage(auth, payload):
    if not auth.startswith("Bearer "):
        raise PermissionError
    user = employee_read("/api/auth/me", auth)
    if user.get("role") != "ADMIN" or not user.get("is_active") or user.get("must_change_password"):
        raise PermissionError
    teams = employee_read("/api/teams", auth)
    team = next((t for t in teams if t["id"] == payload["team_id"]), None)
    if not team or (not team["is_active"] and payload.get("enabled")):
        raise PermissionError
    if "enabled" not in payload:
        return status(DIRECTORY, team["id"])
    result = change(DIRECTORY, team["id"], payload["enabled"], payload["revision"])
    if result:
        log.info("guest invitation actor_id=%s team_id=%s enabled=%s", user["id"], team["id"], payload["enabled"])
    return result


async def invitation(request: Request):
    try:
        payload = await request.json()
        if not isinstance(payload, dict) or type(payload.get("team_id")) is not int or payload["team_id"] < 1:
            raise ValueError
        if set(payload) != {"team_id"} and not (
            set(payload) == {"team_id", "enabled", "revision"} and type(payload["enabled"]) is bool
            and isinstance(payload["revision"], str) and payload["revision"]
        ):
            raise ValueError
    except (TypeError, ValueError):
        return JSONResponse({"message": "邀请参数无效"}, 422)
    try:
        result = await run_in_threadpool(manage, request.headers.get("Authorization", ""), payload)
    except PermissionError:
        return JSONResponse({"message": "请使用线上管理员账号，并确认工作室状态"}, 403)
    except (OSError, ValueError, http.client.HTTPException):
        return JSONResponse({"message": "暂时无法确认公网邀请状态，请重新打开核对"}, 503)
    if result is None:
        return JSONResponse({"message": "邀请码已变化，请重新打开窗口核对"}, 409)
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


app = Starlette(routes=[Route("/api/guest/public-invitation", invitation, methods=["POST"])])
