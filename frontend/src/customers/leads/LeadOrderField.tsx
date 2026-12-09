import { useEffect, useState } from "react";
import { AutoComplete, Form, Typography } from "antd";
import { leadsApi } from "../../shared/api/customers.api";
import type { Lead } from "../../shared/api/types/customers";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";

export function LeadOrderField({ lead }: { lead: Lead }) {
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

  const customer = lead.customer_display_name || String(lead.customer_id);
  return <CfgItem name="order_id" label="订单编号" alwaysActive={lead.pending_conversion} alwaysRequired={lead.pending_conversion}
    rules={[{ required: true, whitespace: true, message: "请输入订单编号" }]}
    extra={failed ? <Typography.Link onClick={() => setAttempt(value => value + 1)}>关联订单加载失败，重新加载</Typography.Link> : undefined}>
    <AutoComplete placeholder="选择客户关联订单，或输入完整订单编号" maxLength={32}
      options={options.map(value => ({ value, label: `${value} · ${customer}` }))} />
  </CfgItem>;
}
