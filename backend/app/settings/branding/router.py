"""公开读取系统外观，管理员在设置中修改。"""
from fastapi import APIRouter, Depends, Response
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import CurrentUser
from app.settings.auth.session import get_current_user
from app.settings.branding import service
from app.settings.branding.manifest import build_manifest

router = APIRouter(prefix="/settings/branding", tags=["系统外观"])


@router.get("")
def get_branding(response: Response, db: Session = Depends(get_db)) -> service.BrandingOut:
    response.headers["Cache-Control"] = "no-store"
    return service.read_branding(db)


@router.get(
    "/logo/{digest}", response_class=Response,
    responses={200: {"content": {"image/png": {"schema": {"type": "string", "format": "binary"}}}}},
)
def get_logo(digest: str, db: Session = Depends(get_db)) -> Response:
    return Response(service.read_logo(db, digest), media_type="image/png",
                    headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


class ManifestResponse(JSONResponse):
    media_type = "application/manifest+json"


@router.get("/manifest.webmanifest", response_class=ManifestResponse)
def get_manifest(response: Response, db: Session = Depends(get_db)) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return build_manifest(service.read_branding(db))


@router.put("")
def put_branding(
    payload: service.BrandingUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
) -> service.BrandingOut:
    return service.save_branding(db, user, payload)
