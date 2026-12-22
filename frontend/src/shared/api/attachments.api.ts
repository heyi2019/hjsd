import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import type { OrderAttachment as AttachmentFile } from "./types/order-events";

/** 通用业务附件接口：凭证按实体类型 + 实体编号关联（流水用 flow_no，对账用记录 id）。 */
export const attachmentsApi = {
  list: (entityType: string, entityId: string) =>
    api.get<{ items: AttachmentFile[]; total: number }>("/attachments", {
      params: { entity_type: entityType, entity_id: entityId },
      bypassCache: true,
    } as CacheAwareRequestConfig).then((r) => r.data.items),
  download: (id: number) =>
    api.get<Blob>(`/attachments/${id}/download`, {
      responseType: "blob", bypassCache: true,
    } as CacheAwareRequestConfig).then((r) => r.data),
  /** 本地 OCR 识别凭证图金额，供录入时辅助回填/校对。 */
  recognizeAmount: (image: string, signal?: AbortSignal) =>
    api.post<{ text: string; amounts: string[] }>("/attachments/ocr", { image }, { signal }).then((r) => r.data),
};
