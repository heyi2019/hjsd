"""微信归档请求结构。"""
from typing import Literal

from pydantic import BaseModel, Field

from app.core.schemas import RequestModel

MAX_BATCH_CONVERSATIONS = 1000


class ConversationFilters(RequestModel):
    conversation_id: int | None = Field(default=None, gt=0, le=9223372036854775807)
    keyword: str | None = Field(default=None, max_length=128)
    message_keyword: str | None = Field(default=None, min_length=1, max_length=128, pattern=r"^[^\x00]+$")
    last_message_from: int | None = Field(default=None, ge=0, le=253402300799)
    last_message_to: int | None = Field(default=None, ge=0, le=253402300799)
    kind: Literal["PRIVATE", "GROUP"] | None = None
    linked: bool | None = None
    owner_id: int | None = Field(default=None, gt=0)
    customer_id: int | None = Field(default=None, gt=0)
    followup_state: Literal['UNRECORDED', 'UNSET', 'SET'] | None = None
    followup_status: str | None = Field(default=None, min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')
    business_type: str | None = Field(default=None, min_length=1, max_length=32, pattern=r'^[A-Z][A-Z0-9_]*$')
    intention: Literal['HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'] | None = None


class ConversationPage(ConversationFilters):
    limit: int = Field(default=100, ge=1, le=500)
    offset: int = Field(default=0, ge=0)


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


class ContactPreview(BaseModel):
    model_config = {"extra": "forbid", "str_strip_whitespace": True}
    source_id: str = Field(max_length=128, pattern=r"^wxid_[a-zA-Z0-9]+$")


class ContactLink(ContactPreview):
    account: str = Field(min_length=1, max_length=128, pattern=r"^[a-zA-Z0-9_-]+$")
    name: str = Field(min_length=1, max_length=200, pattern=r"^[^\x00]+$")
    customer_id: int | None = Field(default=None, gt=0, le=9223372036854775807, strict=True)


class CustomerLinks(BaseModel):
    customer_ids: list[int] = Field(max_length=100)
    expected_customer_ids: list[int] = Field(max_length=100)
