import { PARTY_ROLE_LABEL } from "@/shared/lib/labels";
import type { PartyDetailSelection } from "../shared/usePartyDetailSelection";
import { partyContactDescriptions } from "../shared/partyContactDescriptions";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { BarChartOutlined, FileTextOutlined, SolutionOutlined, UnorderedListOutlined } from "@ant-design/icons";
import { H5DetailPage } from "@h5/shared/ui/H5DetailPage";
import { H5PartyActions } from "@h5/customers/shared/H5PartyActions";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Descriptions } from "antd";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { counterpartiesApi } from "../../shared/api/customers.api";
import type { Counterparty } from "../../shared/api/types/customers";
import type { OrderFormField } from "../../shared/api/types/forms";
import { PartyExtraFields } from "../shared/PartyExtraFields";
import { usePartyDetail } from "../shared/usePartyDetail";
import { PartyDetailDrawer } from "../shared/PartyDetailDrawer";
import { money } from "../../shared/lib/format";
import { orderTypeLabel } from "../../shared/lib/labels";
import { configurableLabel, useOptionSetWithHistory } from "../../shared/lib/optionSets";
import { DataTable, MoneyText, PermissionButton, StatRow, StatusTag } from "../../shared/ui";
import type { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import "@h5/customers/shared/H5CustomerDetail.css";

async function fetchDetail(id: number) {
  const data = await counterpartiesApi.get(id);
  if (!data || typeof data !== "object" || data.id !== id) throw new Error("合作方详情数据不完整，请重新加载");
  return data;
}

export function CounterpartyDetailDrawer({ selection, fieldDefs, fieldConfigResource, onClose, onRequestEdit, onRequestMerge, onChangeStatus, inline = false, parent = "/customers" }: {
  inline?: boolean;
  parent?: string;
  onRequestMerge: (row: Counterparty) => void;
  onChangeStatus: (row: Counterparty) => Promise<void>;
  selection: PartyDetailSelection<Counterparty> | null;
  fieldDefs: OrderFormField[];
  fieldConfigResource: ReturnType<typeof useOrderFormConfig>;
  onClose: () => void;
  onRequestEdit: (target: Counterparty) => void;
}) {
  const mobile = useH5Viewport();
  const desktop = !mobile && !inline;
  useOptionSetWithHistory("SUPPLIER_SOURCE");
  const { detailData, detailError, detailLoading, loadDetail, clearDetail } = usePartyDetail(selection, fetchDetail);
  const detailTarget = detailData ?? selection?.row;
  const content = detailData ? (
          <>
          {desktop && <h3 className="customer-detail__section-title">基本信息</h3>}
          <Descriptions className={inline ? "h5-customer-detail__basic" : undefined} column={inline || !mobile ? 2 : 1} bordered={!inline} colon={false} size="small">
            <Descriptions.Item label="合作方编号"><CopyableValue inline label="合作方编号" value={detailData.counterparty_no} /></Descriptions.Item>
            <Descriptions.Item label="名称">{desktop ? <strong>{detailData.display_name}</strong> : detailData.display_name}</Descriptions.Item>
            <Descriptions.Item label="类型">{configurableLabel("COUNTERPARTY_TYPE", detailData.type)}</Descriptions.Item>
            <Descriptions.Item label="合作方来源">{configurableLabel("SUPPLIER_SOURCE", detailData.source)}</Descriptions.Item>
            {partyContactDescriptions(detailData)}
            {detailData.merged_into_no && <Descriptions.Item label="合并至">{detailData.merged_into_no}</Descriptions.Item>}
            <Descriptions.Item label="状态"><StatusTag status={detailData.status} optionSet="COUNTERPARTY_STATUS" /></Descriptions.Item>
            <Descriptions.Item label="创建操作人">{operatorDisplayName(detailData.creator_display_name)}</Descriptions.Item>
            <Descriptions.Item label="备注" span="filled">{detailData.note || "-"}</Descriptions.Item>
          </Descriptions>
          {desktop && detailData.overview && <h3 className="ui-title-spaced customer-detail__section-title">经营概览</h3>}
          {detailData.overview ? (
            <StatRow
              className={`counterparty-detail-stats${inline ? " h5-customer-detail__overview" : ""}`}
              items={[
                { label: "订单数", icon: inline && <FileTextOutlined aria-hidden />, kind: "count", amount: detailData.overview.order_count, testId: "counterparty-detail-order-count" },
                { label: "累计利润", icon: inline && <BarChartOutlined aria-hidden />, amount: detailData.overview.cumulative_profit, kind: "money", yuan: inline, testId: "counterparty-detail-profit" },
              ]}
            />
          ) : null}
          <h3 className="ui-title-spaced customer-detail__section-title">{inline && <UnorderedListOutlined aria-hidden />}成单明细</h3>
          <DataTable
            className={inline ? "h5-customer-detail__orders" : undefined}
            rowKey="order_id"
            h5Summary={["order_no", "status", "roles", "profit", "trade_date"]}
            columns={[
              { title: "订单", dataIndex: "order_no" },
              ...(!inline ? [{ title: "业务", render: (_value: unknown, row: NonNullable<Counterparty["orders"]>[number]) => orderTypeLabel(row.order_type) }] : []),
              ...(inline ? [{ title: "角色", dataIndex: "roles", render: (roles: string[]) => roles.map((role) => PARTY_ROLE_LABEL[role] ?? role).join("、") || "—" }] : []),
              { title: "状态", dataIndex: "status", render: (_value, row) => <StatusTag status={row.status} optionSet="ORDER_STATUS" /> },
              { title: "日期", dataIndex: "trade_date" },
              { title: "利润", dataIndex: "profit", align: "right", render: (_value, row) => inline
                ? <MoneyText value={row.profit_recognized === true ? row.profit : null} yuan emptyText="—" />
                : row.profit == null ? "—" : money(row.profit) },
            ]}
            rows={detailData.orders ?? []}
            pageSize={20} resetKey={detailData.id}
            pagination={(detailData.orders?.length ?? 0) > 20 ? undefined : false}
            emptyText="暂无成单明细"
          />
          <PartyExtraFields scopeLabel="合作方建档" values={detailData.extra_values}
            fieldDefs={fieldDefs} resource={fieldConfigResource} columns={inline || !mobile ? 2 : 1} inline={inline} />
          </>
  ) : null;
  if (inline) return selection ? <H5DetailPage className="h5-customer-detail"
    loading={detailLoading} error={detailError} onRetry={loadDetail} emptyText="未找到这条合作方"
    title="合作方详情" parent={parent} parentLabel="合作方列表"
    action={detailData && <H5PartyActions key={detailData.id} party={detailData}
      onEdit={onRequestEdit} onMerge={onRequestMerge} onChangeStatus={onChangeStatus} />}>
    {content}
  </H5DetailPage> : null;
  return (
      <PartyDetailDrawer
        loadingLabel="正在加载合作方详情" loading={detailLoading} error={detailError}
        onRetry={() => void loadDetail()}
        title={<OverlayTitle icon={<SolutionOutlined />}>{detailTarget ? `合作方档案 · ${detailTarget.counterparty_no}` : "合作方档案"}</OverlayTitle>}
        open={selection !== null}
        onClose={() => { clearDetail(); onClose(); }}
        width="min(640px, 100%)"
        extra={
          detailData && detailTarget && detailTarget.status === "ACTIVE" ? (
            <PermissionButton
              permission="counterparty.update"
              size="small"
              onClick={() => { clearDetail(); onRequestEdit(detailTarget); }}
            >
              编辑
            </PermissionButton>
          ) : null
        }
      >
        {content}
      </PartyDetailDrawer>
  );
}
