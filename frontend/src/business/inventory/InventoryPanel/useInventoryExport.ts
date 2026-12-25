import { stocksApi } from "../../../shared/api/stocks.api";
import { normalizeError } from "../../../shared/api/client";
import { downloadBlob } from "../../../shared/api/download";
import { today } from "../../../shared/lib/format";
import { appMessage } from "../../../shared/ui/appFeedback";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";

type ExportFilters = Omit<NonNullable<Parameters<typeof stocksApi.inventoryLedgerExport>[0]>, "mode" | "format">;

export function useInventoryExport(filters: ExportFilters) {
  const action = useAsyncAction();
  async function handleExport(mode: "full" | "visible" | "xlsx") {
    await action.run(async () => {
      try {
        const result = await stocksApi.inventoryLedgerExport(mode === "xlsx"
          ? { ...filters, mode: "full", format: "xlsx" }
          : { ...filters, mode, format: "csv" });
        const content = { visible: "可见列", full: "完整明细", xlsx: "逐行明细" }[mode];
        downloadBlob(result.blob, `库存中心-${content}-${today()}.${mode === "xlsx" ? "xlsx" : "csv"}`);
        if (result.failedDetailCount === null && mode !== "visible") appMessage.warning("导出已完成，明细完整性无法确认，请核对文件");
        else if (result.failedDetailCount != null && result.failedDetailCount > 0) appMessage.warning(`${result.failedDetailCount} 条明细读取失败，已导出其余可用字段`);
        else appMessage.success("库存数据已导出");
      } catch (err) {
        appMessage.error(normalizeError(err).message);
      }
    });
  }

  return { handleExport, exporting: action.pending };
}
