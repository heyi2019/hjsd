import { EditOutlined, LineChartOutlined, PieChartOutlined, WalletOutlined } from "@ant-design/icons";
import { Form, Input } from "antd";
import { MoneyText } from "@/shared/ui";
import { formatHundredths, hundredths } from "@/shared/lib/money";
import { percentRules } from "@/shared/lib/validators";
import { convertAllocationValue, type AllocationFormRow } from "./allocationHelpers";

type Props = {
  orderProfit: string;
  allocatable: string;
  rows: AllocationFormRow[];
  editable: boolean;
  onEdit: (index: number) => void;
};

// 规则一输入期先按人员比例取整到分，公司金额取差额，与后端 terms 同口径。
export function AllocationOverview({ orderProfit, allocatable, rows, editable, onEdit }: Props) {
  const index = rows.findIndex(row => row.allocation_type === "COMPANY");
  const rate = rows[index]?.allocation_rate ?? "";
  const percent = hundredths(rate);
  const staffAmount = !editable ? allocatable : percent === null ? null
    : convertAllocationValue(orderProfit, "RATE_TO_AMOUNT", formatHundredths(10000n - percent));
  const staff = hundredths(staffAmount ?? "");
  const total = hundredths(orderProfit);
  const company = total === null || staff === null ? null : formatHundredths(total - staff);
  return <div className="allocation-overview">
    <div>
      <span><LineChartOutlined />订单利润</span>
      <div><MoneyText value={orderProfit} yuan strong /></div>
    </div>
    <div>
      <span><PieChartOutlined />公司分润比例</span>
      <div>
        {editable && index >= 0 ? (
          <Form.Item name={["allocations", index, "allocation_rate"]} className="allocation-rate"
            rules={[{ required: true, message: "请填写公司分润比例" }, ...percentRules()]}>
            <Input aria-label="公司分润比例" inputMode="decimal" placeholder="请填写"
              suffix={<><span>%</span><EditOutlined aria-hidden /></>} onChange={() => onEdit(index)} />
          </Form.Item>
        ) : <strong>{rate ? rate + "%" : "—"}</strong>}
        <span className="allocation-company-amount"><MoneyText value={company} yuan emptyText="—" /></span>
      </div>
    </div>
    <div>
      <span><WalletOutlined />可分配利润</span>
      <div className="allocation-net"><MoneyText value={staffAmount} strong emptyText="—" /></div>
    </div>
  </div>;
}
