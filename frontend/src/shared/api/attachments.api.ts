import { api, captureApiSession } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import type { OrderAttachment as AttachmentFile } from "./types/order-events";

// 同一帧内的列表单元格合并读取。只保留待发送队列，不跨登录或工作室缓存附件。
type ProofRequest = {
  id: string; current: () => boolean;
  resolve: (files: AttachmentFile[]) => void; reject: (cause: unknown) => void;
};
const queues = new Map<string, ProofRequest[]>();

async function flushProofs(type: string, queue: ProofRequest[]) {
  queues.delete(type);
  const active = queue.filter(item => item.current());
  for (const item of queue) if (!item.current()) item.resolve([]);
  for (let start = 0; start < active.length; start += 100) {
    const batch = active.slice(start, start + 100);
    const params = new URLSearchParams({ entity_type: type });
    for (const id of new Set(batch.filter(item => item.current()).map(item => item.id))) params.append("entity_id", id);
    try {
      const files = params.has("entity_id") ? (await api.get<{ items: AttachmentFile[] }>("/attachments/proofs",
        { params, bypassCache: true } as CacheAwareRequestConfig)).data.items : [];
      for (const item of batch) item.resolve(item.current() ? files.filter(file => file.entity_id === item.id) : []);
    } catch (error) {
      for (const item of batch) item.reject(error);
    }
  }
}

/** 通用业务附件接口：凭证按实体类型 + 实体编号关联（流水用 flow_no，对账用记录 id）。 */
export const attachmentsApi = {
  proofs: (type: string, id: string) => new Promise<AttachmentFile[]>((resolve, reject) => {
    const queue = queues.get(type) ?? [];
    if (!queue.length) {
      queues.set(type, queue);
      queueMicrotask(() => void flushProofs(type, queue));
    }
    queue.push({ id, current: captureApiSession(), resolve, reject });
  }),
  addPaymentProof: (number: string, content_base64: string) =>
    api.post<AttachmentFile>(`/attachments/cashflow/${encodeURIComponent(number)}/proof`, { content_base64 }).then(r => r.data),
  savedProof: (id: number) => api.get<AttachmentFile & { can_edit: boolean }>(`/attachments/${id}/proof`,
    { bypassCache: true } as CacheAwareRequestConfig).then(r => r.data),
  replaceProof: (id: number, content_base64: string) =>
    api.put<AttachmentFile>(`/attachments/${id}/proof`, { content_base64 }).then(r => r.data),
  deleteProof: (id: number) => api.delete(`/attachments/${id}`),
  thumbnail: (id: number, signal: AbortSignal) =>
    api.get<Blob>(`/attachments/${id}/thumbnail`, {
      responseType: "blob", bypassCache: true, signal,
    } as CacheAwareRequestConfig).then(r => r.data),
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
    api.post<{ text: string; amounts: string[]; requires_confirmation?: boolean }>(
      "/attachments/ocr", { image }, { signal, timeout: 25_000, readOnlyPost: true } as CacheAwareRequestConfig,
    ).then((r) => r.data),
};
