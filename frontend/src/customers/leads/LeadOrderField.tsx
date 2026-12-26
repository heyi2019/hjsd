import { useEffect, useState } from "react";
import { AutoComplete, Checkbox, Form, Space, Typography } from "antd";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { StatusTag } from "@/shared/ui/StatusTag";
import { leadsApi } from "../../shared/api/customers.api";
import type { Lead } from "../../shared/api/types/customers";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";

export function LeadOrderReference({ lead }: { lead: Lead }) {
  if (!lead.converted_order_no) return null;
  return <Space size={4} wrap>
    <CopyableValue inline label="订单编号" value={lead.converted_order_no} />
    {lead.converted_order_cancelled && <StatusTag status="CANCELLED" label="已取消" />}
  </Space>;
}

export function LeadOrderConfirmation({ lead, orderNo, customer }: { lead: Lead; orderNo: string; customer?: string }) {
  const previous = lead.customer_display_name || "待关联客户";
  return <Form.Item name="confirm_cross" valuePropName="checked" preserve={false} className="business-registration-section__field--full"
    rules={[{ validator: async (_, checked) => {
      if (!checked) throw new Error("请先核对并勾选跨客户转单确认");
    } }]}>
    <Checkbox>原客户 {previous}{lead.converted_order_no && `，原订单 ${lead.converted_order_no}`}。确认将客户 {customer || previous} 与订单 {orderNo} 跨客户关联</Checkbox>
  </Form.Item>;
}

export function LeadOrderField({ lead, optional = false }: { lead: Lead; optional?: boolean }) {
  const keyword = String(Form.useWatch("order_id") ?? "").trim().toUpperCase();
  const session = useRequestSession(`${lead.id}/${keyword}`);
  const [options, setOptions] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const token = session.start();
    setOptions([]);
    setFailed(false);
    const timer = window.setTimeout(async () => {
      try {
        const numbers = await leadsApi.orderOptions(lead.id, keyword);
        if (session.isCurrent(token)) {
          if (!Array.isArray(numbers) || numbers.some((number) => typeof number !== "string")) throw new Error("订单选项数据异常");
          setOptions(numbers);
        }
      } catch {
        if (session.isCurrent(token)) setFailed(true);
      }
    }, keyword ? 180 : 0);
    return () => window.clearTimeout(timer);
  }, [lead.id, keyword, attempt, session]);

  return <CfgItem name="order_id" label={optional ? "修改关联订单" : "订单编号"} alwaysActive={optional || lead.pending_conversion} alwaysRequired={lead.pending_conversion}
    rules={optional ? [] : [{ required: true, whitespace: true, message: "请输入订单编号" }]}
    extra={failed ? <Typography.Link onClick={() => setAttempt(value => value + 1)}>关联订单加载失败，重新加载</Typography.Link> : undefined}>
    <AutoComplete placeholder="搜索系统内订单编号" maxLength={32}
      options={options.map(value => ({ value, label: value }))} />
  </CfgItem>;
}
