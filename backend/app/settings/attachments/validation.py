"""附件大小、文件名、编码及图片校验。"""
from __future__ import annotations

import base64
import binascii
import re
from io import BytesIO

from PIL import Image

from app.core.errors import Validation


MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
_SAFE_FILENAME = re.compile(r"^[^/\\]+$")


def _decode_content(raw: str) -> bytes:
    value = raw.strip()
    if "," in value and value.lower().startswith("data:"):
        value = value.split(",", 1)[1]
    try:
        content = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise Validation("附件内容必须是有效的 Base64", details={"field": "content_base64"}) from exc
    return _validate_content(content, "content_base64")


def _validate_content(content: bytes, field: str) -> bytes:
    if not content:
        raise Validation("附件内容不能为空", details={"field": field})
    if len(content) > MAX_ATTACHMENT_BYTES:
        raise Validation(
            "附件大小不能超过 20MB",
            details={"field": field, "max_bytes": MAX_ATTACHMENT_BYTES},
        )
    return content


def _validate_file(file_name: str, content_type: str) -> tuple[str, str]:
    name = file_name.strip()
    content = content_type.strip().lower()
    if not _SAFE_FILENAME.fullmatch(name):
        raise Validation("附件文件名不能包含路径", details={"field": "file_name"})
    if not content:
        raise Validation("附件类型不能为空", details={"field": "content_type"})
    return name, content


def _image_type(payload: bytes, label: str) -> str:
    try:
        with Image.open(BytesIO(payload), formats=["JPEG", "PNG", "WEBP"]) as image:
            if image.width * image.height > 40_000_000 or getattr(image, "is_animated", False):
                raise Validation(f"仅支持不超过 4000 万像素的静态{label}")
            image.load()
            return Image.MIME[image.format]
    except (Image.DecompressionBombError, OSError, SyntaxError, ValueError) as exc:
        raise Validation(f"请选择有效的 JPG、PNG 或 WebP {label}") from exc
