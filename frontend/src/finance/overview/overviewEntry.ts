import { captureReadScope } from "@/shared/api/client";
import { poolsApi } from "@/shared/api/pools.api";
import { createEntryRead } from "@/shared/state/entryRead";

const entry = createEntryRead<Awaited<ReturnType<typeof poolsApi.overview>>>("/funds");

// 触屏按下时开始读取，只有紧接着的同一账号、工作室、写入版本的点击可以接手。
export function beginOverviewPress() {
  const current = captureReadScope();
  const expires = performance.now() + 500;
  let pending: ReturnType<typeof poolsApi.overview> | undefined = poolsApi.overview();
  void pending.catch(() => { pending = undefined; });
  return () => {
    const request = pending;
    pending = undefined;
    return current() && performance.now() < expires ? request : undefined;
  };
}

// 仅交接本次进入资金页的实时余额请求。写入、切换工作室或离开入口后不能复用。
export function prepareOverviewEntry(press?: ReturnType<typeof beginOverviewPress>) {
  if (window.location.hash !== "#/funds") return;
  const current = captureReadScope();
  const routeKey = window.history.state?.key;
  entry.offer(press?.() ?? poolsApi.overview(), () => current() && window.history.state?.key === routeKey);
  return entry.clear;
}

export const peekOverview = entry.peek;

export function readOverview() {
  return entry.read(() => poolsApi.overview());
}
