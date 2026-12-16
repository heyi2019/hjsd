"""从成对文案学习排版。按输入特征选最近样本，只对当前作品的行应用格式。"""
import re

from sqlalchemy import select

from app.core.errors import Validation
from app.domain.artwork import ArtworkJob
from app.shared.ai.ai_training import approved_examples

KIND = "DESCRIPTION_SAMPLE"
# 不能让示例中的数字、商品名、承诺或联系方式成为输出模板。
MARK = re.compile(r"^[✨💎👑⚔🌟🎁💖🎀📌⭐🔥💫🌸✅🔹🔸💕💗🏆🎉🌈💥❤️]{1,4}")
TITLE = re.compile(r"^【?(稀有英雄|荣耀典藏|典藏|珍品无双|无双|珍品传说|珍宝阁|传说)(?=】|[（(:：\d])")
FEATURES = ("稀有英雄", "典藏", "珍品无双", "无双", "珍品传说", "珍宝阁", "传说", "满皮",
            "英雄", "皮肤", "金标", "天幕", "回城", "灵宝", "限定", "QQ", "微信", "库存", "售价", "贵族")
SEPARATORS = ("、", "，", " / ", " · ", "｜")


def _features(text):
    text = re.sub(r"(?i)无双V10|V\d+", "贵族", text)
    text = text.replace("荣耀水晶", "典藏").replace("珍传", "珍品传说").replace("🈵", "满")
    text = text.replace("💰", "售价").replace("🍎q", "QQ").replace("安q", "QQ")
    result = []
    for word in FEATURES:
        if word in text:
            result.append(word)
            text = text.replace(word, "")
    return result


def _line(text):
    mark = MARK.match(text)
    content = text[mark.end():].lstrip() if mark else text
    title = TITLE.match(content)
    if title:
        return "典藏" if title[1] == "荣耀典藏" else title[1]
    if text.startswith("💰") or content.startswith(("营地", "编号")):
        return None
    if re.search("图中可见|\\d+款|\\d+(?:水|典藏|无双|珍传|传说)", content):
        return "配置"
    if re.search("满皮|缺|差|金标", content):
        return "英雄"
    if re.search("天幕|回城|灵宝|按键|小兵", content):
        return "装扮"
    if re.search("苹果|安卓|QQ|微信|[vV]\\d|\\d+皮", content):
        return "基本"
    return None


def fit(source, target):
    features = _features(source)
    if not features or not set(features).intersection(_features(target)):
        raise Validation("原文和成稿需包含相同的账号特征，例如 V10、无双或典藏")
    order, marks, separators = [], {}, {}
    for line in target.strip().splitlines():
        line = line.strip()
        key = _line(line)
        if not key or key in order:
            continue
        order.append(key)
        mark = MARK.match(line)
        marks[key] = mark[0] if mark else ""
        body = re.split("[:：]", line, maxsplit=1)[-1]
        sep = max(SEPARATORS, key=body.count)
        if sep in body:
            separators[key] = sep
    if not order:
        raise Validation("未识别出可学习的排版，请分行填写配置、英雄或皮肤分类")
    return {"features": features, "order": order, "marks": marks, "separators": separators}


def train(db, user, game, source, target):
    if any(ord(c) < 32 and c not in "\n\r\t" for c in source + target):
        raise Validation("请填写纯文本")
    model = fit(source, target)
    sample = ArtworkJob(kind=KIND, status="SUCCEEDED", game_id=game, inputs=[], instructions=source.strip(),
                        result={"target": target.strip(), "model": model, "enabled": True, "review": "approved"},
                        actor_id=user.id, created_by=user.username, updated_by=user.username)
    db.add(sample)
    db.flush()
    return sample.id


def _apply(text, model):
    lines = text.splitlines()
    positions = {True: [], False: []}
    rows = {True: [], False: []}
    for index, line in enumerate(lines):
        key = _line(line)
        if key not in model["order"]:
            continue
        # 固定价格、抬头和尾注的位置，只排序同类明细。
        rest = MARK.sub("", line).lstrip()
        mark = model["marks"][key]
        sep = model["separators"].get(key)
        section = bool(TITLE.match(rest))
        if not section and not MARK.match(line):
            continue
        if sep:
            rest = rest.replace("、" if section else " · ", sep)
        prefix = mark + (" " if mark and not section else "")
        positions[section].append(index)
        rows[section].append((model["order"].index(key), prefix + rest))
    for section in (True, False):
        ordered = sorted(rows[section], key=lambda pair: pair[0])
        for index, (_, line) in zip(positions[section], ordered):
            lines[index] = line
    return "\n".join(lines)


def _layout_candidates(db, job):
    """同分时，同游戏专项优先，随后为原排版库，最后是通用专项；各组内最新优先。"""
    if job.kind == "DESCRIBE":
        for item in approved_examples(db, "description", job.game_id):
            try:
                model = fit(item["input"], item["correction"] or item["output"])
            except Validation:
                # 专项还包含标题、卖点等纯文案示例，不一定提供了能用于排版的分类和格式。
                continue
            trace = {"training_sample_id": item["id"], "training_sample_version": item["version"]}
            yield model, trace, 2 if item["game_id"] is not None else 0
    rows = db.execute(select(ArtworkJob.id, ArtworkJob.result["model"]).where(
        ArtworkJob.kind == KIND, ArtworkJob.game_id == job.game_id,
        ArtworkJob.result["enabled"].as_boolean().is_(True)).order_by(ArtworkJob.id.desc()))
    for sample_id, model in rows:
        yield model, {"training_id": sample_id}, 1


def apply_training(db, job):
    text = job.result.get("description")
    if not text:
        return
    features = set(_features(job.result.get("extracted_text") or (text if job.inputs else job.instructions)))
    if not features:
        return
    available = {_line(line) for line in text.splitlines() if MARK.match(line) or TITLE.match(line)}
    best, selected = (0, 0), None
    for model, trace, priority in _layout_candidates(db, job):
        keys = set(model["features"])
        score = len(keys & features) / len(keys | features)
        if score and (score, priority) > best and available.intersection(model["order"]):
            selected, best = (trace, model), (score, priority)
    if selected:
        trace, model = selected
        formatted = _apply(text, model)
        if len(formatted) <= 2000:
            job.result = {**job.result, "description": formatted, **trace}
