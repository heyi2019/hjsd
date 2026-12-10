import { useEffect, useState } from "react";
import { AutoComplete, Form, Typography } from "antd";
import { leadsApi } from "../../shared/api/customers.api";
import type { Lead } from "../../shared/api/types/customers";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";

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
