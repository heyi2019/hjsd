import { Checkbox, Radio, Space } from "antd";
import type { ImportSection } from "@/shared/api/orderImport.api";
import { OrderImportTemplate } from "./OrderImportTemplate";
import type { useOrderImport } from "./useOrderImport";

const SECTION_OPTIONS: { label: string; value: ImportSection }[] = [
  { label: "订单详情", value: "details" },
  { label: "操作明细", value: "events" },
  { label: "资金明细", value: "cashflows" },
  { label: "返点明细", value: "rebates" },
];

export function OrderImportOptions({ state, mobile, templateOnly }: {
  state: ReturnType<typeof useOrderImport>; mobile: boolean; templateOnly: boolean;
}) {
  const { mode, sections, existing, mapping, executing, revertingId, changeMode, changeSections,
    changeExisting, applyPreset } = state;
  const mobileSetup = mobile && !templateOnly;
  return <div className="ui-stack order-import-options">
        <Space wrap className="order-import-scope">
          <span>{mobileSetup ? "导入范围" : "导入范围："}</span>
          <Radio.Group value={mode} disabled={executing || existing === "inventory"} onChange={(event) => changeMode(event.target.value)}>
            <Radio value="ledger">订单关键信息</Radio>
            <Radio value="details">带详情导入</Radio>
          </Radio.Group>
        </Space>
        {mode === "details" && <Checkbox.Group options={SECTION_OPTIONS} value={sections} disabled={executing} onChange={(values) => changeSections(values as ImportSection[])} />}
        <Space wrap className="order-import-existing">
          <span>{mobileSetup ? "已有订单" : "已有订单："}</span>
          <Radio.Group value={existing} disabled={executing} onChange={(event) => changeExisting(event.target.value)}>
            <Radio value="skip">跳过已有订单</Radio>
            <Radio value="update">更新已有订单</Radio>
            <Radio value="inventory">已有订单补库存</Radio>
          </Radio.Group>
        </Space>
        <OrderImportTemplate expanded={templateOnly} preset={{ mode, sections, existing, mapping }} apply={applyPreset}
          disabled={executing || revertingId !== null} />
  </div>;
}
