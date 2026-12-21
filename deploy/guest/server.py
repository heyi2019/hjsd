"""Isolated guest preview. No ERP imports, employee credentials or database."""
from pathlib import Path

from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from guest_snapshot import snapshot
from invitations import remaining_seconds


async def home(request: Request):
    return FileResponse("public/guest.html", media_type="text/html")


async def preview(request: Request):
    try:
        body = await request.json()
        if not isinstance(body, dict) or set(body) != {"code"} or not isinstance(body["code"], str):
            raise ValueError
        code = body["code"].strip().upper().replace("-", "")
        remaining = remaining_seconds(Path("/invites"), code)
        if remaining > 0:
            return JSONResponse(snapshot(remaining))
    except (ValueError, OSError, KeyError, TypeError):
        pass
    return JSONResponse({"message": "邀请码无效或已过期"}, status_code=403)


app = Starlette(routes=[
    Route("/experience/", home),
    Route("/experience/api/guest/preview", preview, methods=["POST"]),
    Mount("/experience/assets", app=StaticFiles(directory="public/assets")),
])
