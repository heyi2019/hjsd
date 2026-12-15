"""AI 找号请求/响应模型。"""
from __future__ import annotations

from typing import Annotated

from pydantic import BaseModel, Field, StringConstraints

from app.core.schemas import RequestModel


class FinderFilters(BaseModel):
    """AI 从自然语言解析出的结构化筛选条件（全部可选，空表示不限）。"""

    game: str | None = None
    platform: str | None = None
    region: str | None = None
    price_min: float | None = None
    price_max: float | None = None
    keywords: list[str] = Field(default_factory=list)
    exclude_keywords: list[str] = Field(default_factory=list)


class FinderSearchIn(BaseModel):
    requirement: str = Field(min_length=1, max_length=500, description="自然语言找号要求")
    limit: int = Field(default=20, ge=1, le=100, description="最多返回条数")
    filters: FinderFilters | None = None


ConditionLabel = Annotated[str, StringConstraints(min_length=1, max_length=512, pattern=r"^[^\x00]+$")]


class FinderVerificationIn(RequestModel):
    """列表已有的文本证据分类；得分和图鉴结论仅由后端生成。"""

    matched_conditions: list[ConditionLabel] = Field(max_length=128)
    missed_conditions: list[ConditionLabel] = Field(max_length=128)
    unverified_conditions: list[ConditionLabel] = Field(max_length=128)


class FinderMatch(BaseModel):
    match_score: int | None = Field(description="要求命中度百分比；存在待核实条件时为空")
    matched_conditions: list[str] = Field(default_factory=list, description="命中的条件")
    missed_conditions: list[str] = Field(default_factory=list, description="未命中的条件")
    unverified_conditions: list[str] = Field(default_factory=list, description="无法仅凭现有信息确认的条件")


class FinderPriceBasis(BaseModel):
    """有详情证据的比价维度，指定配置以本次已核对的条件为准。"""
    area: str
    server: str
    identity: str


class FinderItem(FinderMatch):
    preferences: list[str] = Field(default_factory=list)
    price_basis: FinderPriceBasis | None = None
    id: int
    title: str
    price: str
    sub_title: str
    skin_count: int | None = Field(default=None, description="商品中明确提供的皮肤总数，无法确认时为空")
    image: str | None = None
    source_url: str


class FinderSearchOut(BaseModel):
    filters: FinderFilters
    items: list[FinderItem]
    scanned: int = Field(description="本次扫描的候选商品数")
    matched: int = Field(description="命中条件的候选总数（不受返回条数 limit 截断）")
    ai_parsed: bool = Field(description="筛选条件是否由 AI 解析（False 表示降级为关键词匹配）")
    notice: str | None = None


class PropertyPair(BaseModel):
    name: str
    value: str


class CollectionEvidence(BaseModel):
    name: str
    owned: int
    total: int
    complete: bool | None
    terms: list[str]


class FinderDetailOut(BaseModel):
    collections: list[CollectionEvidence] = Field(default_factory=list)
    id: int
    game: str
    area: str
    server: str
    price: str
    status: str
    title: str
    description: str
    cover: str | None = None
    screenshots: list[str] = Field(default_factory=list)
    properties: list[PropertyPair] = Field(default_factory=list)
    safety: list[PropertyPair] = Field(default_factory=list)
    listed_at: str | None = None
    source_url: str


class FinderVerifiedDetailOut(FinderDetailOut):
    verification: FinderMatch
    price_basis: FinderPriceBasis | None = None
