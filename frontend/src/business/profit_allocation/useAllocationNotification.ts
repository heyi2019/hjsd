import { useEffect, useRef } from "react";
import { notificationsApi } from "@/shared/api/notifications.api";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { canViewOrderAllocation } from "@/shared/lib/inventory/inventoryPermissions";
import { useSession } from "@/shared/state/session";
import { appMessage } from "@/shared/ui/appFeedback";

export function useAllocationNotification({ active, orderId, notificationId, openedOrderId, open, close }: {
  active: boolean;
  orderId?: number;
  notificationId?: number;
  openedOrderId?: number;
  open: (id: number) => Promise<void>;
  close: () => void;
}) {
  const { can, permissionsReady } = useSession();
  const target = active && permissionsReady && canViewOrderAllocation(can) ? orderId : undefined;
  const opened = useRef<number>();
  useEffect(() => {
    if (!target) return;
    return () => {
      opened.current = undefined;
      close();
    };
  }, [target, close]);
  useEffect(() => {
    if (!target || opened.current === target) return;
    opened.current = target;
    void open(target);
  }, [target, open]);

  const read = useRef<number>();
  const session = useRequestSession(notificationId);
  useEffect(() => {
    if (!notificationId) { read.current = undefined; return; }
    if (!target || openedOrderId !== target || read.current === notificationId) return;
    read.current = notificationId;
    const token = session.current();
    void notificationsApi.markReadBatch([notificationId], "latest").then((result) => {
      if (!result.read_ids.includes(notificationId)) throw new Error("消息标记失败");
    }).catch(() => {
      if (!session.isCurrent(token)) return;
      read.current = undefined;
      appMessage.warning("分润已打开，但消息未能标记已读，请稍后重试");
    });
  }, [target, notificationId, openedOrderId, session]);
}
