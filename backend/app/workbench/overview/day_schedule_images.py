"""工作台欢迎背景按时段独立保存，外层时段配置负责事务、版本校验和审计。"""
from base64 import b64decode, b64encode
from hashlib import sha256
from io import BytesIO
from struct import error as StructError

from fastapi import Response
from PIL import Image, ImageOps
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import NotFound, Validation
from app.domain.options import OptionSet
from app.shared.options.fixed_option_codes import WORKBENCH_DAY_IMAGE_CODES
from app.shared.options.option_store import ensure_locked

_FORMATS = ("JPEG", "PNG", "WEBP")
_MAX_BYTES = 5 * 1024 * 1024


def _webp(encoded: str) -> bytes:
    if not encoded or len(encoded) > ((_MAX_BYTES + 2) // 3) * 4:
        raise Validation("欢迎背景不能为空，单张最大 5 MB")
    try:
        data = b64decode(encoded, validate=True)
        if len(data) > _MAX_BYTES:
            raise Validation("欢迎背景单张最大 5 MB")
        # verify 会消耗文件流，先校验容器和尺寸，再重新打开进行完整解码。
        with Image.open(BytesIO(data), formats=_FORMATS) as source:
            if source.format not in _FORMATS or getattr(source, "is_animated", False):
                raise Validation("仅支持静态 JPG、PNG 或 WebP 欢迎背景")
            if max(source.size) > 16384 or source.width * source.height > 40_000_000:
                raise Validation("欢迎背景边长不能超过 16384，像素总数不能超过 4000 万")
            source.verify()
        with Image.open(BytesIO(data), formats=_FORMATS) as image:
            ImageOps.exif_transpose(image, in_place=True)
            height = min(480, image.height, image.width // 3)
            if not height:
                raise Validation("欢迎背景宽度至少为 3 像素")
            preview = ImageOps.fit(image, (3 * height, height), method=Image.Resampling.LANCZOS)
            output = BytesIO()
            preview.save(output, "WEBP", quality=90)
            return output.getvalue()
    except (Image.DecompressionBombError, EOFError, OSError, SyntaxError, ValueError, OverflowError, StructError) as exc:
        raise Validation("请选择有效的 JPG、PNG 或 WebP 欢迎背景") from exc


def replace_images(db: Session, images: dict[str, str | None], *, actor: str = "system") -> dict[str, str | None]:
    """先校验整批数据，只覆盖指定时段。只将摘要交给配置及审计。"""
    if images.keys() - WORKBENCH_DAY_IMAGE_CODES.keys():
        raise Validation("无效的工作台时段")
    prepared = {period: _webp(value) if value is not None else None for period, value in images.items()}
    changes: dict[str, str | None] = {}
    for period, data in prepared.items():
        row = ensure_locked(db, WORKBENCH_DAY_IMAGE_CODES[period], "工作台欢迎背景", actor)
        if row.editable or row.group != "SYSTEM":
            raise Validation("工作台欢迎背景配置编码已被占用")
        row.options = [{"webp": b64encode(data).decode("ascii")}] if data is not None else []
        row.updated_by = actor
        changes[period] = sha256(data).hexdigest() if data is not None else None
    return changes


def read_image(db: Session, period: str, digest: str) -> Response:
    code = WORKBENCH_DAY_IMAGE_CODES.get(period)
    if not code:
        raise NotFound("工作台欢迎背景不存在")
    options = db.scalar(select(OptionSet.options).where(
        OptionSet.code == code, OptionSet.group == "SYSTEM", OptionSet.editable.is_(False),
    ))
    if not options:
        raise NotFound("工作台欢迎背景不存在")
    try:
        data = b64decode(options[0]["webp"], validate=True)
    except (KeyError, TypeError, ValueError) as exc:
        raise NotFound("工作台欢迎背景不存在") from exc
    if sha256(data).hexdigest() != digest:
        raise NotFound("工作台欢迎背景不存在")
    return Response(
        data, media_type="image/webp",
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )
