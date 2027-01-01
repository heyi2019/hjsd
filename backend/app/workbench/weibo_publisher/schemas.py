"""扩展与 ERP 交换商品资料的字段白名单。"""
from __future__ import annotations

import re
from base64 import b64decode
from io import BytesIO
from time import time_ns
from typing import Annotated, Literal, Self

from PIL import Image
from pydantic import AfterValidator, ConfigDict, Field, model_validator
from pydantic.alias_generators import to_camel

from app.core.money import require_positive
from app.core.schemas import RequestModel


def _timestamp(value: int) -> int:
    # 允许旧扩展首次导入版本 0，限制客户端时钟偏差，避免未来版本长期阻塞同步。
    if value > time_ns() // 1_000_000 + 300_000:
        raise ValueError("商品时间超出允许范围，请核对本机时钟")
    return value


def _plain(value: str) -> str:
    if "\x00" in value or re.search(r"(?i)://|//[a-z0-9]|www\.|(?:data|blob|javascript|mailto):", value):
        raise ValueError("商品字段仅允许普通文本，不能包含链接或图片数据")
    return value


def _price(value: str) -> str:
    return str(require_positive(value))


Goods = Annotated[str, Field(pattern=r"^[0-9]{1,18}$")]
Millis = Annotated[int, Field(ge=0), AfterValidator(_timestamp)]
Text = Annotated[str, Field(max_length=256), AfterValidator(_plain)]
Price = Annotated[str, Field(pattern=r"^[0-9]{1,16}(?:\.[0-9]{1,2})?$"), AfterValidator(_price)]


class _Fields(RequestModel):
    model_config = ConfigDict(alias_generator=to_camel, strict=True)


class Capture(_Fields):
    synced_at: Millis
    captured_at: Millis | None = None
    price_updated_at: Millis | None = None
    original: Price | None = None
    cost: Price | None = None
    display: Price | None = None
    game: Text | None = None
    camp: Text | None = None
    listed_at: Text | None = None
    shelf_status: Text | None = None
    sync_issue: Text | None = None


class Product(_Fields):
    updated_at: Millis
    code: Text | None = None
    peer_code: Text | None = None
    camp: Text | None = None
    floor_price: Price | None = None
    floor_price_auto: bool | None = None
    system: Text | None = None
    peer: Text | None = None
    crab: Text | None = None
    private_price: Price | None = None
    platform: Text | None = None
    price: Price | None = None


class ProductItem(_Fields):
    goods: Goods
    capture: Capture | None = None
    product: Product | None = None

    @model_validator(mode="after")
    def require_source(self) -> Self:
        if self.capture is None and self.product is None:
            raise ValueError("至少提供采集资料或商品档案")
        return self


class SyncRequest(_Fields):
    items: list[ProductItem] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def distinct_goods(self) -> Self:
        if len({item.goods for item in self.items}) != len(self.items):
            raise ValueError("同批商品编号不能重复")
        return self


class ReadRequest(_Fields):
    alert_id: Text = Field(min_length=1, max_length=36)


class EditRequest(_Fields):
    expected_version: Millis | None
    expected_cost: Price | None
    code: Annotated[str, Field(pattern=r"^[A-Z]{1,10}[0-9]{1,12}$")]
    peer: Text | None
    peer_code: Text | None
    private_price: Price | None
    price: Price | None


class PriceChange(_Fields):
    label: Literal["原价", "折后提货价", "展示价"]
    before: Price
    after: Price
    delta: str


class PriceAlert(_Fields):
    id: str
    at: int
    changes: list[PriceChange]


class ProductOut(ProductItem):
    price_alert: PriceAlert | None = None


class ProductsOut(_Fields):
    items: list[ProductOut]


# ── 工作台状态后端化 ──────────────────────────────────────────────────────
# 扩展以整份 chrome.storage 快照读写，后端同步沿用「一次拉取、一次提交」语义。
# 身份/状态/金额用独立列，其余原样存 payload，随扩展演进零损搬运。

