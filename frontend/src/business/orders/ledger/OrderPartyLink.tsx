import { Form, Modal } from "antd";
import { useEffect, useRef, useState } from "react";
import { customersApi, counterpartiesApi } from "../../../shared/api/customers.api";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { normalizeError, type NormalizedError } from "../../../shared/api/client";
import type { Order } from "../../../shared/api/types/orders";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { ErrorBanner, InlineError, PermissionButton, Select } from "../../../shared/ui";
import { missingOrderCustomerRole } from "../../shared/order_detail/OrderDetail.shared";

function LinkModal({ order, role, onClose, onSaved }: { order: Order; role: "SELLER" | "CONSIGNOR" | "PEER"; onClose: () => void; onSaved: () => Promise<void> }) {
  const [form] = Form.useForm();
  const [rows, setRows] = useState<Array<{ value: number; label: string }>>([]);
  const label = role === "PEER" ? "供货方" : "客户";
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<NormalizedError | null>(null);
  const [query, setQuery] = useState("");
  const dropdownOpen = useRef(false);
  const request = useRequestSession(order.id);
  const write = useAsyncAction();
  const search = async (keyword: string) => {
    const token = request.start();
    setQuery(keyword);
    setRows([]);
    setLoading(true);
    setError(null);
    try {
      const result = role === "PEER"
        ? (await counterpartiesApi.options(undefined, keyword)).map((row) => ({ value: row.id, label: `${row.counterparty_no} · ${row.display_name}` }))
        : (await customersApi.options(keyword)).map((row) => ({ value: row.id, label: `${row.customer_no} · ${row.display_name}` }));
      if (request.isCurrent(token)) setRows(result);
    } catch (err) {
      if (request.isCurrent(token)) setError(normalizeError(err));
    } finally {
      if (request.isCurrent(token)) setLoading(false);
    }
  };
  useEffect(() => { void search(""); return request.invalidate; }, [request]);
  const submit = async () => {
    const values = await form.validateFields().catch(() => null);
    if (!values) return;
    const token = request.current();
    await write.run(async () => {
      if (role === "PEER") await ordersApi.addCounterpartyRole(order.id, values.party_id);
      else await ordersApi.addCustomerRole(order.id, values.party_id, role);
      if (!request.isCurrent(token)) return;
      await onSaved();
      if (request.isCurrent(token)) onClose();
    });
  };
  return <Modal open title={`补关联${label} · ${order.order_no}`} okText="确认关联" cancelText="取消"
    onCancel={() => { if (!write.isPending()) onClose(); }} onOk={() => void submit()} confirmLoading={write.pending} closable={!write.pending} maskClosable={!write.pending}>
    <InlineError error={write.error} />
    <ErrorBanner error={error} onRetry={() => void search(query)} retrying={loading} />
    <Form form={form} layout="vertical"><Form.Item name="party_id" label={label} rules={[{ required: true, message: `请选择${label}` }]}>
      <Select showSearch filterOption={false} loading={loading} disabled={write.pending} searchValue={query}
        onOpenChange={(open) => { dropdownOpen.current = open; }}
        // 单选框关闭时会触发空搜索，不能覆盖失败的关键词和重试入口。
        onSearch={(keyword) => { if (keyword || dropdownOpen.current) void search(keyword); }}
        onSelect={() => setQuery("")}
        options={rows} />
    </Form.Item></Form>
  </Modal>;
}

export function OrderPartyLink({ order, onSaved }: { order: Order; onSaved: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const role = order.order_type === "TH" && order.supplier_linked === false ? "PEER" : missingOrderCustomerRole(order);
  if (!role) return null;
  const label = role === "PEER" ? "供货方" : "客户";
  return <span onClick={(event) => event.stopPropagation()}>
    <span>待关联{label === "供货方" ? "供货方" : ""}</span><PermissionButton permission="order.update" type="link" size="small" aria-label={`补关联${label} ${order.order_no}`} onClick={() => setOpen(true)}>补{label}</PermissionButton>
    {open && <LinkModal order={order} role={role} onClose={() => setOpen(false)} onSaved={onSaved} />}
  </span>;
}
