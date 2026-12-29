import { CalendarOutlined, ClockCircleOutlined, TeamOutlined, WalletOutlined, PartitionOutlined } from "@ant-design/icons";
import { Checkbox, Form, InputNumber, Switch } from "antd";
import { useFieldConfig } from "@/shared/forms/configurable-field/context";
import { isFieldActive } from "@/shared/forms/configurable-field/rules";
import { latestOptions, profitReminderOptions, type BusinessReminderConfig } from "./businessReminderConfig";
import { LatestSwitches, RuleLabel } from "./ReminderControls";

const profitGroups = {
  profit_pending_enabled: "profit_pending",
  profit_allocated_enabled: "profit_allocated",
  profit_modified_enabled: "profit_modified",
} as const;

export function MessageReminderRules() {
  const config = useFieldConfig();
  const form = Form.useFormInstance<BusinessReminderConfig>();
  const profitActive = isFieldActive(config, "profitNotificationsEnabled");
  return <>
    {profitActive && <Form.Item name="profitNotificationsEnabled" hidden>
      <Checkbox.Group options={[...profitReminderOptions]} />
    </Form.Item>}
    <table className="reminder-matrix" aria-label="业务提醒设置">
      <thead><tr>
        <th scope="col">提醒类型</th><th scope="col">触发条件</th>
        {latestOptions.map(option => <th key={option.value} className="reminder-switch-cell" scope="col">
          {option.value === "visible" ? <><span className="reminder-visible-prefix">显示在</span>最新消息</> : option.label}
        </th>)}
      </tr></thead>
      {profitActive && <tbody>{profitReminderOptions.map(({ label, value }, index) => <tr key={value}>
        {!index && <th scope="rowgroup" rowSpan={profitReminderOptions.length}>
          <RuleLabel icon={<PartitionOutlined />} label="分润提醒" />
        </th>}
        <td><Form.Item shouldUpdate noStyle>{() => {
          const current = form.getFieldValue("profitNotificationsEnabled") ?? [];
          return <span className="reminder-control"><span>{label}</span>
            <Switch aria-label={label + "提醒"} checked={current.includes(value)} checkedChildren="开启" unCheckedChildren="关闭"
              onChange={checked => form.setFieldValue("profitNotificationsEnabled",
                checked ? [...current, value] : current.filter((item: string) => item !== value))} />
          </span>;
        }}</Form.Item></td>
        <LatestSwitches group={profitGroups[value]} label={label} />
      </tr>)}</tbody>}
      <tbody>
        {isFieldActive(config, "overdueInstallmentsEnabled") && <tr>
          <th scope="row"><RuleLabel icon={<ClockCircleOutlined />} label="逾期提醒" /></th>
          <td><span className="reminder-control"><span>逾期后</span>
            <Form.Item name="overdueInstallmentsEnabled" noStyle valuePropName="checked">
              <Switch aria-label="逾期提醒" checkedChildren="开启" unCheckedChildren="关闭" />
            </Form.Item>
          </span></td>
          <LatestSwitches group="overdue" label="逾期提醒" />
        </tr>}
        <tr>
          <th scope="row"><RuleLabel icon={<CalendarOutlined />} label="分期到期"
            hint="仅提醒未还清的在收期次。填 0 表示到期当天，留空关闭，不影响逾期提醒。" /></th>
          <td><span className="reminder-control"><label htmlFor="installmentDueDays">提前</label>
            <Form.Item name="installmentDueDays" noStyle>
              <InputNumber controls={false} aria-label="分期提前天数" min={0} max={365} precision={0} placeholder="关闭" suffix="天" />
            </Form.Item>
          </span></td>
          <LatestSwitches group="due" label="分期到期" />
        </tr>
        <tr>
          <th scope="row"><RuleLabel icon={<WalletOutlined />} label="押金未退"
            hint="仅提醒仍有在押余额的记录。两种日期条件分别生效，留空关闭对应条件。" /></th>
          <td><div className="reminder-deposit">
            <span className="reminder-control"><label htmlFor="depositOverdueDays">预计退回日后满</label>
              <Form.Item name="depositOverdueDays" noStyle>
                <InputNumber controls={false} aria-label="押金逾期天数" min={1} max={365} precision={0} placeholder="关闭" suffix="天" />
              </Form.Item>
            </span>
            <span className="reminder-control"><label htmlFor="depositHoldingDays">无日期时在押满</label>
              <Form.Item name="depositHoldingDays" noStyle>
                <InputNumber controls={false} aria-label="押金占用天数" min={1} max={365} precision={0} placeholder="关闭" suffix="天" />
              </Form.Item>
            </span>
          </div></td>
          <LatestSwitches group="deposit" label="押金未退" />
        </tr>
      </tbody>
    </table>
    <section className="reminder-recipients" aria-label="接收范围">
      <RuleLabel icon={<TeamOutlined />} label="接收范围" />
      <div>
        <div className="reminder-recipient-options">
          <Form.Item name="inventoryOwnerOnly" valuePropName="checked" noStyle><Checkbox>库存仅订单负责人</Checkbox></Form.Item>
          <Form.Item name="installmentOwnerOnly" valuePropName="checked" noStyle><Checkbox>分期仅订单负责人</Checkbox></Form.Item>
          <Form.Item name="depositCreatorOnly" valuePropName="checked" noStyle><Checkbox>押金仅登记人</Checkbox></Form.Item>
        </div>
        <div className="reminder-note">未勾选时，有权查看对应记录的人员均可接收。修改只影响新提醒。</div>
      </div>
    </section>
  </>;
}