JobStatus = Literal["ready", "paused", "unknown", "sent", "preview", "duplicate"]
Uuid = Annotated[str, Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")]


class JobIn(_Fields):
    id: Uuid
    goods: Goods
    code: Annotated[str, Field(pattern=r"^[A-Z]{1,10}[0-9]{1,12}$")]
    status: JobStatus
    batch: Uuid
    price: Price | None = None
    payload: dict = Field(default_factory=dict)


class ArchiveIn(_Fields):
    goods: Goods
    code: Annotated[str, Field(pattern=r"^[A-Z]{1,10}[0-9]{1,12}$")]
    revision: Uuid
    count: Annotated[int, Field(ge=0, le=200)]
    payload: dict = Field(default_factory=dict)


class CaptureIn(_Fields):
    goods: Goods
    synced_at: Millis
    payload: dict = Field(default_factory=dict)


class AssetIn(_Fields):
    storage_key: Annotated[str, Field(min_length=1, max_length=64)]
    images: list[Annotated[str, Field(max_length=24 * 1024 * 1024)]] = Field(max_length=200)


class SettingsIn(_Fields):
    interval: Annotated[str, Field(pattern=r"^[0-9]{1,5}$")] = "60"
    daily: Annotated[str, Field(pattern=r"^[0-9]{1,4}$")] = "10"
    topics: Annotated[str, Field(max_length=8000)] = ""
    next_code: Annotated[str, Field(pattern=r"^[A-Z]{1,10}[0-9]{1,12}$")] = "YYW001"
    markup: dict | None = None
    collection_plan: dict | None = None
    collection_report: Annotated[str, Field(max_length=2000)] = ""


class SettingsUpdate(_Fields):
    revision: Uuid
    settings: SettingsIn


class AssetRequest(_Fields):
    revision: Uuid
    goods: list[Goods] = Field(min_length=1, max_length=2000)


class StateIn(_Fields):
    # 首次同步传 null；后续必须带回上次响应里的 revision，不一致即冲突。
    revision: Uuid | None = None
    jobs: list[JobIn] = Field(max_length=2000, default_factory=list)
    archives: list[ArchiveIn] = Field(max_length=2000, default_factory=list)
    captures: list[CaptureIn] = Field(max_length=2000, default_factory=list)
    assets: list[AssetIn] = Field(max_length=2000, default_factory=list)
    settings: SettingsIn = Field(default_factory=SettingsIn)

    @model_validator(mode="after")
    def distinct_keys(self) -> Self:
        if len({item.id for item in self.jobs}) != len(self.jobs):
            raise ValueError("同批任务 id 不能重复")
        for rows, key in ((self.archives, "goods"), (self.captures, "goods"), (self.assets, "storage_key")):
            values = [getattr(item, key) for item in rows]
            if len(set(values)) != len(values):
                raise ValueError("同批" + key + "不能重复")
        if len({item.batch for item in self.jobs}) > 500:
            raise ValueError("单次同步的配图批次过多")
        return self


class StateOut(_Fields):
    revision: str
    jobs: list[dict]
    archives: list[dict]
    captures: list[dict]
    assets: list[dict]
    settings: dict


# ── ERP 铺货任务 ────────────────────────────────────────────────────────

CommandAction = Literal[
    "collect", "recheck", "syncPrice", "syncInventory", "enqueue", "enqueueReviewed", "collage", "generateCopy",
    "publish", "lookup", "resolve", "verifyPublication", "findPost",
]

class LoginPointer(_Fields):
    kind: Literal["down", "move", "up", "cancel"]
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class WebsiteRequest(_Fields):
    platform: Literal["merchant", "weibo"]


class LoginViewRequest(WebsiteRequest):
    remote: Literal[True] = True
    window: str = Field(pattern=r"^[a-f0-9]{32}$")
    mode: Literal["open", "check", "close", "status"]
    moves: list[LoginPointer] | None = Field(default=None, min_length=1, max_length=32)
    pointer: LoginPointer | None = None
    key: str | None = Field(default=None, pattern=r"^([0-9]|Backspace|Delete|Tab|ArrowLeft|ArrowRight)$")

    @model_validator(mode="after")
    def only_merchant_input(self):
        if self.moves:
            if (self.platform != "merchant" or self.mode != "check"
                    or self.pointer or self.key or any(point.kind != "move" for point in self.moves)):
                raise ValueError("只允许转发云端氪金联盟登录页的连续拖动")
        if self.key is not None or self.pointer:
            if self.platform != "merchant" or self.mode != "check" or (self.key and self.pointer):
                raise ValueError("仅氪金联盟官网窗口接受手动输入")
        return self


class ApprovedRef(_Fields):
    goods: Goods
    version: Uuid


class ApprovedBatch(_Fields):
    revision: Uuid
    items: list[ApprovedRef] = Field(min_length=1, max_length=2000)
    topics: str = Field(min_length=1, max_length=8000)


class ReviewSource(_Fields):
    task: int = Field(gt=0, le=2147483647)
    label: str = Field(min_length=1, max_length=40)


class ReviewRecheck(ReviewSource):
    revision: Uuid
    auto_approve: bool
    refreshed: list[Goods] | None = Field(default=None, min_length=1, max_length=1000)


class MissingImages(_Fields):
    revision: Uuid
    missing_goods: Annotated[str, Field(pattern=r"^[0-9]{4,18}$")]


class CommandRequest(_Fields):
    action: CommandAction
    payload: dict = Field(default_factory=dict)

    @model_validator(mode="after")
    def approved_only(self) -> Self:
        if self.action == "syncInventory" and self.payload:
            raise ValueError("助手库存只能由当前连接的微博助手提供")
        if self.action == "collect" and self.payload.get("batch", False) is not False:
            raise ValueError("请先采集并保存审核，再通过已通过入队提交商品")
        if self.action == "recheck":
            model = MissingImages if "missingGoods" in self.payload else ReviewRecheck
            self.payload = model.model_validate(self.payload).model_dump(by_alias=True, exclude_none=True)
        if self.action == "enqueueReviewed":
            batch = ApprovedBatch.model_validate(self.payload)
            if len({ref.goods for ref in batch.items}) != len(batch.items):
                raise ValueError("请勿重复提交同一件商品")
            if not batch.topics.split() or any(not re.fullmatch(
                r"https://(?:www\.)?weibo\.com/p/100808[0-9a-fA-F]{32}/?", url
            ) for url in batch.topics.split()):
                raise ValueError("请填写微博超话主页完整链接")
        return self


class CommandOut(_Fields):
    id: int
    action: str
    status: str
    payload: dict
    progress: dict | None = None
    result: dict | None = None
    error: str
    attempt: int


class CommandsOut(_Fields):
    items: list[CommandOut]


def _game_image(value: str) -> str:
    prefix = "data:image/jpeg;base64,"
    if not value.startswith(prefix):
        raise ValueError("只允许 JPEG 游戏截图")
    try:
        with Image.open(BytesIO(b64decode(value[len(prefix):], validate=True)), formats=["JPEG"]) as image:
            if not (480 <= image.width <= 1920 and 240 <= image.height < image.width):
                raise ValueError("游戏截图尺寸错误")
            image.load()
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        raise ValueError("游戏截图格式错误") from exc
    return value


class ChromeRow(_Fields):
    goods: Annotated[str, Field(pattern=r"^[0-9]{4,18}$")]
    cost: Price
    game: Annotated[Text, Field(pattern=r"^王者荣耀($|[ /])", max_length=48)] | None = None
    camp: Annotated[str, Field(pattern=r"^[0-9]{4,18}$")] | None = None
    listed_at: Annotated[str, Field(pattern=r"^[0-9年月日时分秒T\s\-/:.]{1,48}$")] | None = None
    original: Price | None = None
    display: Price | None = None
    title: Annotated[str, Field(min_length=1, max_length=5000), AfterValidator(_plain)] | None = None
    images: list[Annotated[str, Field(max_length=4 * 1024 * 1024), AfterValidator(_game_image)]] = Field(
        default_factory=list, max_length=100)
    filtered: Annotated[int, Field(ge=0, le=100)] = 0

    @model_validator(mode="after")
    def complete_details(self) -> Self:
        if self.images and (not self.title or not self.title.strip() or not self.game):
            raise ValueError("有截图时须提供游戏和商品描述")
        return self


class ChromePage(_Fields):
    retry: ReviewSource | None = None
    revision: Annotated[str, Field(min_length=36, max_length=36)]
    items: list[ChromeRow] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def distinct_goods(self) -> Self:
        if self.retry and any(not item.images for item in self.items):
            raise ValueError("异常重采须包含游戏截图")
        if sum(len(image) for item in self.items for image in item.images) > 16 * 1024 * 1024:
            raise ValueError("本批截图过大")
        if len({item.goods for item in self.items}) != len(self.items):
            raise ValueError("同页商品编号不能重复")
        return self


class ReviewDraft(_Fields):
    goods: Goods
    version: Uuid | None = None
    code: Annotated[str, Field(pattern=r"^[A-Z]{1,10}[0-9]{1,12}$")]
    price: Annotated[str, Field(pattern=r"^(?:[0-9]{1,9}\.[0-9]{2})?$")]
    text: Annotated[str, Field(max_length=10000), AfterValidator(_plain)]
    selected: list[Annotated[int, Field(strict=True, ge=0, lt=200)]] = Field(max_length=200)
    decision: Literal["待审核", "已通过", "需修改"]
    current: bool = False

    @model_validator(mode="after")
    def validate_review(self) -> Self:
        if self.selected != sorted(set(self.selected)):
            raise ValueError("请按原顺序选择配图，不得重复")
        if self.decision == "已通过" and (not self.selected or not self.text.strip() or not self.price):
            raise ValueError("通过审核需要有效的售价、文案和配图")
        return self


class ReviewBatch(_Fields):
    revision: Uuid
    items: list[ReviewDraft] = Field(min_length=1, max_length=2000)

    @model_validator(mode="after")
    def distinct_reviews(self) -> Self:
        if len({item.goods for item in self.items}) != len(self.items) or sum(item.current for item in self.items) != 1:
            raise ValueError("审核商品不能重复，且需指定当前商品")
        return self
