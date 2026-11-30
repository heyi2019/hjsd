"""options.schemas：选项词典的请求/响应模型。"""
from __future__ import annotations

from typing import Annotated, Any, List, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_serializer

OptionSetLabel = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128, pattern=r"^[^\x00]*$")]
OptionSetGroup = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64, pattern=r"^[^\x00]*$")]
OptionSetDescription = Annotated[str, StringConstraints(pattern=r"^[^\x00]*$")]


class OptionItem(BaseModel):
    """单个选项的 value/label；value 为后端枚举码或字典键，label 为展示名。"""

    model_config = ConfigDict(extra="forbid")

    value: str
    label: str
    behavior: Literal["OTHER", "COMPENSATION"] | None = None

    @model_serializer(mode="wrap")
    def omit_empty_behavior(self, handler: Any) -> dict[str, Any]:
        result = handler(self)
        if result.get("behavior") is None:
            result.pop("behavior", None)
        return result


class BusinessDictionaryOut(BaseModel):
    overrides: dict[str, str]
    revision: str


class BusinessDictionaryUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    overrides: dict[str, str] = Field(max_length=256)
    expected_revision: str = Field(min_length=64, max_length=64, pattern=r"^[0-9a-f]{64}$")

    @field_validator("overrides")
    @classmethod
    def validate_overrides(cls, values: dict[str, str]) -> dict[str, str]:
        for key, value in values.items():
            if not key.strip() or len(key) > 128 or any(ord(char) < 32 for char in key):
                raise ValueError("说明字段键不合法")
            if "\x00" in value:
                raise ValueError("说明不能包含空字符")
            if not value.strip() or len(value) > 2000:
                raise ValueError("说明不能为空且不能超过 2000 字")
        return values


class OptionItemCreate(BaseModel):
    """新增字典项时只提交名称，稳定编码由服务端分配。"""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    label: str = Field(min_length=1, max_length=128, pattern=r"^[^\x00]*$")


class CustomDictionaryCreate(BaseModel):
    """自定义字典必须关联已有的选择型扩展字段。"""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    label: str = Field(min_length=1, max_length=128, pattern=r"^[^\x00]*$")
    field_id: int = Field(gt=0)


class CustomDictionaryField(BaseModel):
    field_id: int
    order_type_code: str
    field_key: str
    field_label: str
    scope_label: str
    field_type: str
    is_active: bool


class CustomDictionaryOut(CustomDictionaryField):
    label: str


class CustomDictionaryCatalog(BaseModel):
    items: list[CustomDictionaryOut]
    available_fields: list[CustomDictionaryField]


class OptionSetOut(BaseModel):
    """选项词典输出；options 为 [{value,label}]。"""

    model_config = ConfigDict(from_attributes=True, extra="forbid")

    id: int
    code: str
    label: str
    group: str
    editable: bool
    options: List[OptionItem] | None = None
    description: str | None = None

class OptionSetListOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: List[OptionSetOut]


class OptionSetCreate(BaseModel):
    """新建选项词典。"""

    model_config = ConfigDict(extra="forbid")

    code: str = Field(min_length=1, max_length=64)
    label: OptionSetLabel
    group: OptionSetGroup = "GENERAL"
    editable: bool = True
    options: List[OptionItem] = []
    description: OptionSetDescription | None = None

    @field_validator("code")
    @classmethod
    def validate_code(cls, value: str) -> str:
        if value != value.strip():
            raise ValueError("字典编码首尾不能有空白")
        if ":" in value:
            raise ValueError("字典编码不能包含冒号")
        if "\x00" in value:
            raise ValueError("字典编码不能包含空字符")
        return value


class OptionSetUpdate(BaseModel):
    """更新选项词典（部分字段）。"""

    model_config = ConfigDict(extra="forbid")

    label: OptionSetLabel | None = None
    group: OptionSetGroup | None = None
    editable: bool | None = None
    options: List[OptionItem] | None = None
    expected_options: List[OptionItem] | None = None
    description: OptionSetDescription | None = None


__all__ = [
    "OptionItem",
    "OptionItemCreate",
    "CustomDictionaryCreate",
    "CustomDictionaryField",
    "CustomDictionaryOut",
    "CustomDictionaryCatalog",
    "OptionSetOut",
    "OptionSetListOut",
    "OptionSetCreate",
    "OptionSetUpdate",
]
