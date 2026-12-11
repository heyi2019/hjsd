"""微信归档请求结构。"""
from typing import Literal
from pydantic import BaseModel, Field


class MessageIn(BaseModel):
    server_id: str = Field(min_length=1, max_length=128)
    sent_at: int = Field(ge=1)
    sender: str = Field(min_length=1, max_length=128)
    kind: str = Field(min_length=1, max_length=32)
    content: str = Field(max_length=50000)


class ImportIn(BaseModel):
    account: str = Field(min_length=1, max_length=128)
    conversation: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=200)
    kind: Literal["PRIVATE", "GROUP"]
    messages: list[MessageIn] = Field(max_length=500)


class CustomerLinks(BaseModel):
    customer_ids: list[int] = Field(max_length=100)
    expected_customer_ids: list[int] = Field(max_length=100)
