import { prepareFundsForm } from "../shared/prepareFundsForm";
import { Form } from "antd";
import { useRef, useState } from "react";
import { useIdempotencyDraft } from "../../shared/hooks/useIdempotencyDraft";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { appMessage } from "../../shared/ui/appFeedback";
import { transfersApi } from "../../shared/api/transfers.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { refreshAfterFinanceWrite } from "../shared/refreshAfterFinanceWrite";
import { mergeFormExtra } from "../../shared/lib/formExtra";
import { proofImagesPayload } from "../../shared/lib/proofImages";
import { today } from "../../shared/lib/format";

interface TransferActionsDeps {
  load: () => Promise<void>;
  write: ReturnType<typeof useAsyncAction>;
}

/** 资金账户划转写路径：登记池间资金转移。 */
export function useTransferActions({ load, write }: TransferActionsDeps) {
  const draft = useIdempotencyDraft();
  const lastNotice = useRef<ReturnType<typeof appMessage.success> | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);
  const session = useRequestSession(transferOpen);
  const [transferForm] = Form.useForm();

  const openTransfer = (sourceId?: number) => {
    // 再次登记时只收起上一笔成功提示，避免它与本次重复确认同时出现。
    lastNotice.current?.();
    lastNotice.current = null;
    prepareFundsForm("FUNDTRANSFER");
    draft.reset();
    transferForm.setFieldsValue({ occurred_on: today(), source_pool_id: sourceId, target_pool_id: undefined, operator_user_ids: undefined });
    setTransferOpen(true);
  };

  const closeTransfer = () => {
    setTransferOpen(false);
    transferForm.resetFields();
  };

  const submitTransfer = async (values: Record<string, unknown>, successText = "资金账户划转已登记") => {
    const token = session.current();
    await write.run(async () => {
      const formExtra = mergeFormExtra(values.form_extra);
      await transfersApi.create({
        source_pool_id: Number(values.source_pool_id),
        target_pool_id: Number(values.target_pool_id),
        amount: values.amount as string,
        occurred_on: values.occurred_on as string,
        note: values.note as string,
        ...(Object.keys(formExtra).length ? { form_extra: formExtra } : {}),
        operator_user_ids: values.operator_user_ids as number[] | undefined,
        ...proofImagesPayload(values),
      }, draft.get().key);
      if (!session.isCurrent(token)) return;
      lastNotice.current = appMessage.success(successText);
      closeTransfer();
      await refreshAfterFinanceWrite(load);
    });
  };

  return {
    transferOpen,
    openTransfer,
    closeTransfer,
    transferForm,
    submitTransfer,
  };
}
