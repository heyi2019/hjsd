import { normalizeError } from "../../../shared/api/client";
import { downloadBlob } from "../../../shared/api/download";
import { ordersApi, type OrderListParams } from "../../../shared/api/orders-api/orders";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { today } from "../../../shared/lib/format";
import { appMessage } from "../../../shared/ui/appFeedback";

/** 导出使用当前筛选，所有格式共享同一个请求生命周期。 */
export function useLedgerExport(filters: OrderListParams, sortDesc: boolean) {
  const action = useAsyncAction();

  async function downloadExport(request: () => Promise<Blob>, filename: () => string, inline = false) {
    if (action.isPending()) return "正在导出，请稍候";
    return action.run(async () => {
      try {
        downloadBlob(await request(), filename());
      } catch (error) {
        const message = normalizeError(error).message;
        if (inline) return message;
        appMessage.error(message);
      }
    });
  }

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

  return { ledgerExporting: action.pending, exportLedger, exportLedgerXlsx };
}
