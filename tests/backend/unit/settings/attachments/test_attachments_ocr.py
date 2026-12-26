"""PROOF-01 凭证 OCR 单测：金额提取、data URL 解码与图片校验。

OCR 仅辅助回填金额，测试结果由用户确认后写入，不作为记账依据。
"""
from __future__ import annotations

import base64
import io

import pytest
from PIL import Image, ImageDraw, ImageFont

from app.core.errors import Validation
from app.settings.attachments import ocr


def test_extract_amounts_prefers_marked_and_dedupes():
    text = "金额 ¥1,234.56 元\n实收 88.00\n合计 88.00"
    assert ocr._extract_amounts(text) == ("1234.56", "88.00")


def test_extract_amounts_ignores_integer_without_decimal():
    assert ocr._extract_amounts("合计 999 元") == ("999.00",)
    assert ocr._extract_amounts("订单 12345，¥1,230，￥55 元，55.00") == ("1230.00", "55.00")
    assert ocr._extract_amounts("2026.12.22 金额 1.2345") == ()
    assert ocr._extract_amounts("订单号 12345 金额 12.50") == ("12.50",)


def test_extract_amounts_normalizes_two_decimals():
    assert ocr._extract_amounts("¥1.5 元") == ("1.50",)


def test_decode_data_url_strips_prefix():
    raw = base64.b64encode(b"png-bytes").decode()
    assert ocr.decode_data_url(f"data:image/png;base64,{raw}") == b"png-bytes"
    assert ocr.decode_data_url(raw) == b"png-bytes"


def test_decode_data_url_rejects_video():
    raw = base64.b64encode(b"video").decode()
    with pytest.raises(Validation):
        ocr.decode_data_url(f"data:video/mp4;base64,{raw}")


def test_decode_data_url_rejects_invalid_base64():
    with pytest.raises(Validation):
        ocr.decode_data_url("!!!not-base64!!!")
    with pytest.raises(Validation, match="无法读取"):
        ocr.recognize_amount("data:image/png;base64,YWJj")


def test_recognize_amount_end_to_end():
    """本机装有 tesseract 时验证真实识别；缺失则跳过，不影响 CI。"""
    import shutil

    if shutil.which("tesseract") is None:
        pytest.skip("tesseract 未安装")
    image = Image.new("RGB", (640, 160), "white")
    drawer = ImageDraw.Draw(image)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 52)
    except OSError:
        font = ImageFont.load_default()
    drawer.text((20, 40), "AMOUNT 1234.56", fill="black", font=font)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    data_url = "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()
    result = ocr.recognize_amount(data_url)
    assert "1234.56" in result.amounts
