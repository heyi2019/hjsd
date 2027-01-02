import { memo, useLayoutEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { EllipsisOutlined } from "@ant-design/icons";
import { partyStatusConfirmation } from "../shared/partyStatus";
import { useSession } from "../../shared/state/session";
import { Popover, Space } from "antd";
import type { ColumnsType } from "antd/es/table";
import { usePartyExtraDisplay } from "../shared/fields/usePartyExtraDisplay";
import { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import type { Customer } from "../../shared/api/types/customers";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { columnKey, useListViewColumns } from "@/shared/lib/lists/listColumns";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { MoneyText, PermissionButton, StatusTag } from "../../shared/ui";

type FieldConfigResource = ReturnType<typeof useOrderFormConfig>;

function CustomerMore({ row, requestMerge, changeStatus }: {
  row: Customer;
  requestMerge: (row: Customer) => void;
  changeStatus: (row: Customer) => Promise<void>;
}) {
  const [panel, setPanel] = useState<"initial" | "menu" | "confirm" | null>("initial");
  const { can } = useSession();
  const triggerPermission = can("customer.merge") ? "customer.merge" : "customer.update";
  if (!can(triggerPermission)) return null;
  // 初次点击前只挂载按钮，避免大页同时初始化上百个弹层和确认信息。
  if (panel === "initial") {
    return <button type="button" className="profile-more" aria-label="更多客户操作" aria-expanded={false}
      onClick={() => setPanel("menu")}><EllipsisOutlined /></button>;
  }
  const { permission, ...confirmation } = partyStatusConfirmation(row);
  const open = panel === "menu";
  return <>
    <Popover trigger="click" placement="bottomRight" open={open} fresh
      onOpenChange={next => setPanel(current => current === "confirm" ? current : next ? "menu" : null)}
      content={<Space direction="vertical">{open && <>
        <PermissionButton permission="customer.merge" size="small" disabled={row.status !== "ACTIVE"}
          onClick={() => { setPanel(null); requestMerge(row); }}>合并</PermissionButton>
        <PermissionButton permission={permission} size="small" onClick={() => setPanel("confirm")}>
          {row.status === "ACTIVE" ? "拉黑" : "解除拉黑"}
        </PermissionButton>
      </>}</Space>}>
      <PermissionButton permission={triggerPermission} size="small" aria-label="更多客户操作" icon={<EllipsisOutlined />} autoFocus aria-expanded={open} />
    </Popover>
    {panel === "confirm" && can(permission) && <ConfirmDialog {...confirmation} open
      onCancel={() => setPanel(null)} onConfirm={async () => { await changeStatus(row); setPanel(null); }} />}
  </>;
}

/** 客户列表的列展示及列表内操作入口。 */
type RowActions = {
  openDetail: (row: Customer) => void;
  requestMerge: (row: Customer) => void;
  changeStatus: (row: Customer) => Promise<void>;
};

// 合并列和单列可在同一行切换，复用内容时必须同时检查展示模式。
const CustomerIdentity = memo(function CustomerIdentity({ row, actions, combined = false }: {
  row: Customer;
  actions: { current: RowActions };
  combined?: boolean;
}) {
  const number = <a className="profile-number" href="#" onClick={event => {
    event.preventDefault();
    actions.current.openDetail(row);
  }}>{row.customer_no}</a>;
  if (!combined) return number;
  return <div className="profile-identity">
    <span aria-hidden className="profile-avatar" data-tone={row.id % 4}>{Array.from(row.display_name || "客")[0]}</span>
    <div><strong>{row.display_name}</strong>{number}</div>
  </div>;
});

const CustomerActions = memo(function CustomerActions({ row, actions }: {
  row: Customer;
  actions: { current: RowActions };
}) {
  const { can } = useSession();
  return (
    <span className="profile-row-actions">
      {can("customer.read") && <button type="button" className="profile-detail" onClick={() => actions.current.openDetail(row)}>
        详情
      </button>}
      {/* 已合并为终态：仅保留详情入口，不再暴露合并 / 拉黑 / 解除拉黑，避免误判终态可再次流转（L1595）。 */}
      {row.status !== "MERGED" && <CustomerMore key={row.revision} row={row} requestMerge={target => actions.current.requestMerge(target)}
        changeStatus={target => actions.current.changeStatus(target)} />}
    </span>
  );
});

const CustomerProfit = memo(MoneyText);
const CustomerStatus = memo(StatusTag);

export function useCustomerColumns({ mobile, fieldConfigResource, fieldDefs, openDetail, requestMerge, changeStatus }: {
  mobile: boolean;
  fieldConfigResource: FieldConfigResource;
  fieldDefs: FieldConfigResource["config"][string][];
} & RowActions) {
  const { can } = useSession();
  // 复用未换行的操作单元格时，点击仍使用最近一次提交的处理函数。
  const actions = useRef({ openDetail, requestMerge, changeStatus });
  useLayoutEffect(() => {
    actions.current = { openDetail, requestMerge, changeStatus };
  }, [openDetail, requestMerge, changeStatus]);
  /** 联系方式单元格直接展示已建档原值。 */
  const renderContact = (row: Customer, field: "phone" | "wechat" | "qq") => {
    return row[field] || "-";
  };

  const extraDisplay = usePartyExtraDisplay(fieldDefs);
  const { arrange } = useListViewColumns("CUSTOMER");
  const columns: ColumnsType<Customer> = [
    {
      title: "客户编号", width: 208,
      dataIndex: "customer_no",
      render: (_, row) => <CustomerIdentity row={row} actions={actions} />,
    },
    { title: "名字", width: 160, dataIndex: "display_name" },
    { title: "手机", width: 144, key: "phone", render: (_v, row) => renderContact(row, "phone") },
    { title: "微信", width: 168, key: "wechat", render: (_v, row) => renderContact(row, "wechat") },
    { title: "QQ", width: 144, key: "qq", render: (_v, row) => renderContact(row, "qq") },
    { title: "累计利润", width: 152, dataIndex: "cumulative_profit", align: "right",
      render: (_, row) => row.cumulative_profit == null ? "—" : <CustomerProfit value={row.cumulative_profit} /> },
    { title: "状态", width: 108, dataIndex: "status", className: "profile-status",
      render: (v: string) => <CustomerStatus status={v} optionSet="CUSTOMER_STATUS" /> },
    { title: "建立时间", width: 168, dataIndex: "created_at",
      shouldCellUpdate: (row, previous) => row.created_at !== previous.created_at, render: (v: string | null | undefined) => formatDateTimeMinute(v) },
    { title: "创建操作人", width: 140, key: "created_by", dataIndex: "creator_display_name",
      shouldCellUpdate: (row, previous) => row.creator_display_name !== previous.creator_display_name, render: operatorDisplayName },
    {
      title: "扩展字段", width: 260,
      key: "extra_values",
      render: (_v, row) => {
        if (!fieldConfigResource.ready) return fieldConfigResource.error ? "字段配置加载失败" : "字段配置加载中";
        const items = extraDisplay(row.extra_values);
        if (items.length === 0) return "-";
        const shown = items.slice(0, 2).map((it) =>
          `${it.label}${it.status === "deleted" ? "（已删除）" : it.status === "inactive" ? "（已停用）" : ""}：${it.text}`);
        return items.length > 2 ? `${shown.join("；")} 等 ${items.length} 项` : shown.join("；");
      },
    },
    {
      title: "操作", width: 128,
      key: "actions",
      render: (_v, row) => <CustomerActions row={row} actions={actions} />,
    },
  ];

  function arrangeColumns(source: ColumnsType<Customer>): ColumnsType<Customer> {
    const visible = arrange(source).filter(column => can("customer.contact.read") || !["phone", "wechat", "qq"].includes(String(column.key)));
    if (mobile) return visible;
    const keys = visible.map(columnKey);
    const combine = keys.includes("customer_no") && keys.includes("display_name");
    const result: ColumnsType<Customer> = [];
    for (const column of visible) {
      const key = columnKey(column);
      if (combine && key === "display_name") continue;
      if (combine && key === "customer_no") {
        result.push({ ...column, title: "客户", render: (_, row) =>
          <CustomerIdentity row={row} actions={actions} combined /> });
        continue;
      }
      result.push(column);
    }
    return result;
  }
  return { columns, arrangeColumns };
}
