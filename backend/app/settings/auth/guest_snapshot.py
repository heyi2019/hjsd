"""本地体验和独立游客站共用固定的虚构订单，不读取业务数据。"""
from random import Random


_GAMES = ("王者荣耀", "和平精英", "无畏契约", "英雄联盟")
_CUSTOMERS = tuple(first + last for first in "星小青晴云秋晨月林南北夏清白风雪" for last in "河鹿禾川海舟山岚溪雨")


def snapshot(remaining: int) -> dict:
    # 独立随机源保证不同邀请码和重复访问看到同一批样例。
    rng = Random(20261223)
    customers = list(_CUSTOMERS) + rng.choices(_CUSTOMERS, k=750 - len(_CUSTOMERS))
    rng.shuffle(customers)
    # 各业务均为 80% 已售，保证按类型筛选时都有在库样例。
    records = []
    for code, size in (("HS", 600), ("TH", 250), ("DG", 150)):
        stock = set(rng.sample(range(1, size + 1), size // 5))
        for index in range(1, size + 1):
            party = f"模拟供货方{index % 16 + 1:02d}" if code == "TH" else customers.pop()
            buy = 0 if code == "DG" else rng.randint(50, 680) * 10
            sold = index not in stock
            receipt = (rng.randint(3, 50) * 10 if code == "DG" else buy + rng.randint(-15, 75) * 10) if sold else 0
            # 第五列为实际回款。代挂成交价单独记录，不能作为收入。
            price = rng.randint(70, 880) * 10 if code == "DG" and sold else receipt
            records.append([f"{code}{index:04d}", rng.choice(_GAMES), party, buy, receipt,
                            "已售出" if sold else "在库", price])
    rng.shuffle(records)
    return {"seconds": min(remaining, 1800), "orders": records}
