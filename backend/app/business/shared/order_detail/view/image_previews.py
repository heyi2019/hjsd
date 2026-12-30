"""Create small display images without changing the stored originals."""
from __future__ import annotations

import base64
import binascii
import hashlib
from io import BytesIO

from PIL import Image, ImageOps, UnidentifiedImageError

from app.business.inventory.schemas import AccountOut

IMAGE_FIELDS = ("secondary_images", "wallet_realname_images", "account_images")


def image_version(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def account_image_versions(account: AccountOut) -> dict[str, list[str]]:
    return {field: [image_version(image) for image in (getattr(account, field) or [])] for field in IMAGE_FIELDS}


def preview_image(value: str) -> str | None:
    if not value.startswith("data:image/") or ";base64," not in value:
        return None
    try:
        raw = base64.b64decode(value.split(",", 1)[1], validate=True)
        with Image.open(BytesIO(raw)) as source:
            # 正方形边界不受方向影响。先缩放，让 JPEG 解码器降采样，避免旋转全尺寸副本。
            if source.format == "JPEG":
                source.thumbnail((320, 320))
                image = ImageOps.exif_transpose(source)
            else:
                image = ImageOps.exif_transpose(source)
                image.thumbnail((320, 320))
            output = BytesIO()
            if image.mode in ("RGBA", "LA") or "transparency" in image.info:
                image.convert("RGBA").save(output, format="PNG", optimize=True)
                mime = "image/png"
            else:
                image.convert("RGB").save(output, format="JPEG", quality=75, optimize=True)
                mime = "image/jpeg"
            encoded = f"data:{mime};base64," + base64.b64encode(output.getvalue()).decode("ascii")
            # 即使小图重新编码后更大，也不能以原件作为缩略图返回。
            if encoded == value:
                output = BytesIO()
                image.convert("RGBA").save(output, format="PNG", compress_level=1)
                encoded = "data:image/png;base64," + base64.b64encode(output.getvalue()).decode("ascii")
            return encoded if encoded != value else None
    except (ValueError, OSError, binascii.Error, Image.DecompressionBombError, UnidentifiedImageError):
        return None


def preview_account_images(account: AccountOut) -> AccountOut:
    previews: dict[str, str] = {}

    def preview(value: str) -> str:
        if value not in previews:
            # 兼容未启用按需加载的旧客户端及其混合媒体字段。
            previews[value] = preview_image(value) or value
        return previews[value]

    return account.model_copy(update={
        field: None if (images := getattr(account, field)) is None else [preview(image) for image in images]
        for field in IMAGE_FIELDS
    })


def deferred_account_images(account: AccountOut, versions: dict[str, list[str]]) -> AccountOut:
    """只读详情保留文件位置和类型，缩略图和原件均由鉴权接口按版本读取。"""
    def reference(value: str, version: str) -> str:
        kind = "video" if value[:11].lower().startswith("data:video/") else "image"
        return f"deferred-{kind}:{version}"

    return account.model_copy(update={
        field: None if (images := getattr(account, field)) is None else [
            reference(value, versions[field][index]) for index, value in enumerate(images)
        ]
        for field in IMAGE_FIELDS
    })
