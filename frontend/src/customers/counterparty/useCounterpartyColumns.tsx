import { visibleFieldKeys } from "@h5/shared/ui/H5TableRecord";
import { columnKey } from "@/shared/lib/lists/listColumns";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { Space, Typography } from "antd";
import { ColumnsType } from "antd/es/table";
import type { Counterparty } from "../../shared/api/types/customers";
import { configurableLabel } from "@/shared/lib/options/optionSets";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { MoneyText, ConfirmButton, PermissionButton, StatusTag } from "../../shared/ui";
import { partyStatusConfirmation } from "../shared/partyStatus";
import type { useCounterpartyController } from "./useCounterpartyController";

export function useCounterpartyColumns({ mobile, setMergeSource, setEditTarget, openDetail, changeStatus }: ReturnType<typeof useCounterpartyController>) {
  const { arrange: arrangeColumns } = useListViewColumns("COUNTERPARTY");
  const columns: ColumnsType<Counterparty> = [
    {
      title: "编号",
      dataIndex: "counterparty_no",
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
    { title: "名称", dataIndex: "display_name" },
    { title: "类型", dataIndex: "type", render: (v: string) => configurableLabel("COUNTERPARTY_TYPE", v) },
    { title: "累计利润", dataIndex: "cumulative_profit", align: "right",
      render: (_, row) => row.cumulative_profit == null ? "—" : <MoneyText value={row.cumulative_profit} /> },
    { title: "状态", dataIndex: "status", render: (v: string) => (
      <>
        <StatusTag status={v} optionSet="COUNTERPARTY_STATUS" />
      </>
    ) },
    { title: "创建操作人", key: "created_by", dataIndex: "creator_display_name",
      shouldCellUpdate: (row, previous) => row.creator_display_name !== previous.creator_display_name, render: operatorDisplayName },
    {
      title: "操作",
      key: "actions",
      render: (_v, row) => (
        <Space size={2}>
          <PermissionButton permission="counterparty.read" size="small" onClick={() => void openDetail(row)}>
            详情
          </PermissionButton>
          {row.status !== "MERGED" && <>
            <PermissionButton permission="counterparty.update" size="small" disabled={row.status !== "ACTIVE"}
              onClick={() => setEditTarget(row)}>
              编辑
            </PermissionButton>
            <PermissionButton permission="counterparty.merge" size="small" disabled={row.status !== "ACTIVE"} onClick={() => setMergeSource(row)}>
              合并
            </PermissionButton>
            <ConfirmButton dialog
              popupClassName="customer-status-confirm"
              {...partyStatusConfirmation(row)}
              size="small"
              onConfirm={() => changeStatus(row)}
            >
              {row.status === "ACTIVE" ? "拉黑" : "解除拉黑"}
            </ConfirmButton>
          </>}
        </Space>
      ),
    },
  ];
  const visible = arrangeColumns(columns);
  const visibleKeys = visibleFieldKeys(visible);
  const combineIdentity = visibleKeys.has("counterparty_no") && visibleKeys.has("display_name");
  const desktopColumns: typeof columns = [];
  for (const column of mobile ? [] : visible) {
    const key = columnKey(column);
    if (combineIdentity) {
      if (key === "display_name") continue;
      if (key === "counterparty_no") {
        desktopColumns.push({ ...column, title: "合作方", render: (_, row) => (
          <div className="party-name">
            <span aria-hidden data-tone={row.id % 4}>{Array.from(row.display_name || "合")[0]}</span>
            <div><strong>{row.display_name}</strong>
              <Typography.Link href="#" onClick={event => { event.preventDefault(); openDetail(row); }}>{row.counterparty_no}</Typography.Link>
            </div>
          </div>
        ) });
        continue;
      }
    }
    desktopColumns.push(column);
  }
  return { columns, visibleKeys, desktopColumns };
}
