import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { OrderMetricArt } from "@/shared/ui/statistics/OrderMetricArt";
import { Fragment } from "react";
import { PartyOrderNumber } from "../shared/detail/PartyOrderNumber";
import { copyText } from "@/shared/lib/clipboard";
import { appMessage } from "@/shared/ui/appFeedback";
import type { PartyDetailSelection } from "../shared/detail/usePartyDetailSelection";
import { partyContactDescriptions } from "../shared/contacts/partyContactDescriptions";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { BarChartOutlined, FolderOutlined, PhoneOutlined, SolutionOutlined, UnorderedListOutlined, WechatFilled } from "@ant-design/icons";
import { H5DetailPage } from "@h5/shared/ui/H5DetailPage";
import { H5PartyActions } from "@h5/customers/shared/H5PartyActions";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Descriptions } from "antd";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { counterpartiesApi } from "../../shared/api/counterparties.api";
import type { Counterparty } from "../../shared/api/types/customers";
import type { OrderFormField } from "../../shared/api/types/forms";
import { PartyExtraFields } from "../shared/fields/PartyExtraFields";
import { usePartyDetail } from "../shared/detail/usePartyDetail";
import { DesktopPartyDetails, PartyDetailDrawer } from "../shared/detail/PartyDetailDrawer";
import { orderTypeLabel, PARTY_ROLE_LABEL } from "../../shared/lib/labels";
import { configurableLabel, useOptionSetWithHistory } from "@/shared/lib/options/optionSets";
import { DataTable, MoneyText, PermissionButton, StatRow, StatusTag } from "../../shared/ui";
import type { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import "@h5/customers/shared/H5CustomerDetail.css";
import "@h5/customers/shared/H5CustomerRecords.css";
import "@h5/customers/shared/H5CustomerProfile.css";

async function fetchDetail(id: number | string, signal: AbortSignal) {
  const data = await (typeof id === "string" ? counterpartiesApi.getByNumber(id, signal) : counterpartiesApi.get(id, false, signal));
  if (!data || (typeof id === "string" ? data.counterparty_no !== id : data.id !== id)) throw new Error("合作方详情数据不完整，请重新加载");
  return data;
}

async function copyWechat(wechat: string) {
  try {
    await copyText(wechat);
    appMessage.success("微信号已复制");
  } catch {
    appMessage.error("复制失败，请手动复制微信号");
  }
}

export function CounterpartyDetailDrawer({ selection, fieldDefs, fieldConfigResource, onClose, onOrderChanged, onRequestEdit, onRequestMerge, onChangeStatus, inline = false, parent = "/customers" }: {
  inline?: boolean;
  parent?: string;
  onRequestMerge: (row: Counterparty) => void;
  onChangeStatus: (row: Counterparty) => Promise<void>;
  selection: PartyDetailSelection<Counterparty> | { id: string; row?: never } | null;
  fieldDefs: OrderFormField[];
  fieldConfigResource: ReturnType<typeof useOrderFormConfig>;
  onClose: () => void;
  onOrderChanged: () => Promise<void>;
  onRequestEdit: (target: Counterparty) => void;
}) {
  const mobile = useH5Viewport();
  const desktop = !mobile && !inline;
  const readOnly = typeof selection?.id === "string";
  useOptionSetWithHistory("SUPPLIER_SOURCE");
  const { detailData, detailError, detailLoading, loadDetail, clearDetail } = usePartyDetail(selection, fetchDetail);
  const detailTarget = detailData ?? selection?.row;
  const overview = detailData?.overview;
  const wechat = detailData?.wechat?.trim();
  const columns = inline ? 2 : 1;
  const separateContacts = desktop && fieldConfigResource.ready && !fieldConfigResource.error
    && !fieldDefs.length && !Object.keys(detailData?.extra_values ?? {}).length;
  const basicInfo = detailData && (
    <Descriptions className={inline ? "h5-customer-detail__basic" : undefined} column={columns} bordered={!inline} colon={false} size="small">
      {!desktop && <Descriptions.Item label="合作方编号">
        <CopyableValue inline label="合作方编号" value={detailData.counterparty_no} />
      </Descriptions.Item>}
      {!desktop && <Descriptions.Item label="名称">{detailData.display_name}</Descriptions.Item>}
      <Descriptions.Item label="类型">{configurableLabel("COUNTERPARTY_TYPE", detailData.type)}</Descriptions.Item>
      <Descriptions.Item label="合作方来源">{configurableLabel("SUPPLIER_SOURCE", detailData.source)}</Descriptions.Item>
      {!separateContacts && partyContactDescriptions(detailData)}
      {detailData.merged_into_no && <Descriptions.Item label="合并至">{detailData.merged_into_no}</Descriptions.Item>}
      {!desktop && <Descriptions.Item label="状态"><StatusTag status={detailData.status} optionSet="COUNTERPARTY_STATUS" /></Descriptions.Item>}
      <Descriptions.Item label="创建操作人">{operatorDisplayName(detailData.creator_display_name)}</Descriptions.Item>
      <Descriptions.Item label="备注" span="filled">{detailData.note || "-"}</Descriptions.Item>
    </Descriptions>
  );
  const extraFields = detailData && (
    <PartyExtraFields scopeLabel="合作方建档" values={detailData.extra_values}
      fieldDefs={fieldDefs} resource={fieldConfigResource} columns={columns} inline={inline} showIcon={desktop} />
  );
  const metrics: React.ComponentProps<typeof StatRow>["items"] | undefined = overview ? [
    { label: "订单数", labelIcon: <IndicatorArt inline kind="linkedOrders" />, kind: "count", amount: overview.order_count, testId: "counterparty-detail-order-count" },
    { label: "累计利润", labelIcon: <IndicatorArt inline kind="lifetimeProfit" />, amount: overview.cumulative_profit, kind: "money", yuan: inline, testId: "counterparty-detail-profit" },
    ...(desktop ? [
      { label: "进行中订单", labelIcon: <OrderMetricArt inline kind="active" />, kind: "count" as const, amount: overview.active_order_count },
      { label: "已完成订单", labelIcon: <OrderMetricArt inline kind="completed" />, kind: "count" as const, amount: overview.completed_order_count },
    ] : []),
  ] : undefined;
  const DetailGroup = inline ? "section" : Fragment;
  const content = detailData && (
    <>
      {desktop ? (
        <DesktopPartyDetails metrics={metrics} basic={basicInfo} secondary={separateContacts ? <>
          <h3 className="customer-detail__section-title"><PhoneOutlined aria-hidden />联系方式</h3>
          <Descriptions column={1} bordered colon={false} size="small">{partyContactDescriptions(detailData)}</Descriptions>
        </> : extraFields} />
      ) : <>
        {basicInfo}
        {metrics && <DetailGroup>
          {inline && <h3 className="customer-detail__section-title"><BarChartOutlined aria-hidden />经营概览</h3>}
          <StatRow className={`counterparty-detail-stats${inline ? " h5-customer-detail__overview" : ""}`} items={metrics} />
        </DetailGroup>}
      </>}
      <DetailGroup>
        <h3 className="ui-title-spaced customer-detail__section-title">{(desktop || inline) && <UnorderedListOutlined aria-hidden />}成单明细</h3>
        {inline && !detailData.orders?.length ? (
          <div className="h5-counterparty-empty"><FolderOutlined aria-hidden />暂无成单明细</div>
        ) : <DataTable
          className={inline ? "h5-customer-detail__orders" : undefined}
          rowKey="order_id"
          h5Summary={["order_no", "status", "roles", "profit", "trade_date"]}
          columns={[
            { title: "订单", dataIndex: "order_no", render: (_, row) => <PartyOrderNumber key={row.order_id} order={row} refresh={loadDetail} refreshList={onOrderChanged} /> },
            ...(!inline ? [{ title: "业务", render: (_value: unknown, row: NonNullable<Counterparty["orders"]>[number]) => orderTypeLabel(row.order_type) }] : []),
            ...(inline ? [{ title: "角色", dataIndex: "roles", render: (roles: string[]) => roles.map((role) => PARTY_ROLE_LABEL[role] ?? role).join("、") || "—" }] : []),
            { title: "状态", dataIndex: "status", render: (_value, row) => <StatusTag status={row.status} optionSet="ORDER_STATUS" /> },
            { title: "日期", dataIndex: "trade_date" },
            { title: "利润", dataIndex: "profit", align: "right", render: (_value, row) =>
              <MoneyText value={row.profit_recognized === true ? row.profit : null} yuan={inline} emptyText="—" /> },
          ]}
          rows={detailData.orders ?? []}
          pageSize={20} resetKey={detailData.id}
          pagination={(detailData.orders?.length ?? 0) > 20 ? undefined : false}
          emptyText="暂无成单明细"
        />}
      </DetailGroup>
      {!desktop && extraFields}
    </>
  );
  if (inline) return selection ? <H5DetailPage inlineHeading className="h5-customer-detail h5-counterparty-profile"
    loading={detailLoading} error={detailError} onRetry={loadDetail} emptyText="未找到这条合作方"
    title="合作方详情" parent={parent} parentLabel={parent.startsWith("/settings") ? "审计记录" : "合作方列表"}
    action={!readOnly && detailData && <H5PartyActions key={detailData.id} party={detailData}
      onEdit={onRequestEdit} onMerge={onRequestMerge} onChangeStatus={onChangeStatus} />}>
    {content}
  </H5DetailPage> : null;
  return (
    <PartyDetailDrawer
      loadingLabel="正在加载合作方详情" loading={detailLoading} error={detailError}
      onRetry={() => void loadDetail()}
      party={detailData}
      readOnly={readOnly}
      title={<OverlayTitle icon={<SolutionOutlined />}>{detailTarget ? `合作方档案 · ${detailTarget.counterparty_no}` : "合作方档案"}</OverlayTitle>}
      open={selection !== null}
      onClose={() => { clearDetail(); onClose(); }}
      mobileWidth="min(640px, 100%)"
      extra={wechat && wechat !== "-" && (
        <PermissionButton permission="counterparty.read" icon={<WechatFilled aria-hidden />} onClick={() => void copyWechat(wechat)}>
          复制微信号
        </PermissionButton>
      )}
      onEdit={row => { clearDetail(); onRequestEdit(row); }}
    >
      {content}
    </PartyDetailDrawer>
  );
}
