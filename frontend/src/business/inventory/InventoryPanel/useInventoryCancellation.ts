import { proofImagesPayload } from "@/shared/lib/proofImages";
import { activePoolList } from "@/shared/lib/referenceOptions";
import { Form } from "antd";
import dayjs from "dayjs";
import { useState, type Dispatch, type SetStateAction } from "react";
import { normalizeError } from "../../../shared/api/client";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { poolsApi } from "../../../shared/api/pools.api";
import type { AccountExecutionDetail } from "../../../shared/api/types/account-execution";
import type { Account } from "../../../shared/api/types/accounts";
import type { Pool } from "../../../shared/api/types/finance";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "../../../shared/hooks/useIdempotencyDraft";
import type { LatestRequest } from "../../../shared/hooks/useLatestRequest";
import { formExtraOrUndefined } from "../../../shared/lib/formExtra";
import { appMessage } from "../../../shared/ui/appFeedback";
import type { InventoryCancellationValues } from "../../shared/cancellation/InventoryCancellationDialog";
import { useSession } from "@/shared/state/session";
import { findCancelableBuy } from "./helpers";

type InventoryCancellationTarget = {
  account: Account;
  orderId: number;
  eventId?: number;
  poolId?: number;
  amount: string;
  portion: string;
};

export function useInventoryCancellation({
  actionRequest,
  removeFromInventory,
  load,
  setError,
  withActionDetail,
}: {
  actionRequest: LatestRequest;
  removeFromInventory: (accountId: number) => void;
  load: () => Promise<void>;
  setError: Dispatch<SetStateAction<{ message: string; code?: string } | null>>;
  withActionDetail: (
    account: Account,
    request: number,
    dependencies: Promise<Pool[]>,
    onReady: (detail: AccountExecutionDetail, pools: Pool[]) => void,
  ) => Promise<void>;
}) {
  const { can } = useSession();
  const [voidTarget, setVoidTarget] = useState<InventoryCancellationTarget | null>(null);
  const [voidPools, setVoidPools] = useState<Pool[]>([]);
  const [voidForm] = Form.useForm<InventoryCancellationValues>();
  const voidWrite = useAsyncAction();
  const [voidError, setVoidError] = useState<{ message: string; code?: string } | null>(null);
  const idempotency = useIdempotencyDraft();

  async function openVoid(account: Account) {
    const request = actionRequest.start();
    const orderId = account.source_order_id;
    if (orderId == null) {
      appMessage.warning("当前账号没有绑定来源订单，无法取消交易");
      return;
    }
    try {
      const show = (buy: ReturnType<typeof findCancelableBuy>, poolList: Pool[]) => {
        if (!actionRequest.isCurrent(request)) return;
        setVoidError(null);
        setVoidPools(activePoolList(poolList));
        setVoidTarget({ account, ...(buy ?? { orderId, amount: "0.00", portion: "PRINCIPAL" }) });
        voidForm.resetFields();
        voidForm.setFieldsValue({ amount: buy?.amount ?? "0.00", pool_id: activePoolList(poolList).find(pool => pool.id === buy?.poolId)?.id, reason: undefined });
      };
      if (can("order.read")) {
        await withActionDetail(account, request, poolsApi.list(), (detail, pools) => show(findCancelableBuy(detail, orderId), pools));
      } else {
        const [buy, pools] = await Promise.all([ordersApi.inventoryRefundOption(orderId), poolsApi.list()]);
        show(buy && { orderId, eventId: buy.event_id, amount: buy.amount, portion: buy.portion, poolId: undefined }, pools);
      }
    } catch (cause) {
      if (actionRequest.isCurrent(request)) setError(normalizeError(cause));
    }
  }

  function closeVoid() {
    if (voidWrite.isPending()) return;
    actionRequest.invalidate();
    setVoidError(null);
    setVoidTarget(null);
    voidForm.resetFields();
  }

  async function submitVoid(values: { proof_images?: string[]; amount: string; pool_id: number; reason: string; form_extra?: Record<string, unknown> }) {
    const target = voidTarget;
    if (!target) return;
    const session = actionRequest.current();
    await voidWrite.run(async () => {
      setVoidError(null);
      try {
        const draft = idempotency.get(session);
        const unlistedAt = dayjs(draft.startedAt).format("YYYY-MM-DDTHH:mm");
        const payload = {
          amount: values.amount,
          occurred_on: unlistedAt.slice(0, 10),
          ...(Number(values.amount) > 0 ? { pool_id: Number(values.pool_id), ...proofImagesPayload(values) } : {}),
          portion: target.portion,
          ...(target.eventId != null && Number(values.amount) > 0 ? { offset_event_id: target.eventId } : {}),
          reason: values.reason.trim(),
          form_extra: formExtraOrUndefined(values.form_extra),
        };
        await ordersApi.inventoryOffsale(target.orderId, { ...payload, unlisted_at: unlistedAt }, draft.key);
        const success = "入库已取消，账号已退出库存";
        appMessage.success(actionRequest.isCurrent(session) ? success : `${target.account.source_order_no ?? `账号 ${target.account.id}`}：${success}`);
        removeFromInventory(target.account.id);
        if (actionRequest.isCurrent(session)) {
          actionRequest.invalidate();
          setVoidTarget(null);
          voidForm.resetFields();
        }
        void load();
      } catch (cause) {
        const error = normalizeError(cause);
        if (actionRequest.isCurrent(session)) setVoidError(error);
        else appMessage.error(`${target.account.source_order_no ?? `账号 ${target.account.id}`}：${error.message}`);
      }
    });
  }

  return { voidTarget, voidPools, voidForm, voidError, voiding: voidWrite.pending, openVoid, closeVoid, submitVoid };
}
