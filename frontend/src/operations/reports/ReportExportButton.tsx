/** 报表导出按钮：按当前页筛选导出该报表 CSV。 */

import { ORDER_TYPE_LABEL } from "@/shared/lib/labels";
import { useContext } from "react";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { reportsApi, type ReportExportParams } from "../../shared/api/reports.api";
import { useMountedRef } from "../../shared/hooks/useMountedRef";
import { captureApiSession, normalizeError } from "../../shared/api/client";
import { downloadBlob } from "../../shared/api/download";
import { ExportButton } from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";
import { ReportsActiveContext } from "./shared";

const REPORT_NAMES: Record<string, string> = {
  "monthly-pnl": "月度经营损益", commission: "分润对账", "business-pnl": "业务级损益", "order-profit": "订单利润明细",
};

const STATUS_LABELS: Record<string, string> = { confirmed: "已配置", pending: "待调整", unconfigured: "未配置" };

export function ReportExportButton({ name, params, filename, filterLabel, teamName, personName, disabled = false }: { name: string; disabled?: boolean; filename?: string; filterLabel?: string; teamName?: string; personName?: string; params?: ReportExportParams }) {
  const mounted = useMountedRef();
  const exportAction = useAsyncAction();
  const pageActive = useContext(ReportsActiveContext);

  const exportCsv = async () => {
    const from = params?.from || undefined;
    const to = params?.to || undefined;
    if (from && to && from > to) {
      appMessage.error("导出开始日期不能晚于结束日期");
      return;
    }
    // 条件展开：月度损益、业务损益、订单利润等报表无视图筛选，不把 undefined 键塞进请求。
    const exportParams: ReportExportParams = {
      from,
      to,
      ...(params?.desktop_columns ? { desktop_columns: true } : {}),
      ...(params?.team_id ? { team_id: params.team_id } : {}),
      ...(params?.keyword ? { keyword: params.keyword } : {}),
      ...(params?.game ? { game: params.game } : {}),
      ...(params?.channel ? { channel: params.channel } : {}),
      ...(params?.order_type ? { order_type: params.order_type } : {}),
      ...(params?.allocation_status ? { allocation_status: params.allocation_status } : {}),
      ...(params?.mine ? { mine: true } : {}),
      ...(params?.all_people ? { all_people: true } : {}),
      ...(params?.user_id ? { user_id: params.user_id } : {}),
      ...(params?.sort_desc !== undefined ? { sort_desc: params.sort_desc } : {}),
    };
    const isCurrent = captureApiSession();
    await exportAction.run(async () => {
      try {
        const blob = await reportsApi.exportCsv(name, exportParams);
        if (!mounted.current || !isCurrent()) return;
        if (!blob?.size) throw new Error("导出文件为空，请重试");
        const period = from && to ? `${from}至${to}` : from ? `${from}起` : to ? `截至${to}` : "全部时间";
        const audience = params?.mine ? "我的收益" : params?.user_id ? personName || `人员${params.user_id}` : "";
        const scope = [params?.team_id && (teamName || `团队${params.team_id}`), audience, filterLabel, params?.keyword, params?.order_type && !filterLabel && (ORDER_TYPE_LABEL[params.order_type] ?? params.order_type),
          params?.allocation_status && STATUS_LABELS[params.allocation_status]].filter(Boolean).join("-");
        const suffix = scope ? "-" + scope.replace(/[\\/:*?"<>|]/g, "_") : "";
        downloadBlob(blob, `${filename ?? REPORT_NAMES[name] ?? name}${suffix}-${period}.csv`);
        appMessage.success("报表已导出");
      } catch (err) {
        if (mounted.current && isCurrent()) appMessage.error(normalizeError(err).message);
      }
    });
  };

  return (
    <ExportButton permission={name === "monthly-pnl" ? "report.pnl.export" : name === "order-profit" ? "report.profit.export"
      : ["analysis/ranking", "analysis/performance"].includes(name) ? "report.performance.export" : "report.export"} loading={exportAction.pending} disabled={disabled || !pageActive} onClick={() => void exportCsv()} />
  );
}
