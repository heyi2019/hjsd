"""微信获客分类规则及任务快照。"""
from copy import deepcopy
import re
import unicodedata

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Conflict, Validation
from app.core.security import CurrentUser, PERM_OPTION_SET_MANAGE, PERM_WECHAT_MANAGE, PERM_WECHAT_READ
from app.domain.enums import AuditAction
from app.domain.options import OptionSet
from app.settings.auth.session import require_permissions
from app.shared.audit import record_audit
from app.shared.options.fixed_option_codes import WECHAT_LEAD_RULES_CODE

router = APIRouter(tags=['微信获客规则'])
_CODE = re.compile(r'^[A-Z][A-Z0-9_]{0,31}$')
_DEFAULT_TYPES = [
    {'code': code, 'label': label, 'enabled': True, 'keywords': []}
    for code, label in [('BUY', '买号'), ('SELL', '卖号'), ('CONSIGN', '代挂'), ('COOP', '合作'), ('OTHER', '其他')]
]


def _clean_text(value: str, limit: int) -> str:
    value = value.strip()
    if not value or len(value) > limit or any(unicodedata.category(c).startswith('C') for c in value):
        raise ValueError('内容为空、过长或包含控制字符')
    return value


class BusinessRule(BaseModel):
    model_config = ConfigDict(extra='forbid')
    code: str
    label: str
    enabled: StrictBool
    keywords: list[str] = Field(max_length=20)

    @field_validator('code')
    @classmethod
    def valid_code(cls, value: str) -> str:
        if not _CODE.fullmatch(value):
            raise ValueError('编码须为大写字母开头的 1-32 位字母、数字或下划线')
        return value

    @field_validator('label')
    @classmethod
    def valid_label(cls, value: str) -> str:
        return _clean_text(value, 40)

    @field_validator('keywords')
    @classmethod
    def valid_keywords(cls, values: list[str]) -> list[str]:
        clean = [_clean_text(value, 40) for value in values]
        if len({value.casefold() for value in clean}) != len(clean):
            raise ValueError('关键词不可重复')
        return clean


class LeadRuleState(BaseModel):
    model_config = ConfigDict(extra='forbid')
    revision: int = Field(ge=0, strict=True)
    business_types: list[BusinessRule] = Field(min_length=1, max_length=50)

    @model_validator(mode='after')
    def unique_codes_and_labels(self):
        codes = [rule.code for rule in self.business_types]
        labels = [rule.label.casefold() for rule in self.business_types]
        if len(set(codes)) != len(codes) or len(set(labels)) != len(labels):
            raise ValueError('业务类型编码和名称不可重复')
        return self


class LeadRuleSnapshot(BaseModel):
    model_config = ConfigDict(extra='forbid')
    revision: int = Field(ge=0, strict=True)
    business_types: list[BusinessRule] = Field(max_length=50)

    @model_validator(mode='after')
    def only_enabled_unique_types(self):
        codes = [rule.code for rule in self.business_types]
        if len(set(codes)) != len(codes) or any(not rule.enabled for rule in self.business_types):
            raise ValueError('任务快照业务类型无效')
        return self


class LeadRuleUpdate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    expected_revision: int = Field(ge=0, strict=True)
    business_types: list[BusinessRule] = Field(min_length=1, max_length=50)

    @model_validator(mode='after')
    def unique_codes_and_labels(self):
        LeadRuleState(revision=self.expected_revision, business_types=self.business_types)
        return self


def default_lead_rules() -> dict:
    return {'revision': 0, 'business_types': deepcopy(_DEFAULT_TYPES)}


def _read_state(row: OptionSet | None) -> dict:
    if row is None:
        return default_lead_rules()
    try:
        if not isinstance(row.options, list) or len(row.options) != 1:
            raise ValueError('invalid state')
        return LeadRuleState.model_validate(row.options[0]).model_dump()
    except (ValueError, TypeError) as exc:
        raise Validation('微信获客规则损坏，请联系管理员核对') from exc


def get_lead_rules(db: Session) -> dict:
    return _read_state(db.scalar(select(OptionSet).where(OptionSet.code == WECHAT_LEAD_RULES_CODE)))


def snapshot_lead_rules(db: Session) -> dict:
    state = get_lead_rules(db)
    return {'revision': state['revision'], 'business_types': [rule for rule in state['business_types'] if rule['enabled']]}


@router.get('/wechat/lead-rules', response_model=LeadRuleState)
def read_rules(db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ)):
    return get_lead_rules(db)


@router.put('/wechat/lead-rules', response_model=LeadRuleState)
def save_rules(payload: LeadRuleUpdate, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_OPTION_SET_MANAGE, PERM_WECHAT_READ, PERM_WECHAT_MANAGE)):
    default = default_lead_rules()
    db.execute(insert(OptionSet).values(code=WECHAT_LEAD_RULES_CODE, label='微信获客规则', group='SYSTEM', editable=False, options=[default], created_by=user.username, updated_by=user.username).on_conflict_do_nothing(index_elements=['code']))
    row = db.scalar(select(OptionSet).where(OptionSet.code == WECHAT_LEAD_RULES_CODE).with_for_update().execution_options(populate_existing=True))
    before = _read_state(row)
    if before['revision'] != payload.expected_revision:
        raise Conflict('获客规则已更改，请重新读取')
    after = LeadRuleState(revision=before['revision'] + 1, business_types=payload.business_types).model_dump()
    if not {item['code'] for item in before['business_types']}.issubset({item['code'] for item in after['business_types']}):
        raise Validation('已有业务类型不可删除，请选择停用')
    row.options = [after]
    row.updated_by = user.username
    record_audit(db, action=AuditAction.OPTION_SET_UPDATE, entity_type='wechat_lead_rules', entity_id=WECHAT_LEAD_RULES_CODE, actor=user.username,
                 before={'revision': before['revision'], 'codes': [item['code'] for item in before['business_types']]},
                 after={'revision': after['revision'], 'codes': [item['code'] for item in after['business_types']]})
    return after
