"""微信会话、采集和分析接口的响应契约。"""
from pydantic import BaseModel, ConfigDict


class Output(BaseModel):
    model_config = ConfigDict(extra='allow')


class ConversationOutput(Output):
    id: int
    name: str
    kind: str
    customer_ids: list[int]


class ConversationBatchOutput(ConversationOutput):
    message_ids: dict[str, int]


class ConversationExport(Output):
    conversation: ConversationOutput
    messages: list[dict]


class FollowupOutput(Output):
    id: int
    source_customer_no: str | None = None
    conversation_id: int
    customer_id: int | None
    status_code: str | None
    status_label: str | None
    note: str | None
    created_by: str
    created_at: str


class FollowupList(Output):
    customer_disabled: bool = False
    items: list[FollowupOutput]
    total: int
    latest_id: int | None
    current_status_code: str | None
    current_status_label: str | None
    limit: int
    offset: int


class FollowupCreated(FollowupOutput):
    latest_id: int


class RecognitionState(Output):
    voice_enabled: bool
    image_enabled: bool


class Analysis(Output):
    id: int
    summary: str
    evidence_ids: list[int]
    message_ids: list[int]
    manual_summary: str | None
    lead_data: dict | None
    status: str
    kind: str


class AnalysisConfirmation(Output):
    id: int
    manual_summary: str
    manual_confirmed_by: str
    manual_confirmed_at: str


class AnalysisExport(Output):
    version: int
    conversation: dict
    analyses: list[dict]


class MediaStatus(Output):
    id: int
    status: str


class MediaRecognition(Output):
    message_id: int
    status: str
    text: str | None


class RecognitionValue(Output):
    status: str
    text: str | None


class RecognitionResult(Output):
    message_id: int
    voice: RecognitionValue | None
    image: RecognitionValue | None


class AttachmentResult(Output):
    stored: bool


class BatchSettings(Output):
    auto_enabled: bool
    registration_mode: str


class BatchItem(Output):
    conversation_id: int
    status: str
    processed: int
    total: int
    cursor: int
    max_message_id: int | None


class BatchOutput(Output):
    id: int
    status: str
    items: list[BatchItem]
    rule_snapshot: list | dict | None


class BatchCompact(Output):
    id: int
    status: str
    item: BatchItem | None


class BatchList(Output):
    items: list[BatchOutput]


class SyncItem(Output):
    id: int
    source_id: str
    name: str
    kind: str
    requested_since: str
    requested_until: str
    status: str
    submitted_count: int
    first_message_at: int | None
    last_message_at: int | None
    error_code: str | None


class SyncTask(Output):
    id: int
    owner_id: int
    device_id: str
    account: str
    status: str
    created_at: str
    items: list[SyncItem]


class SyncCompact(Output):
    id: int
    item: SyncItem


class SyncList(Output):
    items: list[SyncTask]
    limit: int
    offset: int


class BridgeProof(Output):
    proof: str


class BridgeVerification(Output):
    verified: bool


class AiUsage(Output):
    price_version: str
    next_before_id: int | None
    by_operation: list[dict]
    totals: dict
    recent: list[dict]
