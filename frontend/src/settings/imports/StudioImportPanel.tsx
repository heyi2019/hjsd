import { studioImportApi } from "@/shared/api/studioImport.api";
import { ExcelImportPanel } from "./ExcelImportPanel";

export function StudioImportPanel() {
  return <ExcelImportPanel title="工作室运营导入" subject="工作室运营" permission="studio.create" resultLabel="工作室运营流水"
    description="下载模板填写工作室收入、支出。资金账户与科目使用模板中的编码，预检通过后整批导入工作室运营流水。"
    api={studioImportApi} columns={[
      { title: "文件行号", dataIndex: "row" }, { title: "日期", dataIndex: "occurred_on" },
      { title: "方向", dataIndex: "direction", render: v => v === "IN" ? "收入" : "支出" },
      { title: "资金账户", dataIndex: "pool_name" }, { title: "科目", dataIndex: "category" },
      { title: "金额", dataIndex: "amount" }, { title: "备注", dataIndex: "note" },
    ]} />;
}
