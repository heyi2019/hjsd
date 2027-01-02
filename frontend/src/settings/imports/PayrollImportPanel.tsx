import { payrollImportApi } from "@/shared/api/payrollImport.api";
import { ExcelImportPanel } from "./ExcelImportPanel";

export function PayrollImportPanel() {
  return <ExcelImportPanel title="历史工资导入" subject="历史工资" permission="payroll.manage" resultLabel="历史工资明细"
    description="金额填写正数，由工资项目决定奖金或扣款。仅登记历史工资，发放后才生成资金流水。导入会追加明细。"
    templateHelp="月份、员工和工资项目可在模板中下拉选择。同一员工同一个月份可填写多个项目。"
    api={payrollImportApi} columns={[
      { title: "文件行号", dataIndex: "row" }, { title: "工资月份", dataIndex: "month" },
      { title: "核算日期", dataIndex: "recognized_on", width: 120 },
      { title: "员工", dataIndex: "employee" }, { title: "工资项目", dataIndex: "project" },
      { title: "金额", dataIndex: "amount" }, { title: "备注", dataIndex: "note" },
    ]} />;
}
