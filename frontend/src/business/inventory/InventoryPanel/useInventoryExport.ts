import { useFileExport } from "@/shared/hooks/useFileExport";
import { stocksApi } from "../../../shared/api/stocks.api";
import { today } from "../../../shared/lib/format";
import { appMessage } from "../../../shared/ui/appFeedback";

type ExportFilters = Omit<NonNullable<Parameters<typeof stocksApi.inventoryLedgerExport>[0]>, "mode" | "format">;

export function useInventoryExport(filters: ExportFilters) {
  const { downloadExport, exporting } = useFileExport();
  async function handleExport(mode: "full" | "visible" | "xlsx") {
    const content = { visible: "可见列", full: "完整明细", xlsx: "逐行明细" }[mode];
    await downloadExport(async () => {
      const { blob, failedDetailCount } = await stocksApi.inventoryLedgerExport(mode === "xlsx"
        ? { ...filters, mode: "full", format: "xlsx" }
        : { ...filters, mode, format: "csv" });
      return {
        blob,
        onDownloaded() {
          if (failedDetailCount === null && mode !== "visible") appMessage.warning("导出已完成，明细完整性无法确认，请核对文件");
          else if (failedDetailCount != null && failedDetailCount > 0) appMessage.warning(`${failedDetailCount} 条明细读取失败，已导出其余可用字段`);
          else appMessage.success("库存数据已导出");
        },
      };
    }, () => `库存中心-${content}-${today()}.${mode === "xlsx" ? "xlsx" : "csv"}`);
  }

  return { handleExport, exporting };
}
