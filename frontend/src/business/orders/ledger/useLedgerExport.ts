import { useFileExport } from "@/shared/hooks/useFileExport";
import { ordersApi, type OrderListParams } from "../../../shared/api/orders-api/orders";
import { today } from "../../../shared/lib/format";

/** 导出使用当前筛选，所有格式共享同一个请求生命周期。 */
export function useLedgerExport(filters: OrderListParams, sortDesc: boolean) {
  const { downloadExport, exporting: ledgerExporting } = useFileExport();

  function exportLedger(mode: "full" | "visible", template?: { fields: { key: string; label: string }[]; filename: string }) {
    return downloadExport(
      () => ordersApi.exportCsv({ ...filters, sort_desc: sortDesc, mode, ...(template ? { column_template: JSON.stringify(template.fields) } : {}) }),
      () => template ? `${template.filename}-${today()}.csv` : `订单台账-${mode === "visible" ? "可见列" : "完整明细"}-${today()}.csv`,
      Boolean(template),
    );
  }

  function exportLedgerXlsx(mode: "full" | "readable") {
    return downloadExport(
      () => ordersApi.exportXlsx({ ...filters, sort_desc: sortDesc, mode }),
      () => `订单台账-${mode === "readable" ? "日常明细" : "完整回流"}-${today()}.xlsx`,
    );
  }

  return { ledgerExporting, exportLedger, exportLedgerXlsx };
}
