import { notificationsApi, type NotificationCategory } from "@/shared/api/notifications.api";
import { summaryHeadStart } from "../overview/summaryEntry";
import { createEntryRead } from "@/shared/state/entryRead";

export const LATEST_PREVIEW_SIZE = 3;
const PAGE_SIZE = 10;
type Inbox = Awaited<ReturnType<typeof notificationsApi.list>>;
const previewEntry = createEntryRead<Inbox>("/workbench");
const fullEntry = createEntryRead<Inbox>("/workbench");

// 仅协调首次读取，不保留消息内容。页面接手请求后，后台预取也应继续让行。
let startup: { current: () => boolean; ready: Promise<void> } | undefined;

export function inboxHeadStart() {
  return startup?.current() ? startup.ready : undefined;
}

export function prepareInboxEntry(preview: boolean, current: () => boolean) {
  if (window.location.hash.split("?")[0] !== "#/workbench" || !current()) return;
  const href = window.location.href;
  const load = () => notificationsApi.list({ limit: preview ? LATEST_PREVIEW_SIZE : PAGE_SIZE, category: "latest" });
  const wait = summaryHeadStart();
  const request = wait ? wait.then(() => {
    if (!current() || window.location.href !== href) throw new DOMException("消息入口已切换", "AbortError");
    return load();
  }) : load();
  const ready = new Promise<void>(resolve => {
    const timer = window.setTimeout(resolve, 350);
    const release = () => {
      window.clearTimeout(timer);
      resolve();
    };
    void request.then(release, release);
  });
  startup = { current: () => window.location.href === href && current(), ready };
  void ready.then(() => { if (startup?.ready === ready) startup = undefined; });
  const entry = preview ? previewEntry : fullEntry;
  entry.offer(request, current);
  return () => {
    if (startup?.ready === ready) startup = undefined;
    entry.clear();
  };
}

export function readInboxPage(preview: boolean, category: NotificationCategory, cursor?: string) {
  const limit = preview ? LATEST_PREVIEW_SIZE : PAGE_SIZE;
  const load = () => notificationsApi.list({ limit, category, ...(cursor ? { cursor } : {}) });
  if (category !== "latest" || cursor) return load();
  return (preview ? previewEntry : fullEntry).read(load);
}
