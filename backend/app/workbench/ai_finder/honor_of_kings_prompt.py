"""王者荣耀业务找号的标注规则和第三轮试用的六条合成示例。"""
import json

GAME = "王者荣耀"
MAX_TOKENS = 1000

_RULES = """王者荣耀找号条件的标注规则（由历史纠正记录归纳，优先于简称表）：
明确要求同时拥有某英雄与某皮肤时分别标记，例如“小乔和天鹅之梦都要”写成 ["必须:小乔","必须:天鹅之梦"]。仅说明皮肤归属时不额外要求英雄。最好、优先等偏好不标为必须。
先判断满皮的范围。“全英雄满皮”记为 ["全英雄","全皮肤"]。某英雄的满皮、全皮肤、皮肤齐全只写一项“英雄标准名全皮”。指定多个英雄时每个单独写，不能拆成英雄名和满皮两项。独立要求全英雄时保留全英雄。不得在范围不清时猜测整号满皮。
“不要求、无需、无所谓”表示不限，从包含和排除中都省略该条件。“必须有”把对应的每一项标记为“必须:标准词”，包括英雄全皮；可选项不加。多选一分成多个普通关键词。皮肤数量下限写“皮肤至少500个”，偏好写“皮肤偏好500个”，两者同时存在分别保留。区服写成“28区”，省略“限定”等修饰语。只取本次输入条件。"""

# 仅允许这些已核对的合成内容跨请求复用，不把相似客户原话或改写后的标注加入示例。
_EXAMPLES = (
    ("王者荣耀，想要全英雄满皮，苹果微信，预算两万", ["全英雄", "全皮肤"], []),
    ("安卓微信找王者，要全英雄，但只有露娜需要满皮，最高6000", ["全英雄", "露娜全皮"], []),
    ("王者荣耀，必须有小乔满皮，不要二次，苹果微信", ["必须:小乔全皮"], ["二次人脸"]),
    ("找王者的，瑶和大乔都要满皮，别的随便，最高6500", ["瑶全皮", "大乔全皮"], []),
    ("安卓Q找王者荣耀，不需要满皮，有白虎志就可以了，1500以内", ["白虎志"], []),
    ("苹果Q王者荣耀，预算4500，至少有350个皮肤，最好能有500个", ["皮肤至少350个", "皮肤偏好500个"], []),
)


def guide(rows: list[dict], requirement: str) -> str:
    """按训练库当前启用状态筛选示例。相同原话已由通用训练逻辑提供完整答案。"""
    approved = {row["requirement"]: row.get("expected") or {} for row in rows
                if row.get("purpose") == "train" and row.get("status") == "approved"}
    target = "".join(requirement.split()).casefold()
    examples = []
    for text, positive, negative in _EXAMPLES:
        expected = approved.get(text)
        if not expected or target == text.casefold():
            continue
        if (expected.get("game") == GAME and expected.get("keywords") == positive
                and expected.get("exclude_keywords", []) == negative):
            examples.append((text, positive, negative))
    if not examples:
        return _RULES
    return (_RULES + "\n以下为历史合成样本的关键词标注示例，只参考表达与标注关系，不带入其他要求。\n"
            + json.dumps(examples, ensure_ascii=False))
