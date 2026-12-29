import { DetailLoading } from "@/shared/ui/PageLoading";
import { Form } from "antd";
import { useEffect, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ordersApi } from "../../shared/api/orders-api/orders";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { assertPageResponse } from "@/shared/lib/lists/pageResponse";
import { ErrorBanner, Select } from "../../shared/ui";
import { usePartyOptionSearch } from "../../shared/forms/party-input/usePartyOptionSearch";

async function findSourceOrders(keyword: string, isCurrent: () => boolean) {
  const limit = 20;
  const number = keyword.toUpperCase();
  const exact = /^(HS|TH|DG)\d{4,}$/.test(number);
  const page = await ordersApi.listPage({ keyword, limit, ...(exact ? { order_no: number } : {}) });
  assertPageResponse(page, "来源订单数据不完整，请重新加载");
  // 兼容旧服务忽略精确筛选时返回的模糊结果。
  if (exact) {
    let current = page;
    let offset = 0;
    while (isCurrent()) {
      const match = current.items.find((row) => row.order_no === number);
      if (match) return [match];
      offset += current.items.length;
      if (!current.items.length || offset >= current.total) return [];
      current = await ordersApi.listPage({ keyword, limit, offset });
      assertPageResponse(current, "来源订单数据不完整，请重新加载");
    }
    return [];
  }
  return page.items;
}

export function DepositSourceOrderField() {
  const mobile = useH5Viewport();
  const form = Form.useFormInstance();
  const value = Form.useWatch<number | undefined>("source_order_id", form);
  const [open, setOpen] = useState(false);
  const options = usePartyOptionSearch(findSourceOrders, open);
  const [selected, setSelected] = useState<{ id: number; label: string } | null>(null);
  const session = useRequestSession(value);
  useEffect(() => {
    if (value == null || selected?.id === value) return;
    const token = session.start();
    async function loadLabel(id: number) {
      let label = `#${id}`;
      try {
        const order = await ordersApi.ledgerRow(id);
        if (order.id === id) label = order.order_no;
      } catch {
        // 原订单不在当前可见范围时，保留押金记录已有的关联。
      }
      if (session.isCurrent(token)) setSelected({ id, label });
    }
    void loadLabel(value);
  }, [value, selected?.id, session]);

  return (
    <CfgItem name="source_order_id" fixedLabel="来源订单编号">
      <Select showSearch allowClear filterOption={false} placeholder="输入订单编号搜索"
        placement={mobile ? "topLeft" : undefined} listHeight={mobile ? 160 : undefined}
        onOpenChange={setOpen} onSearch={options.search} loading={options.loading}
        notFoundContent={options.loading ? <DetailLoading compact message="正在搜索…" /> : options.error
          ? <div onMouseDown={(event) => event.preventDefault()}><ErrorBanner error={options.error} onRetry={options.retry} /></div>
          : "未找到匹配的订单"}
        options={options.rows.map((row) => ({ value: row.id, label: row.order_no }))}
        onChange={(id) => {
          const row = options.rows.find((item) => item.id === id);
          setSelected(row ? { id: row.id, label: row.order_no } : null);
        }}
        labelRender={({ value: id, label }) => label ?? (selected?.id === id ? selected.label : `#${id}`)}
      />
    </CfgItem>
  );
}
