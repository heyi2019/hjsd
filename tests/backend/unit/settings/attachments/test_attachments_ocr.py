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


def test_payment_candidates_keep_distinct_payments_and_filter_rates():
    assert ocr._extract_amounts("实付 ¥ 32,50\n手续费率 1.3%\n2026.04.15") == ("32.50",)
    assert ocr._extract_amounts("Y100.00\n-1,250.00\n￥100 元") == ("100.00", "1250.00")
    assert ocr._payment_candidates("¥52.00\n满100元可用\n优惠3元", {"52.00"}) == ("52.00",)
    assert ocr._payment_candidates("+50.00\n余额 ¥300.00", {"50.00"}) == ("50.00", "300.00")


def test_preprocess_rotates_before_bounding_camera_photo():
    photo = Image.new("RGB", (4032, 3024), "white")
    exif = Image.Exif()
    exif[274] = 6
    buffer = io.BytesIO()
    photo.save(buffer, format="JPEG", exif=exif)
    gray = ocr._preprocess(buffer.getvalue())
    assert gray.mode == "L" and gray.width < gray.height
    assert gray.width <= 1050 and gray.height <= 2100


def test_ocr_failed_attempts_share_deadline_and_never_log_contents(monkeypatch, caplog):
    deadlines = []
    monkeypatch.setattr(ocr, "_preprocess", lambda _: Image.new("L", (40, 80)))

    def recognize(_, deadline):
        deadlines.append(deadline)
        return "5\t1\t1\t1\t1\t1\t2\t10\t40\t8\t94\tPRIVATE"

    monkeypatch.setattr(ocr, "_run_tesseract", recognize)
    assert not ocr.recognize_amount("YWJj").amounts
    assert len(deadlines) > 1 and len(set(deadlines)) == 1
    assert "no_amount" in caplog.text and "PRIVATE" not in caplog.text


def test_ocr_only_allows_clear_single_primary_amount(monkeypatch):
    monkeypatch.setattr(ocr, "_preprocess", lambda _: Image.new("L", (40, 80)))
    row = "5\t1\t1\t1\t1\t1\t2\t10\t40\t8\t94\t¥50.00"
    for raw, confirm in [(row, False), (row.replace("94", "39"), True),
                         (row.replace("¥", ""), True), (row + "\n" + row.replace("50.", "60."), True)]:
        monkeypatch.setattr(ocr, "_run_tesseract", lambda *_: raw)
        result = ocr.recognize_amount("YWJj")
        assert result.requires_confirmation is confirm
    balance = row.replace("¥50.00", "余额") + "\n" + row
    monkeypatch.setattr(ocr, "_run_tesseract", lambda *_: balance)
    assert ocr.recognize_amount("YWJj").requires_confirmation
    attempts = iter(["", row])
    monkeypatch.setattr(ocr, "_run_tesseract", lambda *_: next(attempts))
    assert ocr.recognize_amount("YWJj").requires_confirmation


def test_local_payment_photos():
    """本机私有凭证集只校验图中金额，未核实、附加明细及差异单不得自动回填。"""
    import json
    import shutil
    from decimal import Decimal
    from pathlib import Path

    folder = Path(__file__).with_name("ocr_samples")
    if not folder.exists() or not shutil.which("tesseract"):
        pytest.skip("需本机私有支付凭证样本和 Tesseract")
    cases = json.loads((folder / "cases.json").read_text())
    assert {case["file"] for case in cases} == {p.name for p in folder.iterdir() if p.suffix in {".png", ".jpeg"}}
    missed, unsafe = [], []
    for index, case in enumerate(cases, 1):
        data = (folder / case["file"]).read_bytes()
        result = ocr.recognize_amount(base64.b64encode(data).decode())
        expected = case["expected"]
        if expected is not None and Decimal(expected) not in map(Decimal, result.amounts):
            missed.append(index)
        if not result.requires_confirmation and (case.get("manual_only") or len(result.amounts) != 1):
            unsafe.append(index)
    assert not unsafe
    assert not missed


def test_proof_candidates_keep_trade_and_deposit_amounts_without_ads_or_balances():
    for text, expected in [
        ("余额 明细 详情\n+11288.00\n¥11290.67", ("11288.00",)),
        ("转账成功\n¥2200.00\n支付有礼\n22元\n满220元可用", ("2200.00",)),
        ("已成交\n交付 流程\n¥2840.50", ("2840.50",)),
        ("新增押金占用\n* 占用 金额\n200.00 元\n押金凭证\n¥200.00\n¥3.80", ("200.00",)),
        ("新增押金占用\n¥200.00", ("200.00",)),
        ("¥300.00\n¥1550.00", ("300.00", "1550.00")),
    ]:
        assert ocr.proof_candidates(ocr.OcrResult(text, ocr._extract_amounts(text))) == expected


def test_uncertain_photo_uses_enhanced_payment_label(monkeypatch):
    monkeypatch.setattr(ocr, "_preprocess", lambda _: Image.new("L", (40, 80)))
    row = "5\t1\t1\t1\t1\t1\t2\t10\t40\t8\t66\t3100.00"
    attempts = iter([row, row.replace("3100.00", "支付金额 9100.00")])
    monkeypatch.setattr(ocr, "_run_tesseract", lambda *_: next(attempts))
    assert ocr.recognize_amount("YWJj") == ocr.OcrResult("支付金额 9100.00", ("9100.00",))
