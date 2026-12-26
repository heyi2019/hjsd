import { isAxiosError } from "axios";
import { clearApiCache } from "./client";

export type CreatedDateFilter = { created_from?: string; created_to?: string };
export type MergeRevisions = { expected_source_revision: string; expected_target_revision: string };

// 写入冲突意味着本地所见资料已过期。重新核对必须等服务端返回新数据。
export function recheckConflict(error: unknown): never {
  if (isAxiosError(error) && error.response?.status === 409) clearApiCache();
  throw error;
}
