import { useState } from "react";
import { stocksApi } from "../../../shared/api/stocks.api";
import { normalizeError } from "../../../shared/api/client";
import { downloadBlob } from "../../../shared/api/download";
import { today } from "../../../shared/lib/format";
import { appMessage } from "../../../shared/ui/appFeedback";

type ExportFilters = Omit<NonNullable<Parameters<typeof stocksApi.inventoryLedgerExport>[0]>, "mode" | "format">;

export function useInventoryExport(filters: ExportFilters) {
  const [exporting, setExporting] = useState(false);
  async function handleExport(mode: "full" | "visible" | "xlsx") {
    setExporting(true);
    try {
      const result = await stocksApi.inventoryLedgerExport({ ...filters, mode: mode === "xlsx" ? "full" : mode, format: mode === "xlsx" ? "xlsx" : "csv" });
      downloadBlob(result.blob, `库存中心_${today()}.${mode === "xlsx" ? "xlsx" : "csv"}`);
      if (result.failedDetailCount === null && mode !== "visible") appMessage.warning("导出已完成，明细完整性无法确认，请核对文件");
      else if (result.failedDetailCount != null && result.failedDetailCount > 0) appMessage.warning(`${result.failedDetailCount} 条明细读取失败，已导出其余可用字段`);
      else appMessage.success("库存数据已导出");
    } catch (err) {
      appMessage.error(normalizeError(err).message);
    } finally {
      setExporting(false);
    }
  }

  return { handleExport, exporting };
}
