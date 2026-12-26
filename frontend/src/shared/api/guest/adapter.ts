import { today as localToday } from "../../lib/format";
import { FollowupConflict } from "./installmentFollowups";
import { finance } from "./finance";
import { AxiosError, type AxiosAdapter } from "axios";
import type { DemoOrder } from "../guest.api";
import { createLedger } from "./ledger";
import { read } from "./queries";

// 唯一出口为本页账本。未知请求直接拒绝，不尝试 HTTP。
export function createGuestAdapter(seed: DemoOrder[]): AxiosAdapter {
  const base = createLedger(seed);
  const book = finance(base.entries, localToday());
  const ledger = { ...base, book };
  return async config => {
    const path = (config.url ?? "").replace(/^\//, "");
    const response = { config, headers: {}, status: 200, statusText: "OK" };
    try {
      const body = config.data == null ? {} : JSON.parse(config.data);
      const data = config.method === "get" ? read(ledger, path, config.params ?? {})
        : config.method === "post" ? book.write(path, body) ?? ledger.write(path, body)
        : config.method === "patch" ? book.updateRebate(path, body) : undefined;
      if (data === undefined) throw new Error("此功能暂未开放体验");
      return { ...response, data: structuredClone(data) };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "体验数据不可用";
      const conflict = cause instanceof FollowupConflict;
      throw new AxiosError(message, "ERR_BAD_REQUEST", config, undefined,
        { ...response, status: conflict ? 409 : 422, data: { code: conflict ? "CONFLICT" : "VALIDATION", message } });
    }
  };
}
