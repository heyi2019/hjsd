"""私有作图文件存储与校验。"""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from uuid import uuid4

from fastapi.responses import FileResponse
from PIL import Image, ImageOps
from sqlalchemy.orm import Session

from app.core.errors import NotFound, Validation
from app.core.settings import get_settings
from app.domain.artwork import ArtworkAsset
from app.settings.attachments.storage import track_file

MAX_BYTES = 19 * 1024 * 1024
EXTENSIONS = {"PNG": "png", "JPEG": "jpg", "WEBP": "webp"}


def root() -> Path:
    return get_settings().attachment_storage_path / "artwork"


def save_asset(db: Session, data: bytes, purpose: str, owner: int, actor: str) -> ArtworkAsset:
    if not data or len(data) > MAX_BYTES:
        raise Validation("图片不能为空，单张最大 19 MB")
    try:
        with Image.open(BytesIO(data), formats=list(EXTENSIONS)) as image:
            if image.width * image.height > 40_000_000 or getattr(image, "is_animated", False):
                raise Validation("仅支持不超过 4000 万像素的静态图片")
            mime = Image.MIME[image.format]
            thumb = ImageOps.exif_transpose(image)
            width, height = thumb.size
            thumb.thumbnail((560, 560))
            preview = BytesIO()
            thumb.convert("RGB").save(preview, "JPEG", quality=85)
    except (Image.DecompressionBombError, OSError, SyntaxError, ValueError) as exc:
        raise Validation("请选择有效的 JPG、PNG 或 WebP 图片") from exc

    root().mkdir(parents=True, exist_ok=True)
    key = uuid4().hex
    for path, content in [(root() / key, data), (root() / (key + ".jpg"), preview.getvalue())]:
        with path.open("xb") as output:
            track_file(db, path)
            output.write(content)
    asset = ArtworkAsset(owner_id=owner, purpose=purpose, digest=sha256(data).hexdigest(),
                         size=len(data), storage_key=key, mime=mime, width=width, height=height,
                         created_by=actor, updated_by=actor)
    db.add(asset)
    db.flush()
    return asset


def content(asset: ArtworkAsset, preview: bool = False, download: bool = False) -> FileResponse:
    path = root() / (asset.storage_key + (".jpg" if preview else ""))
    if not path.is_file():
        raise NotFound("图片文件不存在")
    mime = "image/jpeg" if preview else asset.mime
    filename = f"artwork-{asset.id}.{mime.split('/')[-1]}" if download else None
    return FileResponse(path, media_type=mime, filename=filename,
                        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})
