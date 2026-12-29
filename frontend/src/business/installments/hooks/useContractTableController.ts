import { useCallback, useMemo, useRef } from "react";
import { normalizeError } from "../../../shared/api/client";
import { useEmployeeOptions } from "../../../shared/hooks/useEmployeeOptions";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useSession } from "../../../shared/state/session";
import type { Permission } from "../../../shared/state/session";
import { useContractActions } from "./useContractActions";
import type { OpenContract } from "./useContractModalState";
import { buildContractColumns } from "../components/contractColumns";
import { useGameReferences } from "../../../shared/hooks/useGameReferences";
import { useContractData, type ContractDataParams } from "./useContractData";

export function useContractTableController(params: ContractDataParams) {
  const { rangeParams, reloadAfterAction, ...data } = useContractData(params);
  const { sortDesc } = data;
  const { can } = useSession();
  const active = params.active ?? true;
  const canEditOperators = can("order.update") && can("installment.read");
  const { employees: allEmployees, activeEmployees: employees, error: employeeError, settled: employeesSettled, loading: employeesLoading, reloadFresh: reloadEmployees } = useEmployeeOptions(
    active && (canEditOperators || ["order.create", "report.read", "order.event.post", "finance.order.event.post", "installment.pay", "installment.settle", "installment.recover", "installment.default", "installment.waive", "installment.extend"].some(code => can(code))),
  );
  const { gameLabel } = useGameReferences();
  // 终止分期退款：后端接受 order.event.post 或 finance.order.event.post 任一，取当前用户实际持有的码做门控。
  const canCancel = can("installment.cancel");
  const refundPostingPermission: Permission = can("order.event.post") ? "order.event.post" : "finance.order.event.post";
  const openRef = useRef<OpenContract | null>(null);
  const open = useCallback<OpenContract>((selection, initial) => openRef.current?.(selection, initial), []);
  const actions = useContractActions({
    reloadOperators: () => reloadAfterAction("operators"),
    filters: { ...rangeParams, sort_desc: sortDesc },
  });

  const { arrange: arrangeColumns } = useListViewColumns("INSTALLMENT");
  const { columns: rawColumns, scheduleColumns, contractActions } = useMemo(() => buildContractColumns({
    gameLabel, open, refundPostingPermission, canCancel,
  }), [gameLabel, open, refundPostingPermission, canCancel]);
  // 列编排收敛到 controller 一次完成（arrange 引用由共享模块稳定），Panel 直接用 columns。
  const mobile = useH5Viewport();
  const showActions = mobile || can("order.event.post") || (canCancel && can(refundPostingPermission)) || ["installment.pay", "installment.settle", "installment.default", "installment.recover"].some(code => can(code));
  const columns = useMemo(() => arrangeColumns(
    showActions ? rawColumns : rawColumns.filter(column => column.key !== "actions"),
  ), [arrangeColumns, rawColumns, showActions]);

  return {
    ...data,
    can,
    refundPostingPermission,
    active, openRef, reloadAfterAction,
    ...actions,
    allEmployees,
    canEditOperators,
    employees,
    employeeError: employeeError ? normalizeError(employeeError) : null,
    employeesSettled,
    employeesLoading,
    reloadEmployees,
    columns,
    scheduleColumns,
    contractActions,
  };
}

export type ContractTableController = ReturnType<typeof useContractTableController>;
