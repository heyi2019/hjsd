import { normalizeError } from "../../shared/api/client";
import { downloadBlob } from "../../shared/api/download";
import { ordersApi, type OrderListParams } from "../../shared/api/orders-api/orders";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { today } from "../../shared/lib/format";
import { appMessage } from "../../shared/ui/appFeedback";

/** 导出使用当前筛选，所有格式共享同一个请求生命周期。 */
export function useLedgerExport(filters: OrderListParams, sortDesc: boolean) {
  const action = useAsyncAction();

  async function exportLedger(mode: "full" | "visible" = "full") {
    await action.run(async () => {
      try {
        const blob = await ordersApi.exportCsv({ ...filters, sort_desc: sortDesc, mode });
        downloadBlob(blob, `订单台账-${mode === "visible" ? "可见列" : "完整明细"}-${today()}.csv`);
      } catch (error) {
        appMessage.error(normalizeError(error).message);
      }
    });
  }

  async function exportLedgerXlsx(mode: "full" | "readable" = "full") {
    await action.run(async () => {
      try {
        const blob = await ordersApi.exportXlsx({ ...filters, sort_desc: sortDesc, mode });
        downloadBlob(blob, `订单台账-${mode === "readable" ? "日常明细" : "完整回流"}-${today()}.xlsx`);
      } catch (error) {
        appMessage.error(normalizeError(error).message);
      }
    });
  }

  return { ledgerExporting: action.pending, exportLedger, exportLedgerXlsx };
}
