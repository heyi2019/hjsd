import { Form } from "antd";
import { useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { ordersApi } from "../../shared/api/orders-api/orders";
import { employeesApi } from "../../shared/api/org.api";
import { profitAllocationApi } from "../../shared/api/profitAllocation.api";
import type { Order } from "../../shared/api/types/orders";
import type { RemainderRecipient } from "../../shared/api/types/profitAllocation";
import type { LatestRequest } from "../../shared/hooks/useLatestRequest";
import { appMessage } from "../../shared/ui/appFeedback";
import { convertAllocationValue, type ActionAllocationCandidates } from "./allocationHelpers";

export function useProfitAllocation(selectedOrder: Order | null, actionRequest: LatestRequest) {
  const [allocationOpen, setAllocationOpen] = useState(false);
  const [allocationForm] = Form.useForm();
  /** 扣除公司配置比例后的可分配利润，负数表示可分配的亏损分担额。 */
  const [allocationProfit, setAllocationProfit] = useState<string>("0");
  const [allocationOrderProfit, setAllocationOrderProfit] = useState<string>("0");
  const [companyRateEditable, setCompanyRateEditable] = useState(false);
  const [companyRateConfigured, setCompanyRateConfigured] = useState(true);
  const [ruleConfigured, setRuleConfigured] = useState(true);
  const [needsAdjustment, setNeedsAdjustment] = useState(false);
  const [allocationBlockReason, setAllocationBlockReason] = useState<string | null>(null);
  const [savedRemainderRecipient, setSavedRemainderRecipient] = useState<RemainderRecipient | null>(null);
  /** 按操作分配时的动作执行人候选，来自建单/售出操作人和运营信息中的操作人。 */
  const [allocationCandidates, setAllocationCandidates] = useState<ActionAllocationCandidates>({ BUY: [], SELL: [], OPERATION: [], COMPANY: [] });
  const [actionOrder, setActionOrder] = useState<Order | null>(null);
  const [users, setUsers] = useState<Array<{ id: number; username: string; display_name: string; is_active: boolean }>>([]);
  const employeeOptions = users.map((item) => ({ value: item.id, label: item.display_name }));
  /** 亏损单（总利润 < 0）：顶部提示改口径，金额分润后端也会拒绝。 */
  const allocationIsLoss = Number(allocationOrderProfit) < 0;
  const openAllocations = async (sourceOrder?: Order | number) => {
    const session = actionRequest.start();
    try {
      const target = sourceOrder ?? selectedOrder;
      if (!target) return;
      const orderId = typeof target === "number" ? target : target.id;
      const [order, result, userResult] = await Promise.all([
        sourceOrder ? ordersApi.get(orderId) : Promise.resolve(target as Order),
        profitAllocationApi.allocations(orderId),
        employeesApi.list(),
      ]);
      if (!actionRequest.isCurrent(session)) return;
      if ([result.allocation_allowed, result.rule_configured, result.company_rate_editable, result.needs_adjustment]
        .some((value) => typeof value !== "boolean")) {
        appMessage.error("分润数据不完整，请刷新后重试");
        return;
      }
      const hasRule = result.rule_configured;
      const unconfiguredCompany = (result.company_rate_editable || !hasRule) && result.company_rate === null && result.allocatable_profit === null;
      const allocationTypes = ["BUY", "SELL", "OPERATION", "COMPANY"] as const;
      const validIds = (value: unknown) => Array.isArray(value) && value.every((id) => Number.isSafeInteger(id) && id > 0);
      const validRows = Array.isArray(result.form_rows) && result.form_rows.length === allocationTypes.length
        && allocationTypes.every((kind) => result.form_rows.filter((row) => row?.allocation_type === kind).length === 1)
        && result.form_rows.every((row) => validIds(row.employee_ids) && typeof row.role === "string"
          && typeof row.allocation_rate === "string" && typeof row.allocation_amount === "string");
      if (typeof result.order_profit !== "string" || convertAllocationValue(result.order_profit, "RATE_TO_AMOUNT", "0") === null || (!unconfiguredCompany && (typeof result.company_rate !== "string" || typeof result.allocatable_profit !== "string")) || !result.totals_by_type || !Array.isArray(result.form_rows) || !result.action_candidates
        || !validRows || !allocationTypes.every((key) => validIds(result.action_candidates[key]))) {
        appMessage.error("分润数据不完整，请刷新后重试");
        return;
      }
      const candidates = result.action_candidates;
      // 弹窗是复用的：先清空上次打开残留的字段（含 form_extra 自定义字段），再回填本单数据。
      allocationForm.resetFields();
      allocationForm.setFieldsValue({
        allocations: result.form_rows,
      });
      setActionOrder(order);
      setUsers(userResult.filter((item) => item.is_active));
      setAllocationCandidates(candidates);
      setAllocationProfit(result.allocatable_profit ?? "0");
      setAllocationOrderProfit(result.order_profit);
      setCompanyRateEditable(result.company_rate_editable);
      setCompanyRateConfigured(!unconfiguredCompany);
      setRuleConfigured(hasRule);
      setNeedsAdjustment(result.needs_adjustment);
      setAllocationBlockReason(result.allocation_allowed ? null : result.allocation_block_reason ?? "当前订单不能配置分润");
      setSavedRemainderRecipient(result.remainder_recipient ?? null);
      setAllocationOpen(true);
    } catch (error) {
      if (actionRequest.isCurrent(session)) appMessage.error(normalizeError(error).message);
    }
  };

  const closeAllocations = () => {
    actionRequest.invalidate();
    setAllocationOpen(false);
    setActionOrder(null);
  };
  const getAllocationSession = actionRequest.current;

  return {
    actionOrder, allocationCandidates, allocationForm, allocationIsLoss, companyRateEditable, companyRateConfigured, ruleConfigured, needsAdjustment, allocationBlockReason, savedRemainderRecipient,
    allocationOpen, allocationProfit, allocationOrderProfit, closeAllocations,
    getAllocationSession, employeeOptions, openAllocations,
  };
}
