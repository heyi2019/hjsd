import { AppstoreOutlined, BellOutlined, FieldTimeOutlined, FundOutlined, WalletOutlined } from "@ant-design/icons";
import { Form, InputNumber } from "antd";
import { useFieldConfig } from "@/shared/forms/configurable-field/context";
import { isFieldActive, resolveRules, useConditionValues } from "@/shared/forms/configurable-field/rules";
import { inventoryOverrides, type BusinessReminderConfig } from "./businessReminderConfig";
import { LatestSwitches, RuleLabel } from "./ReminderControls";

function InventoryAgeScale() {
  const form = Form.useFormInstance<BusinessReminderConfig>();
  const range = (min: number, max: number) => (min === max ? String(min) : min + "–" + max) + " 天";
  return <Form.Item shouldUpdate noStyle>{() => {
    const green = form.getFieldValue("inventoryAgeGreenMax");
    const yellow = form.getFieldValue("inventoryAgeYellowMax");
    if (!Number.isInteger(green) || !Number.isInteger(yellow) || green < 0 || green >= yellow || yellow > 36500) return null;
    return <div role="group" aria-label="库存预警范围" className="reminder-age-scale" aria-live="polite">
      <span data-tone="green">绿色<strong>{range(0, green)}</strong></span>
      <span data-tone="yellow">黄色<strong>{range(green + 1, yellow)}</strong></span>
      <span data-tone="red">红色<strong>{yellow + 1} 天起</strong></span>
    </div>;
  }}</Form.Item>;
}

export function InventoryReminderRules({ editing }: { editing: boolean }) {
  const config = useFieldConfig();
  const values = useConditionValues(config, "inventoryAgingDays");
  return <div className="reminder-inventory">
    {isFieldActive(config, "inventoryAgingDays") && <Form.Item colon={false}
      label={<RuleLabel icon={<BellOutlined />} label="库存提醒" hint="在库天数超过设置值时提醒。" />}>
      <div className="reminder-inventory-main">
        <Form.Item name="inventoryAgingDays" noStyle rules={resolveRules(config, "inventoryAgingDays", [{ required: true, message: "请输入提醒天数" }], values)}>
          <InputNumber controls={false} aria-label="库存提醒天数" min={1} max={365} precision={0} suffix="天" placeholder="关闭" />
        </Form.Item>
        <div className="reminder-latest"><LatestSwitches group="inventory" label="库存提醒" /></div>
      </div>
    </Form.Item>}
    <Form.Item colon={false} label={<RuleLabel icon={<AppstoreOutlined />} label="分业务提醒" hint="留空沿用库存提醒天数。" />}
      extra="留空沿用默认天数。两处都留空时不提醒。">
      <div className="reminder-overrides">
        {inventoryOverrides.map(({ name, label }) => <span className="reminder-control" key={name}>
          <label htmlFor={name}>{label}</label>
          <Form.Item name={name} noStyle rules={[{ type: "integer", min: 1, max: 365, message: label + "提醒天数须为 1 至 365" }]}>
            <InputNumber controls={false} aria-label={label + "库存提醒天数"} placeholder="沿用" min={1} max={365} precision={0} suffix="天" />
          </Form.Item>
        </span>)}
      </div>
    </Form.Item>
    <Form.Item colon={false} label={<RuleLabel icon={<FieldTimeOutlined />} label="库存重复提醒" />}
      extra="已读满指定天数后，若库存仍超期，下次同步时再次提醒。未读不重发。">
      <Form.Item name="inventoryRepeatDays" noStyle rules={[{ type: "integer", min: 1, max: 365, message: "间隔须为 1 至 365 天" }]}>
        <InputNumber controls={false} aria-label="库存重复提醒间隔" placeholder="不重复" min={1} max={365} precision={0} suffix="天" />
      </Form.Item>
    </Form.Item>
    <Form.Item colon={false} label={<RuleLabel icon={<WalletOutlined />} label="库存金额上限" />}
      extra="可见库存的在途成本超过上限时，在工作台提醒有财务查看权限的用户。留空关闭。">
      <Form.Item name="inventoryCostLimit" noStyle
        rules={[{ pattern: /^(?!0+(?:[.]0+)?$)[0-9]{1,16}(?:[.][0-9]{1,2})?$/, message: "请填写正数，最多 16 位整数和 2 位小数" }]}>
        <InputNumber controls={false} className="reminder-amount" aria-label="库存金额上限" stringMode min="0.01" precision={2} placeholder="不限制" suffix="元" />
      </Form.Item>
    </Form.Item>
    <Form.Item colon={false} label={<RuleLabel icon={<FundOutlined />} label="库存预警" hint="按在库天数显示预警颜色，独立于库存提醒天数。" />}>
      <div className="reminder-age-fields" hidden={!editing}>
        <span className="reminder-control"><label htmlFor="inventoryAgeGreenMax">绿色至</label>
          <Form.Item name="inventoryAgeGreenMax" noStyle rules={[{ required: true, type: "number", min: 0, max: 36499, message: "请输入 0 至 36499 的整数" }]}>
            <InputNumber controls={false} aria-label="绿色上限天数" min={0} max={36499} precision={0} suffix="天" />
          </Form.Item>
        </span>
        <span className="reminder-control"><label htmlFor="inventoryAgeYellowMax">黄色至</label>
          <Form.Item name="inventoryAgeYellowMax" dependencies={["inventoryAgeGreenMax"]} noStyle rules={[
            { required: true, type: "number", min: 1, max: 36500, message: "请输入 1 至 36500 的整数" },
            ({ getFieldValue }) => ({ validator: (_, value) => value > getFieldValue("inventoryAgeGreenMax") ? Promise.resolve() : Promise.reject(new Error("黄色上限须大于绿色上限")) }),
          ]}>
            <InputNumber controls={false} aria-label="黄色上限天数" min={1} max={36500} precision={0} suffix="天" />
          </Form.Item>
        </span>
      </div>
      <InventoryAgeScale />
    </Form.Item>
  </div>;
}
