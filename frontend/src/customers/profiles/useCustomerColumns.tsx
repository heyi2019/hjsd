import { useState, type ReactNode } from "react";
import { EllipsisOutlined } from "@ant-design/icons";
import { useSession } from "../../shared/state/session";
import { Popover, Space, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { usePartyExtraDisplay } from "../shared/usePartyExtraDisplay";
import { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import type { Customer } from "../../shared/api/types/customers";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { columnKey, useListViewColumns } from "../../shared/lib/listColumns";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { MoneyText, ConfirmButton, PermissionButton, StatusTag } from "../../shared/ui";

type FieldConfigResource = ReturnType<typeof useOrderFormConfig>;

function CustomerMore({ children }: { children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const { can } = useSession();
  if (!can("customer.merge") && !can("customer.update")) return null;
  return <Popover trigger="click" placement="bottomRight" open={open} onOpenChange={setOpen}
    content={<Space direction="vertical">{open && children(() => setOpen(false))}</Space>} fresh>
    <PermissionButton permission={can("customer.merge") ? "customer.merge" : "customer.update"} size="small" aria-label="更多客户操作" aria-expanded={open} icon={<EllipsisOutlined />} />
  </Popover>;
}

/** 客户列表的列展示及列表内操作入口。 */
export function useCustomerColumns({ mobile, h5Detail, fieldConfigResource, fieldDefs, openDetail, requestMerge, changeStatus }: {
  mobile: boolean;
  h5Detail: boolean;
  fieldConfigResource: FieldConfigResource;
  fieldDefs: FieldConfigResource["config"][string][];
  openDetail: (row: Customer) => void;
  requestMerge: (row: Customer) => void;
  changeStatus: (row: Customer) => Promise<void>;
}) {
  /** 联系方式单元格直接展示已建档原值。 */
  const renderContact = (row: Customer, field: "phone" | "wechat" | "qq") => {
    return row[field] || "-";
  };

  const extraDisplay = usePartyExtraDisplay(fieldDefs);
  const { arrange } = useListViewColumns("CUSTOMER");
  const actions = (row: Customer, close?: () => void) => (
    <>
      <PermissionButton
        permission="customer.merge"
        size="small"
        disabled={row.status !== "ACTIVE"}
        onClick={() => { close?.(); requestMerge(row); }}
      >
        合并
      </PermissionButton>
      <ConfirmButton
        popupClassName="customer-status-confirm"
        permission="customer.update"
        size="small"
        title={row.status === "ACTIVE" ? "拉黑该客户" : "解除拉黑"}
        okText={mobile ? undefined : row.status === "ACTIVE" ? "确认拉黑" : "确认解除拉黑"}
        description={row.status === "ACTIVE"
          ? "拉黑后不可作为新订单参与方；历史订单、分期与需求保留。"
          : "解除后可重新作为新订单参与方。"}
        danger={row.status === "ACTIVE"}
        onConfirm={async () => { await changeStatus(row); close?.(); }}
      >
        {row.status === "ACTIVE" ? "拉黑" : "解除拉黑"}
      </ConfirmButton>
    </>
  );
  const columns: ColumnsType<Customer> = [
    {
      title: "客户编号",
      dataIndex: "customer_no",
      render: (value: string, row) => (
        <Typography.Link
          href="#"
          onClick={(event) => {
            event.preventDefault();
            void openDetail(row);
          }}
        >
          {value}
        </Typography.Link>
      ),
    },
    { title: "名字", dataIndex: "display_name" },
    { title: "手机", key: "phone", render: (_v, row) => renderContact(row, "phone") },
    { title: "微信", key: "wechat", render: (_v, row) => renderContact(row, "wechat") },
    { title: "QQ", key: "qq", render: (_v, row) => renderContact(row, "qq") },
    { title: "状态", dataIndex: "status", className: "profile-status",
      render: (v: string) => <StatusTag status={v} optionSet="CUSTOMER_STATUS" /> },
    { title: "建立时间", dataIndex: "created_at",
      shouldCellUpdate: (row, previous) => row.created_at !== previous.created_at, render: (v: string | null | undefined) => formatDateTimeMinute(v) },
    { title: "创建操作人", key: "created_by", dataIndex: "creator_display_name",
      shouldCellUpdate: (row, previous) => row.creator_display_name !== previous.creator_display_name, render: operatorDisplayName },
    {
      title: "扩展字段",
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
      title: "操作",
      key: "actions",
      render: (_v, row) => (
        <Space size={2}>
          {!h5Detail && <PermissionButton permission="customer.read" type={mobile ? "default" : "link"} size="small" onClick={() => void openDetail(row)}>
            详情
          </PermissionButton>}
          {/* 已合并为终态：仅保留详情入口，不再暴露合并 / 拉黑 / 解除拉黑，避免误判终态可再次流转（L1595）。 */}
          {row.status !== "MERGED" && (
            mobile ? actions(row) : <CustomerMore>{close => actions(row, close)}</CustomerMore>
          )}
        </Space>
      ),
    },
  ];

  function arrangeColumns(source: ColumnsType<Customer>): ColumnsType<Customer> {
    const visible = arrange(source);
    if (mobile) return visible;
    const keys = visible.map(columnKey);
    const combine = keys.includes("customer_no") && keys.includes("display_name");
    const result: ColumnsType<Customer> = [];
    for (const column of visible) {
      const key = columnKey(column);
      if (combine && key === "display_name") continue;
      if (combine && key === "customer_no") {
        result.push({ ...column, title: "客户", render: (_, row) => (
          <div className="profile-identity">
            <span aria-hidden className="profile-avatar" data-tone={row.id % 4}>{Array.from(row.display_name || "客")[0]}</span>
            <div><strong>{row.display_name}</strong>
              <Typography.Link href="#" onClick={event => { event.preventDefault(); openDetail(row); }}>{row.customer_no}</Typography.Link>
            </div>
          </div>
        ) });
        continue;
      }
      if (key === "status") result.push({
        title: "累计利润", key: "list_profit", align: "right", fixed: column.fixed,
        render: (_, row) => row.cumulative_profit == null ? "—" : <MoneyText value={row.cumulative_profit} />,
      });
      result.push(column);
    }
    return result;
  }
  return { columns, arrangeColumns };
}
