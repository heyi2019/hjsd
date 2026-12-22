import { activeEmployeeList } from "@/shared/lib/referenceOptions";
import { Form } from "antd";
import { useCallback, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { ordersApi } from "../../shared/api/orders-api/orders";
import { employeesApi } from "../../shared/api/org.api";
import { profitAllocationApi } from "../../shared/api/profitAllocation.api";
import type { Order } from "../../shared/api/types/orders";
import type { RemainderRecipient } from "../../shared/api/types/profitAllocation";
import type { LatestRequest } from "../../shared/hooks/useLatestRequest";
import { appMessage } from "../../shared/ui/appFeedback";
import type { ActionAllocationCandidates } from "./allocationHelpers";
import { unconfiguredCompanyRate } from "./allocationResponse";

export function useProfitAllocation(selectedOrder: Order | null, actionRequest: LatestRequest) {
  const [allocationOpen, setAllocationOpen] = useState(false);
  const [allocationSaved, setAllocationSaved] = useState(false);
  const [allocationForm] = Form.useForm();
  /** 扣除公司配置比例后的可分配利润，负数表示可分配的亏损分担额。 */
  const [allocationProfit, setAllocationProfit] = useState<string>("0");
  const [allocationRevision, setAllocationRevision] = useState<string>();
  const [allocationOrderProfit, setAllocationOrderProfit] = useState<string>("0");
  const [companyRateEditable, setCompanyRateEditable] = useState(false);
  const [companyRateConfigured, setCompanyRateConfigured] = useState(true);
  const [ruleConfigured, setRuleConfigured] = useState(true);
  const [needsAdjustment, setNeedsAdjustment] = useState(false);
  const [allocationBlockReason, setAllocationBlockReason] = useState<string | null>(null);
  const [savedRemainderRecipient, setSavedRemainderRecipient] = useState<RemainderRecipient | null>(null);
  /** 按操作分配时的动作执行人候选，来自建单/售出操作人和运营信息中的操作人。 */
  const [allocationCandidates, setAllocationCandidates] = useState<ActionAllocationCandidates>({ BUY: [], SELL: [], OPERATION: [], COMPANY: [] });
  const [allocationOverrideFlags, setAllocationOverrideFlags] = useState<{ BUY: boolean; SELL: boolean; OPERATION: boolean }>({ BUY: true, SELL: true, OPERATION: false });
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
        // 分润摘要需要台账的游戏、账号和成本。通知直达和列表入口都按订单 ID 读取。
        sourceOrder ? ordersApi.ledgerRow(orderId) : Promise.resolve(target as Order),
        profitAllocationApi.allocations(orderId),
        employeesApi.list({ fresh: true }),
      ]);
      if (!actionRequest.isCurrent(session)) return;
      const unconfiguredCompany = unconfiguredCompanyRate(result);
      if (unconfiguredCompany === null) {
        appMessage.error("分润数据不完整，请刷新后重试");
        return;
      }
      const candidates = result.action_candidates;
      // 弹窗是复用的：先清空上次打开残留的字段（含 form_extra 自定义字段），再回填本单数据。
      allocationForm.resetFields();
      allocationForm.setFieldsValue({
        allocations: result.form_rows,
      });
      setAllocationRevision(result.revision);
      setActionOrder(order);
      setUsers(activeEmployeeList(userResult));
      setAllocationCandidates(candidates);
      setAllocationOverrideFlags(result.override_flags ?? { BUY: true, SELL: true, OPERATION: false });
      setAllocationProfit(result.allocatable_profit ?? "0");
      setAllocationOrderProfit(result.order_profit);
      setCompanyRateEditable(result.company_rate_editable);
      setCompanyRateConfigured(!unconfiguredCompany);
      setRuleConfigured(result.rule_configured);
      setNeedsAdjustment(result.needs_adjustment);
      setAllocationBlockReason(result.allocation_allowed ? null : result.allocation_block_reason ?? "当前订单不能配置分润");
      setSavedRemainderRecipient(result.remainder_recipient ?? null);
      setAllocationSaved(result.items.length > 0);
      setAllocationOpen(true);
    } catch (error) {
      if (actionRequest.isCurrent(session)) appMessage.error(normalizeError(error).message);
    }
  };

  const closeAllocations = useCallback(() => {
    actionRequest.invalidate();
    setAllocationOpen(false);
    setActionOrder(null);
  }, [actionRequest]);
  const getAllocationSession = actionRequest.current;

  return {
    actionOrder, allocationCandidates, allocationForm, allocationIsLoss, companyRateEditable, companyRateConfigured, ruleConfigured, needsAdjustment, allocationBlockReason, savedRemainderRecipient,
    allocationOpen, allocationSaved, allocationProfit, allocationOrderProfit, allocationRevision, closeAllocations,
    getAllocationSession, employeeOptions, openAllocations, allocationOverrideFlags,
  };
}
