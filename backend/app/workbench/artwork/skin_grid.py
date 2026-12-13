"""从深色间隔的规则竖卡墙提取候选框。几何位置不作为已拥有的凭据。"""
from statistics import median

from PIL import Image, ImageChops


def _runs(flags, minimum):
    start = None
    for pos, flag in enumerate([*flags, False]):
        if flag and start is None:
            start = pos
        elif not flag and start is not None:
            if pos - start >= minimum:
                yield start, pos
            start = None


def _bands(gray):
    # 暗色名称栏仍有文字纹理，不能直接按背景亮度截断。
    levels = gray.resize((1, gray.height), Image.Resampling.BOX).getdata()
    delta = ImageChops.difference(gray, ImageChops.offset(gray, 3, 0))
    texture = delta.resize((1, gray.height), Image.Resampling.BOX).getdata()
    gaps = list(_runs([v < 94 and d < 12 for v, d in zip(levels, texture)], 2))
    top = 0
    for bottom, next_top in gaps + [(gray.height, gray.height)]:
        if bottom - top >= 24:
            yield top, bottom
        top = next_top


def _groups(gray):
    rows = []
    for top, bottom in _bands(gray):
        if rows:
            typical = median(b - a for a, b in rows)
            if abs(bottom - top - typical) > typical * 0.12 or top - rows[-1][1] > typical * 0.22:
                yield rows
                rows = []
        rows.append((top, bottom))
    if rows:
        yield rows


def _columns(strip, height):
    # 渐变背景的亮度会变化，沿纵向比较纹理可找到明暗不一的列间隔。
    delta = ImageChops.difference(strip, ImageChops.offset(strip, 0, 3))
    texture = delta.resize((strip.width, 1), Image.Resampling.BOX).getdata()
    light = strip.resize((strip.width, 1), Image.Resampling.BOX).getdata()
    active = [d >= 14 or v >= 116 for d, v in zip(texture, light)]
    for start, end in _runs([not flag for flag in active], 1):
        if start and end < strip.width and end - start <= height * 0.025:
            active[start:end] = [True] * (end - start)
    return list(_runs(active, 16))


def skin_grid(image):
    """返回从上到下、从左到右排列的千分比坐标。跳过孤立行和混排区域。"""
    gray = image.convert("L")
    gray.thumbnail((1800, 2400))
    w, h = gray.size
    boxes = []
    for rows in _groups(gray):
        if len(rows) < 2:
            continue
        height = median(b - a for a, b in rows)
        grid = _columns(gray.crop((0, rows[0][0], w, rows[-1][1])), height)
        previous = []
        last_bottom = 0
        for top, bottom in rows:
            spans = _columns(gray.crop((0, top, w, bottom)), height)
            columns = [(a, b) for a, b in spans if 0.48 <= (b - a) / height <= 0.85]
            if len(columns) < 3 or sum(b - a for a, b in columns) < w * 0.52:
                previous = []
                continue
            width = median(b - a for a, b in columns)
            # 单张暗色皮肤边缘可能与背景相近，用多行共同的列边缘补齐。
            wide = []
            for left, right in spans:
                y = top
                if 1.9 <= (right - left) / width <= 2.35:
                    # 两行同一位置都有宽卡且中间没有分隔线，才视为一张大卡。
                    match = next((t for a, b, t in previous
                                  if max(abs(a - left), abs(b - right)) <= width * 0.08), None)
                    if match is None:
                        wide.append((left, right, top))
                        continue
                    seam = gray.crop((left, last_bottom, right, top))
                    if seam.resize((1, 1), Image.Resampling.BOX).getpixel((0, 0)) < 94:
                        continue
                    y = match
                elif abs(right - left - width) > width * 0.12:
                    slot = next(((a, b) for a, b in grid if abs(b - a - width) <= width * 0.1
                                 and a - 2 <= left and right <= b + 2 and right - left >= width * 0.65), None)
                    if slot is None:
                        continue
                    left, right = slot
                boxes.append([round(left * 1000 / w), round(y * 1000 / h),
                              round(right * 1000 / w), round(bottom * 1000 / h)])
            previous = wide
            last_bottom = bottom
    return sorted(boxes, key=lambda box: (box[1], box[0]))


def align_cards(images, items):
    """只修正已核实项目的近似框。无法唯一匹配时保留原框。"""
    grids = {}
    for item in items:
        index = item["index"]
        if index not in grids:
            grids[index] = skin_grid(images[index])
        x, y, right, bottom = item["box"]
        matches = []
        for box in grids[index]:
            a, b, c, d = box
            if (max(abs(x - a), abs(right - c)) <= (c - a) * 0.12
                    and max(abs(y - b), abs(bottom - d)) <= (d - b) * 0.12):
                matches.append(box)
        if len(matches) == 1:
            a, b, c, d = matches[0]
            item.update(box=matches[0], area=(c - a) * (d - b))
