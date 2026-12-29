import { captureReadScope, peekFreshGet } from "@/shared/api/client";
import { poolsApi } from "@/shared/api/pools.api";
import { createEntryRead } from "@/shared/state/entryRead";

type Overview = Awaited<ReturnType<typeof poolsApi.overview>>;
const entry = createEntryRead<Overview>("/funds");
let warmed: (() => boolean) | undefined;
let preview: { value: Overview; current: () => boolean } | undefined;

function freshPreview(minRemainingMs = 0) {
  return warmed?.() ? peekFreshGet("/finance/overview", undefined, minRemainingMs) as Overview | undefined : undefined;
}

// 仅由手机空闲队列调用。余额及过期时间归 GET 缓存管理，切换中心不延长有效期。
export async function prefetchOverviewPreview(current: () => boolean) {
  // 已有可用预览时避免每次切换都强刷。按下入口时仍向服务端核对。
  if (!current() || freshPreview(250)) return;
  const valid = captureReadScope();
  await poolsApi.overview();
  if (valid()) warmed = valid;
}

// 触屏按下时开始读取，只有紧接着的同一账号、工作室、写入版本的点击可以接手。
export function beginOverviewPress(mobile = false) {
  const current = captureReadScope();
  const expires = performance.now() + 500;
  // 强刷会立即清除 GET 缓存，只在本次按下时取出仍新鲜的只读预览。
  const value = mobile ? freshPreview() : undefined;
  warmed = undefined;
  let pending: ReturnType<typeof poolsApi.overview> | undefined = poolsApi.overview();
  void pending.catch(() => { pending = undefined; });
  return () => {
    const request = pending;
    pending = undefined;
    return request && current() && performance.now() < expires ? { request, value } : undefined;
  };
}

// 仅交接本次进入资金页的实时余额请求。写入、切换工作室或离开入口后不能复用。
export function prepareOverviewEntry(press?: ReturnType<typeof beginOverviewPress>) {
  if (window.location.hash !== "#/funds") return;
  const current = captureReadScope();
  const routeKey = window.history.state?.key;
  const valid = () => current() && window.history.state?.key === routeKey && window.location.hash === "#/funds";
  const pressed = press?.();
  preview = pressed?.value ? { value: pressed.value, current: valid } : undefined;
  entry.offer(pressed?.request ?? poolsApi.overview(), valid);
  return () => {
    preview = undefined;
    entry.clear();
  };
}

export function peekOverview() {
  return entry.peek() ?? (preview?.current() ? preview.value : undefined);
}

export async function readOverview() {
  const initial = preview;
  try {
    return await entry.read(() => poolsApi.overview());
  } finally {
    if (preview === initial) preview = undefined;
  }
}
