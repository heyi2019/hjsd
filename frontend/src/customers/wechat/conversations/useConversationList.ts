import { useCallback, useEffect, useState } from "react";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { wechatApi, type ConversationFilters, type WechatConversation } from "@/shared/api/wechat.api";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";

export function useConversationList(active: boolean, filters: ConversationFilters, page: number, defaultSize?: number | null) {
  const [rows, setRows] = useState<WechatConversation[]>([]);
  const [total, setTotal] = useState(0);
  const [selectedSize, setPageSize] = useState<number>();
  const pageSize = selectedSize ?? defaultSize ?? 20;
  const [error, setError] = useState<NormalizedError | null>(null);
  const [loading, setLoading] = useState(false);
  const request = useRecoverableQuery(active);
  const load = useCallback(async () => {
    const token = request.start();
    setLoading(true);
    setError(null);
    try {
      const data = await wechatApi.list({ limit: pageSize, offset: (page - 1) * pageSize, ...filters });
      if (!request.isCurrent(token)) return;
      setRows(data.items);
      setTotal(data.total);
    } catch (err) {
      request.onFailure(token, err, load);
      if (!request.isCurrent(token)) return;
      setRows([]);
      setTotal(0);
      setError(normalizeError(err));
    } finally {
      if (request.isCurrent(token)) setLoading(false);
    }
  }, [request, page, pageSize, filters]);

  useEffect(() => {
    if (active) void load();
    else request.invalidate();
  }, [active, load, request]);

  return { rows, total, pageSize, setPageSize, error, loading, load };
}
