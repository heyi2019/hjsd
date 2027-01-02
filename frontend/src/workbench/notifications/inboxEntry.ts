import { notificationsApi, type NotificationCategory } from "@/shared/api/notifications.api";
import { inboxSummaryHeadStart } from "../overview/summaryEntry";
import { boundedWait, createEntryRead } from "@/shared/state/entryRead";

export const LATEST_PREVIEW_SIZE = 3;
const PAGE_SIZE = 10;
type Inbox = Awaited<ReturnType<typeof notificationsApi.list>>;
const previewEntry = createEntryRead<Inbox>("/workbench");
const fullEntry = createEntryRead<Inbox>("/workbench");

// 仅协调首次读取，不保留消息内容。页面接手请求后，后台预取也应继续让行。
let startup: { current: () => boolean; ready: Promise<void>; settled: Promise<void> } | undefined;

export function inboxHeadStart() {
  return startup?.current() ? startup.ready : undefined;
}

// 只有可取消的后台预取等到请求结束。凭证提醒仍使用有限等待，主动导航不经过这里。
export function pendingInboxRead() {
  return startup?.current() ? startup.settled : undefined;
}

export function prepareInboxEntry(preview: boolean, current: () => boolean) {
  if (window.location.hash.split("?")[0] !== "#/workbench" || !current()) return;
  const href = window.location.href;
  const load = () => notificationsApi.list({ limit: preview ? LATEST_PREVIEW_SIZE : PAGE_SIZE, category: "latest" });
  const wait = inboxSummaryHeadStart();
  const request = wait ? wait.then(() => {
    if (!current() || window.location.href !== href) throw new DOMException("消息入口已切换", "AbortError");
    return load();
  }) : load();
  // 汇总的让行窗口不占用收件箱的 350ms。首批消息成功或失败均立即放行凭证。
  const ready = wait ? wait.then(() => boundedWait(request, 350)) : boundedWait(request, 350);
  const settled = request.then(() => undefined, () => undefined);
  startup = { current: () => window.location.href === href && current(), ready, settled };
  void settled.then(() => { if (startup?.ready === ready) startup = undefined; });
  const entry = preview ? previewEntry : fullEntry;
  entry.offer(request, current);
  return () => {
    if (startup?.ready === ready) startup = undefined;
    entry.clear();
  };
}

export function readInboxPage(preview: boolean, category: NotificationCategory, cursor?: string, group?: import("@/shared/api/notifications.api").TodoGroup) {
  const limit = preview ? LATEST_PREVIEW_SIZE : PAGE_SIZE;
  const load = () => notificationsApi.list({ limit, category, ...(group ? { todo_group: group } : {}), ...(cursor ? { cursor } : {}) });
  if (category !== "latest" || cursor) return load();
  return (preview ? previewEntry : fullEntry).read(load);
}
