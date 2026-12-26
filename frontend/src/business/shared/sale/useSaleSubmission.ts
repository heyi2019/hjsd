import dayjs from "dayjs";
import { useEffect, useState } from "react";
import type { FormInstance } from "antd";
import { currentDevUser, normalizeError } from "@/shared/api/client";
import { employeesApi } from "@/shared/api/org.api";
import type { Account } from "@/shared/api/types/accounts";
import { useParticipantChoice } from "@/shared/forms/ParticipantChoice";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { useKeyedAsyncAction } from "@/shared/hooks/useKeyedAsyncAction";
import { optionHasBehavior } from "@/shared/lib/optionSets";
import { currentActiveEmployeeId } from "@/shared/lib/referenceOptions";
import { useSession } from "@/shared/state/session";
import { appMessage } from "@/shared/ui/appFeedback";
import { buildCustomerDraft } from "../forms/customerDraft";
import { collectFullPayment, collectInstallmentPayment, installmentSaleError, saleSchedule } from "./receiver";
import type { useSaleInitialization } from "./useSaleInitialization";

export function useSaleSubmission({
  account, form, isConsignment, onCreated, onClose, accountKey, session, employees, resolvePlan,
}: Pick<ReturnType<typeof useSaleInitialization>, "accountKey" | "session" | "employees" | "resolvePlan"> & {
  account: Account | null;
  form: FormInstance;
  isConsignment: boolean;
  onCreated: (account: Account) => void | Promise<void>;
  onClose: () => void;
}) {
  const { username } = useSession();
  const choice = useParticipantChoice(accountKey);
  const write = useKeyedAsyncAction("sale", accountKey);
  const idempotency = useIdempotencyDraft();
  const [error, setError] = useState<ReturnType<typeof normalizeError> | null>(null);
  useEffect(() => { setError(null); }, [accountKey]);

  const submit = async (input: Record<string, unknown>) => {
    const values = { ...input };
    const submittedAccount = account;
    if (!submittedAccount || choice.needsChoice) return;
    const sourceOrderId = submittedAccount.source_order_id;
    if (sourceOrderId == null) {
      setError({ message: "该库存账号未关联到入库订单，无法在其上登记售出" });
      return;
    }
    const submittedSession = session.current();
    const success = (message: string) => appMessage.success(session.isCurrent(submittedSession)
      ? message : `${submittedAccount.source_order_no ?? `账号 ${submittedAccount.id}`}：${message}`);
    const platformIsOther = optionHasBehavior("INTERMEDIARY_PLATFORM", values.intermediary_platform, "OTHER");
    const customerDraft = buildCustomerDraft(values, isConsignment ? "CONSIGNOR" : "BUYER");
    const customerInput = customerDraft && choice.decision ? { ...customerDraft, resolution: choice.decision } : customerDraft;
    await write.run(async () => {
      setError(null);
      try {
        const selectedOperatorIds = Array.isArray(values.operator_user_ids)
          ? (values.operator_user_ids as unknown[]).filter((id): id is number => typeof id === "number")
          : [];
        const devUsername = import.meta.env.DEV ? currentDevUser() : undefined;
        let currentEmployeeId = currentActiveEmployeeId(employees, username, devUsername);
        // 未选操作人时重新读取人员，避免弹窗刚打开时丢失默认当前人。
        if (selectedOperatorIds.length === 0 && currentEmployeeId === undefined) {
          const latestEmployees = await employeesApi.list();
          currentEmployeeId = currentActiveEmployeeId(latestEmployees, username, devUsername);
        }
        const operatorUserIds = selectedOperatorIds.length > 0
          ? selectedOperatorIds
          : currentEmployeeId === undefined ? [] : [currentEmployeeId];
        if (operatorUserIds.length === 0) {
          if (session.isCurrent(submittedSession)) setError({ message: "售出操作人必填" });
          else appMessage.error(`${submittedAccount.source_order_no ?? `账号 ${submittedAccount.id}`}：售出操作人必填`);
          return;
        }
        if (!session.isCurrent(submittedSession)) return;
        values.operator_user_ids = operatorUserIds;
        const deliveryFormExtra: Record<string, unknown> = {};
        for (const key of ["bound_phone", "bound_phone_owner", "intermediary_platform", "intermediary_type", "compensation_type"]) {
          const value = values[key];
          if (value !== undefined && value !== null && value !== "") deliveryFormExtra[key] = value;
        }
        if (values.intermediary_platform !== undefined && values.intermediary_platform !== null && values.intermediary_platform !== "") {
          deliveryFormExtra.intermediary_platform_other = platformIsOther
            ? values.intermediary_platform_other || null : null;
        }
        const deliveryResponsibleIds = Array.isArray(values.delivery_responsible_ids)
          ? (values.delivery_responsible_ids as unknown[]).filter((id): id is number => typeof id === "number")
          : [];
        if (deliveryResponsibleIds.length > 0) deliveryFormExtra.delivery_responsible_ids = deliveryResponsibleIds;
        const draft = idempotency.get(submittedSession);
        const draftDate = dayjs(draft.startedAt).format("YYYY-MM-DD");
        if (values.payment_method === "INSTALLMENT") {
          const schedule = saleSchedule(values, draftDate);
          const validationError = installmentSaleError(values, draftDate, schedule);
          if (validationError) {
            setError({ message: validationError });
            return;
          }
          const amounts = await resolvePlan(values);
          if (!session.isCurrent(submittedSession)) return;
          await collectInstallmentPayment({ sourceOrderId, values: { ...values, ...amounts }, customerInput, deliveryFormExtra, idempotencyKey: draft.key, draftDate }, schedule);
          success("分期售出已创建，账号已进入分期中");
        } else {
          await collectFullPayment({ sourceOrderId, values, isConsignment, customerInput, deliveryFormExtra, idempotencyKey: draft.key, draftDate });
          success("账号已售出");
        }
        if (session.isCurrent(submittedSession)) {
          form.resetFields();
          close();
        }
        void Promise.resolve().then(() => onCreated(submittedAccount))
          .catch(() => appMessage.warning("售出已保存，但刷新失败，请手动刷新"));
      } catch (cause) {
        const error = normalizeError(cause);
        if (session.isCurrent(submittedSession)) {
          if (!choice.handleError(error, customerInput)) setError(error);
        } else appMessage.error(`${submittedAccount.source_order_no ?? `账号 ${submittedAccount.id}`}：${error.message}`);
      }
    });
  };

  const close = () => {
    session.invalidate();
    onClose();
  };

  return { submit, close, error, choice, submitting: write.pending };
}
