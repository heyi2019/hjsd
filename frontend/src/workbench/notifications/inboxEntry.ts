import { notificationsApi, type NotificationCategory } from "@/shared/api/notifications.api";
import { createEntryRead } from "@/shared/state/entryRead";

export const LATEST_PREVIEW_SIZE = 3;
const PAGE_SIZE = 10;
type Inbox = Awaited<ReturnType<typeof notificationsApi.list>>;
const previewEntry = createEntryRead<Inbox>("/workbench");
const fullEntry = createEntryRead<Inbox>("/workbench");

export function prepareInboxEntry(preview: boolean, current: () => boolean) {
  if (window.location.hash.split("?")[0] !== "#/workbench" || !current()) return;
  const request = notificationsApi.list({ limit: preview ? LATEST_PREVIEW_SIZE : PAGE_SIZE, category: "latest" });
  const entry = preview ? previewEntry : fullEntry;
  entry.offer(request, current);
  return entry.clear;
}

export function readInboxPage(preview: boolean, category: NotificationCategory, cursor?: string) {
  const limit = preview ? LATEST_PREVIEW_SIZE : PAGE_SIZE;
  const load = () => notificationsApi.list({ limit, category, ...(cursor ? { cursor } : {}) });
  if (category !== "latest" || cursor) return load();
  return (preview ? previewEntry : fullEntry).read(load);
}
