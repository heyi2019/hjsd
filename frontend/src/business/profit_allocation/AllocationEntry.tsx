import { useImperativeHandle, useState, type ComponentProps } from "react";
import { lazyForm } from "@/shared/ui/LazyForm";
import { useAllocationNotification } from "./useAllocationNotification";
import type { AllocationDraft } from "./useProfitAllocation";

const AllocationModal = lazyForm(() => import("./OrderAllocationModal").then(module => module.AllocationModal));
type AllocationEntryProps = Pick<ComponentProps<typeof AllocationModal>, "controller" | "onNavigate"> & { onExit?: () => void };

// 保留台账和通知入口的会话，首次打开才加载编辑器。
export function AllocationEntry(props: AllocationEntryProps) {
  const [draft, show] = useState<AllocationDraft | null>(null);
  useImperativeHandle(props.controller.allocationDisplay, () => show, []);
  const { allocationLink, getAllocationSession, openAllocations, closeAllocations } = props.controller;
  const current = allocationLink.active && draft?.session === getAllocationSession();
  useAllocationNotification({
    ...allocationLink,
    openedOrderId: current && draft.fromLink ? draft.data?.order.id : undefined,
    open: openAllocations,
    close: closeAllocations,
  });
  if (!current) return null;
  return <AllocationModal key={draft.session} controller={props.controller} draft={draft} onNavigate={props.onNavigate}
    onClose={() => {
      closeAllocations();
      if (draft.fromLink) props.onExit?.();
    }} />;
}
