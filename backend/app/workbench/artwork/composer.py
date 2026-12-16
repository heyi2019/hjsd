"""模型规划的区域只允许从已提供的原图裁剪。独立于 ERP，供本地和云端共用。"""
from io import BytesIO
from math import ceil
import re

from PIL import Image, ImageDraw, ImageOps

from app.shared.games.game_catalog_names import catalog_name_key


def encode(image):
    out = BytesIO()
    image.convert("RGB").save(out, "JPEG", quality=94, subsampling=0)
    return out.getvalue()


def opened(raw):
    with Image.open(BytesIO(raw)) as source:
        if source.width * source.height > 40_000_000:
            raise ValueError("图片尺寸过大")
        return ImageOps.exif_transpose(source).convert("RGB")


def layout_parameters(source):
    background = str(source.get("background", ""))
    return {
        "columns": max(1, min(5, int(source.get("columns", 3)))),
        "featured": max(1, min(3, int(source.get("featured", 2)))),
        "gap": max(6, min(40, int(source.get("gap", 16)))),
        "background": background if re.fullmatch("#[0-9a-fA-F]{6}", background) else "#142033",
    }


def verified_items(plan, count, values, instructions, *, skins=None):
    """保留可证实拥有且有完整原图区域的项目。"""
    skins = skins or {}
    indexed_values = {}
    for label, value in values.items():
        normalized = catalog_name_key(label)
        indexed_values.setdefault(catalog_name_key(skins.get(normalized, label)), value)
    unique = {}
    for item in plan.get("items", []):
        if item.get("owned") is not True or item.get("clear") is not True:
            continue
        name = str(item.get("name", "")).strip()
        index = item.get("index")
        box = item.get("box")
        if not name or type(index) is not int or not 0 <= index < count:
            continue
        if not isinstance(box, list) or len(box) != 4 or not all(type(x) is int for x in box):
            continue
        x, y, right, bottom = box
        if not (0 <= x < right <= 1000 and 0 <= y < bottom <= 1000):
            continue
        original = name
        name = skins.get(catalog_name_key(name), name)
        key = catalog_name_key(name)
        prior = unique.get(key)
        area = (right - x) * (bottom - y)
        if prior and prior["area"] >= area:
            continue
        value = values.get(name) or indexed_values.get(key, {})
        quality = str(value.get("quality") or item.get("quality") or "")
        priority = value.get("priority", 0)
        rare = any(tag in quality for tag in ("无双", "典藏"))
        preferred = original in instructions or name in instructions or any(tag in instructions and tag in quality for tag in ("无双", "典藏", "限定", "联动"))
        unique[key] = dict(index=index, box=box, name=name, quality=quality, area=area,
                           value_id=value.get("id"), rank=(preferred, priority, rare, "限定" in quality or "联动" in quality))
    return sorted(unique.values(), key=lambda row: row["rank"], reverse=True)


def _region(images, item):
    w, h = images[item["index"]].size
    box = tuple(round(n * axis / 1000) for n, axis in zip(item["box"], (w, h, w, h)))
    dx, dy = box[2] - box[0], box[3] - box[1]
    if min(dx, dy) < 16:
        raise ValueError("识别区域过小，请补充清晰截图")
    return box, dx, dy


COVER_LIMIT = 30


def _cover(images, items, style, decoration):
    """在三排以内选择能容纳完整竖卡的布局，末排居中。"""
    width, height = 1920, 1080
    gap = style["gap"]
    regions = [_region(images, item) for item in items]
    layouts = []
    for rows in range(1, 4):
        columns = ceil(len(items) / rows)
        if columns > 10 or ceil(len(items) / columns) != rows:
            continue
        cell_w = (width - (columns + 1) * gap) // columns
        cell_h = (height - (rows + 1) * gap) // rows
        sizes = []
        for _, w, h in regions:
            scale = min(cell_w / w, cell_h / h)
            sizes.append((max(1, round(w * scale)), max(1, round(h * scale))))
        layouts.append((sum(w * h for w, h in sizes), columns, cell_w, sizes))
    _, columns, cell_w, sizes = max(layouts)
    style["columns"] = columns
    rows = ceil(len(items) / columns)
    cell_h = max(h for _, h in sizes)
    vertical_gap = (height - rows * cell_h) // (rows + 1)
    canvas = _canvas((width, height), style, decoration)
    for i, (item, (box, _, _), (w, h)) in enumerate(zip(items, regions, sizes)):
        row, slot = divmod(i, columns)
        count = min(columns, len(items) - row * columns)
        left = (width - count * (cell_w + gap) + gap) // 2
        x = left + slot * (cell_w + gap) + (cell_w - w) // 2
        y = vertical_gap + row * (cell_h + vertical_gap) + (cell_h - h) // 2
        card = images[item["index"]].crop(box).resize((w, h), Image.Resampling.LANCZOS)
        canvas.paste(card, (x, y))
    return encode(canvas)


def _canvas(size, style, decoration):
    canvas = Image.new("RGB", size, style["background"])
    if decoration:
        canvas = Image.blend(canvas, ImageOps.fit(opened(decoration), canvas.size), 0.32)
    return canvas


def compose(images, items, style, decoration=None):
    """保持长宽比，按各行真实素材尺寸计算布局，避免拉伸、重叠或裁掉角标。"""
    gap = style["gap"]
    if style.get("format") == "cover":
        return _cover(images, items, style, decoration)
    width = 1440
    focus = min(style["featured"], sum(any(row["rank"][:3]) for row in items)) or 1
    rows = [[style["overview"]]] if style.get("overview") else []
    rows.append(items[:focus])
    rows += [items[i:i + style["columns"]] for i in range(focus, len(items), style["columns"])]
    placements = []
    y = gap
    for row in rows:
        cell = (width - gap * (len(row) + 1)) // len(row)
        height = 0
        for slot, item in enumerate(row):
            box, dx, dy = _region(images, item)
            target_h = max(1, round(cell * dy / dx))
            height = max(height, target_h)
            placements.append((item["index"], box, (gap + slot * (gap + cell), y), (cell, target_h)))
        y += height + gap
    if y > 27000:
        width_factor = (27_000 / y) ** 0.5
        if width_factor < 0.45:
            raise ValueError("长图过大，请减少截图数量")
        width, y = int(width * width_factor), ceil(y * width_factor)
        placements = [(i, box, tuple(int(v * width_factor) for v in pos),
                       tuple(max(1, int(v * width_factor)) for v in size)) for i, box, pos, size in placements]
    canvas = _canvas((width, y), style, decoration)
    draw = ImageDraw.Draw(canvas)
    for index, box, (x, top), size in placements:
        card = images[index].crop(box).resize(size, Image.Resampling.LANCZOS)
        draw.rectangle((x - 2, top - 2, x + size[0] + 1, top + size[1] + 1), outline="#d2bc91", width=2)
        canvas.paste(card, (x, top))
    output = encode(canvas)
    if len(output) > 14 * 1024 * 1024:
        compressed = BytesIO()
        canvas.save(compressed, "JPEG", optimize=True, quality=88)
        output = compressed.getvalue()
        if len(output) > 14 * 1024 * 1024:
            raise ValueError("成品过大，请减少截图")
    return output
