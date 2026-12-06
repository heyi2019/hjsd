import { Space, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "../../shared/forms/configurable-field/display";
import { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import type { Customer } from "../../shared/api/types/customers";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { useListViewColumns } from "../../shared/lib/listColumns";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { ConfirmButton, PermissionButton, StatusTag } from "../../shared/ui";
import { MoneyText } from "../../shared/ui/MoneyText";

type FieldConfigResource = ReturnType<typeof useOrderFormConfig>;

/** 客户列表的列展示及列表内操作入口。 */
export function useCustomerColumns({ mobile, mobileDetail, fieldConfigResource, fieldDefs, openDetail, requestMerge, changeStatus }: {
  mobile: boolean;
  mobileDetail: boolean;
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

  const { arrange: arrangeColumns } = useListViewColumns("CUSTOMER");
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
    { title: "状态", dataIndex: "status", render: (v: string, row) => (
      <>
        <StatusTag status={v} optionSet="CUSTOMER_STATUS" />
        {!mobile && <div><Typography.Text type="secondary"><small><span>累计利润</span> {row.cumulative_profit == null ? "—" : <MoneyText value={row.cumulative_profit} />}</small></Typography.Text></div>}
      </>
    ) },
    { title: "建立时间", dataIndex: "created_at", render: (v: string | null | undefined) => formatDateTimeMinute(v) },
    { title: "创建操作人", key: "created_by", dataIndex: "creator_display_name", render: operatorDisplayName },
    {
      title: "扩展字段",
      key: "extra_values",
      render: (_v, row) => {
        if (!fieldConfigResource.ready) return fieldConfigResource.error ? "字段配置加载失败" : "字段配置加载中";
        const items = buildFormExtraDisplay(row.extra_values, fieldDefs);
        if (items.length === 0) return "-";
        const shown = items.slice(0, 2).map((it) =>
          `${it.label}${it.status === "deleted" ? "（已删除）" : it.status === "inactive" ? "（已停用）" : ""}：${formatExtraDisplayValue(it.value, fieldDefs.find((field) => field.field_key === it.key)?.options)}`);
        return items.length > 2 ? `${shown.join("；")} 等 ${items.length} 项` : shown.join("；");
      },
    },
    {
      title: "操作",
      key: "actions",
      render: (_v, row) => (
        <Space size={2}>
          {!mobileDetail && <PermissionButton permission="customer.read" size="small" onClick={() => void openDetail(row)}>
            详情
          </PermissionButton>}
          {/* 已合并为终态：仅保留详情入口，不再暴露合并 / 拉黑 / 解除拉黑，避免误判终态可再次流转（L1595）。 */}
          {row.status !== "MERGED" && (
            <>
              <PermissionButton
                permission="customer.merge"
                size="small"
                disabled={row.status !== "ACTIVE"}
                onClick={() => requestMerge(row)}
              >
                合并
              </PermissionButton>
              <ConfirmButton
                popupClassName="customer-status-confirm"
                permission="customer.update"
                size="small"
                title={row.status === "ACTIVE" ? "拉黑该客户" : "解除拉黑"}
                description={row.status === "ACTIVE"
                  ? "拉黑后不可作为新订单参与方；历史订单、分期与需求保留。"
                  : "解除后可重新作为新订单参与方。"}
                danger={row.status === "ACTIVE"}
                onConfirm={() => changeStatus(row)}
              >
                {row.status === "ACTIVE" ? "拉黑" : "解除拉黑"}
              </ConfirmButton>
            </>
          )}
        </Space>
      ),
    },
  ];

  return { columns, arrangeColumns };
}
