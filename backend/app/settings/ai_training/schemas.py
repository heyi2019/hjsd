"""专项训练的输入与返回契约。"""
from typing import Literal, Self

from pydantic import ConfigDict, Field, model_validator

from app.core.schemas import DatabaseId, RequestModel


class SampleContent(RequestModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    game_id: DatabaseId | None = None
    feedback: Literal["adopt", "correct", "sample"]
    input: str = Field(min_length=1, max_length=2000)
    output: str = Field(min_length=1, max_length=4000)
    correction: str = Field(default="", max_length=4000)

    @model_validator(mode="after")
    def validate_feedback(self) -> Self:
        if any("\x00" in value for value in (self.input, self.output, self.correction)):
            raise ValueError("样本不能包含空字符")
        if self.feedback == "correct" and (not self.correction or self.correction == self.output):
            raise ValueError("请填写与原结果不同的纠正内容")
        if self.feedback == "adopt" and self.correction:
            raise ValueError("采纳原结果时请清空纠正内容")
        return self


class CreateSample(SampleContent):
    request_id: str = Field(min_length=1, max_length=80, pattern=r"^[!-~]+$")


class UpdateSample(SampleContent):
    version: int = Field(ge=1, strict=True)


class ReviewSample(RequestModel):
    version: int = Field(ge=1, strict=True)
    status: Literal["approved", "withdrawn"]


class EvaluateSample(RequestModel):
    version: int = Field(ge=1, strict=True)
    accurate: bool = Field(strict=True)


class SampleOut(UpdateSample):
    id: str
    status: Literal["pending", "approved", "withdrawn"]
    accurate: bool | None
    updated_at: str
    updated_by: str


class ImportedSample(SampleContent):
    feature: Literal["finder", "acquisition", "artwork", "description"]
    game_id: None = None
    game: str | None
    status: Literal["pending", "approved", "withdrawn"] = "approved"
    accurate: bool | None = Field(default=None, strict=True)


class SampleImport(RequestModel):
    items: list[ImportedSample] = Field(min_length=1, max_length=10000)
