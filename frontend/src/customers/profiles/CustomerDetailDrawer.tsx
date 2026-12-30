import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { ContractMetricArt } from "@/shared/ui/statistics/ContractMetricArt";
import { OrderMetricArt } from "@/shared/ui/statistics/OrderMetricArt";
import { PartyOrderNumber } from "../shared/detail/PartyOrderNumber";
import { useEffect } from "react";
import { preloadLedgerDetail } from "@/business/shared/order_detail/LedgerOrderDetail";
import { canWarmModules } from "@/shared/lib/networkWarmup";
import type { PartyDetailSelection } from "../shared/detail/usePartyDetailSelection";
import { partyContactDescriptions } from "../shared/contacts/partyContactDescriptions";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { BarChartOutlined, IdcardOutlined, RightOutlined, UnorderedListOutlined, WalletOutlined, WechatFilled } from "@ant-design/icons";
import { H5PartyActions } from "@h5/customers/shared/H5PartyActions";
import { H5DetailPage } from "@h5/shared/ui/H5DetailPage";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Descriptions } from "antd";
import { useNavigate } from "react-router-dom";
import { PartyExtraFields } from "../shared/fields/PartyExtraFields";
import { customersApi } from "../../shared/api/customers.api";
import type { Customer, CustomerBusiness, CustomerInstallment, CustomerOverview } from "../../shared/api/types/customers";
import type { OrderFormField } from "../../shared/api/types/forms";
import { usePartyDetail } from "../shared/detail/usePartyDetail";
import { DesktopPartyDetails, PartyDetailDrawer } from "../shared/detail/PartyDetailDrawer";
import { money } from "../../shared/lib/format";
import { orderTypeLabel } from "../../shared/lib/labels";
import { configurableLabel } from "@/shared/lib/options/optionSets";
import { useSession } from "../../shared/state/session";
import { DataTable, MoneyText, PermissionButton, PermissionGate, StatRow, StatusTag } from "../../shared/ui";
import type { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { CustomerLatestFollowup } from "./CustomerLatestFollowup";
import { CustomerLeadSection } from "./CustomerLeadSection";
import { CustomerWechatUids } from "./CustomerWechatUids";
import "@h5/customers/shared/H5CustomerDetail.css";
import "@h5/customers/shared/H5CustomerRecords.css";
import "@h5/customers/shared/H5CustomerProfile.css";

async function fetchDetail(id: number, signal: AbortSignal) {
  const data = await customersApi.detail(id, signal);
  if (!data?.customer || data.customer.id !== id || !data.overview || !Array.isArray(data.business) || !Array.isArray(data.installments)) throw new Error("客户详情数据不完整，请重新加载");
  return data;
}

type CustomerMetrics = React.ComponentProps<typeof StatRow>["items"];

function customerMetrics(overview: CustomerOverview, showInstallments: boolean): CustomerMetrics {
  const metrics: CustomerMetrics = [
    { label: "关联订单", labelIcon: <IndicatorArt inline kind="linkedOrders" />, amount: overview.order_count, kind: "count",
      hint: `进行中 ${overview.active_order_count ?? "—"} · 已完成 ${overview.completed_order_count ?? "—"}`, hintPersistent: true },
    { label: "累计利润", labelIcon: <IndicatorArt inline kind="lifetimeProfit" />, amount: overview.cumulative_profit, kind: "money",
      hint: `最近交易 ${overview.last_trade_date || "—"}`, hintPersistent: true },
  ];
  if (showInstallments) metrics.push(
    { label: "分期已收", labelIcon: <ContractMetricArt inline kind="paid" />, amount: overview.installment_paid_total, kind: "money",
      hint: `分期应收 ${money(overview.installment_receivable_total)}`, hintPersistent: true },
    { label: "剩余应收", labelIcon: <ContractMetricArt inline kind="remaining" />, amount: overview.installment_remaining_total, kind: "money",
      tone: (overview.overdue_period_count ?? 0) > 0 ? "warn" : "plain",
      hint: `逾期期数 ${overview.overdue_period_count ?? "—"}`, hintPersistent: true },
  );
  return metrics;
}

function mobileMetrics(overview: CustomerOverview, showInstallments: boolean, yuan: boolean): CustomerMetrics {
  const metrics: CustomerMetrics = [
    { label: "关联订单", labelIcon: <IndicatorArt inline kind="linkedOrders" />, amount: overview.order_count, kind: "count" },
    { label: "进行中订单", labelIcon: <OrderMetricArt inline kind="active" />, amount: overview.active_order_count, kind: "count" },
    { label: "已完成订单", labelIcon: <OrderMetricArt inline kind="completed" />, amount: overview.completed_order_count, kind: "count" },
    { label: "累计利润", labelIcon: <IndicatorArt inline kind="lifetimeProfit" />, amount: overview.cumulative_profit, kind: "money", yuan },
  ];
  if (showInstallments) metrics.push(
    { label: "分期已收", labelIcon: <ContractMetricArt inline kind="paid" />, amount: overview.installment_paid_total, kind: "money", yuan },
    { label: "分期应收", labelIcon: <ContractMetricArt inline kind="due" />, amount: overview.installment_receivable_total, kind: "money", yuan },
    { label: "剩余应收", labelIcon: <ContractMetricArt inline kind="remaining" />, amount: overview.installment_remaining_total, kind: "money", yuan, tone: "warn" },
    { label: "逾期期数", labelIcon: <IndicatorArt inline kind="overdueTerms" />, amount: overview.overdue_period_count, kind: "count",
      tone: (overview.overdue_period_count ?? 0) > 0 ? "warn" : "plain" },
  );
  return metrics;
}

export function CustomerDetailDrawer({
  selection,
  fieldDefs,
  fieldConfigResource,
  onClose,
  onOrderChanged,
  onRequestEdit,
  inline = false,
  parent = "/customers",
  onRequestMerge,
  onChangeStatus,
}: {
  inline?: boolean;
  parent?: string;
  onRequestMerge: (row: Customer) => void;
  onChangeStatus: (row: Customer) => Promise<void>;
  selection: PartyDetailSelection<Customer> | null;
  fieldDefs: OrderFormField[];
  fieldConfigResource: ReturnType<typeof useOrderFormConfig>;
  onClose: () => void;
  onOrderChanged: () => Promise<void>;
  onRequestEdit: (target: Customer) => void;
}) {
  const mobile = useH5Viewport();
  const desktop = !mobile && !inline;
  const { can } = useSession();
  const showWechatUids = can("wechat.read");
  const columns = inline ? 2 : 1;
  const navigate = useNavigate();
  const { detailData, detailError, detailLoading, loadDetail, clearDetail } = usePartyDetail(selection, fetchDetail);
  // 桌面订单弹窗默认显示资金区。打开档案后只准备分区代码，点击订单才读流水。
  const prepareOrder = desktop && !!selection && can("order.read");
  useEffect(() => {
    if (prepareOrder && !document.hidden && navigator.onLine && canWarmModules(false)) void preloadLedgerDetail();
  }, [prepareOrder]);
  const detailTarget = selection?.row ?? detailData?.customer;
  const customer = detailData?.customer;
  const showInstallments = can("installment.read") && detailData?.overview.installment_remaining_total != null;
  const wechatAction = customer && (
    <PermissionGate permission="customer.read">
      <PermissionButton permission="wechat.read" className={inline ? "h5-customer-detail__wechat" : undefined}
        icon={(desktop || inline) && <WechatFilled aria-hidden />}
        onClick={() => { clearDetail(); onClose(); navigate(`/workbench/acquisition?customer_id=${customer.id}`); }}>
        查看关联微信
        {inline && <RightOutlined aria-hidden />}
      </PermissionButton>
    </PermissionGate>
  );
  const basicInfo = customer && (
    <Descriptions className={inline ? "h5-customer-detail__basic" : undefined} column={columns} bordered={!inline} colon={false} size="small">
      {!desktop && <Descriptions.Item label="客户编号" className="customer-detail__number">
        <CopyableValue inline label="客户编号" value={customer.customer_no} />
      </Descriptions.Item>}
      {!desktop && <Descriptions.Item label="名字">{customer.display_name}</Descriptions.Item>}
      {can("customer.contact.read") && partyContactDescriptions(customer, showWechatUids && (
        <Descriptions.Item key="wechat-uids" label="微信 UID">
          <CustomerWechatUids uids={customer.wechat_uids} />
        </Descriptions.Item>
      ))}
      {!desktop && <Descriptions.Item label="状态">
        <StatusTag status={customer.status} optionSet="CUSTOMER_STATUS" />
      </Descriptions.Item>}
      <Descriptions.Item label="创建操作人" span={inline ? 1 : "filled"}>{operatorDisplayName(customer.creator_display_name)}</Descriptions.Item>
      <Descriptions.Item label="备注" span="filled">{customer.note || "-"}</Descriptions.Item>
    </Descriptions>
  );
  const extraFields = customer && (
    <PartyExtraFields scopeLabel="客户建档" values={customer.extra_values}
      fieldDefs={fieldDefs} resource={fieldConfigResource} columns={columns} inline={inline} showIcon={desktop} />
  );
  const content = customer && detailData && (
    <>
      {desktop ? (
        <DesktopPartyDetails metrics={customerMetrics(detailData.overview, showInstallments)} basic={basicInfo} secondary={extraFields} />
      ) : <>
        {basicInfo}
        {wechatAction}
        {inline ? <div className="h5-customer-profile__extra">{extraFields}</div> : extraFields}
        <h3 className="ui-title-spaced customer-detail__section-title">{inline && <BarChartOutlined aria-hidden />}经营概览</h3>
        <StatRow
          className={inline ? "h5-customer-detail__overview" : undefined}
          items={mobileMetrics(detailData.overview, showInstallments, inline)}
        />
      </>}
      {(can("wechat.read") || can("lead.read")) && <CustomerLatestFollowup key={`history-${customer.id}`} customerId={customer.id} onOpen={id => {
        clearDetail(); onClose(); navigate(`/workbench/acquisition?customer_id=${customer.id}&conversation_id=${id}`);
      }} />}
      {can("lead.read") && <CustomerLeadSection key={`leads-${customer.id}`} customer={customer} inline={inline} />}
      <h3 className="ui-title-spaced customer-detail__section-title">{(inline || desktop) && <UnorderedListOutlined aria-hidden />}关联订单</h3>
      <DataTable<CustomerBusiness>
        className="h5-customer-detail__orders"
        rowKey="order_id"
        h5Summary={["order_no", "status", "roles", "profit", "trade_date"]}
        columns={[
          { title: "订单", dataIndex: "order_no", render: (_, row) => <PartyOrderNumber key={row.order_id} order={row} refresh={loadDetail} refreshList={onOrderChanged} /> },
          ...(!inline ? [{ title: "业务", render: (_value: unknown, row: CustomerBusiness) => orderTypeLabel(row.order_type) }] : []),
          {
            title: "角色",
            dataIndex: "roles",
            render: (_value, row) =>
              row.roles
                .map((role) => configurableLabel("ORDER_CUSTOMER_ROLE", role))
                .join("、") || "-",
          },
          { title: "状态", dataIndex: "status", render: (_value, row) => <StatusTag status={row.status} optionSet="ORDER_STATUS" /> },
          ...(inline ? [{ title: "利润", dataIndex: "profit", render: (value: string | null | undefined) => <MoneyText value={value} yuan emptyText="—" /> }] : []),
          { title: "日期", dataIndex: "trade_date" },
        ]}
        rows={detailData.business}
        pageSize={20} resetKey={customer.id}
        pagination={detailData.business.length > 20 ? undefined : false}
        emptyText="暂无关联订单"
      />
      {showInstallments && <>
        <h3 className="ui-title-spaced customer-detail__section-title">{(inline || desktop) && <WalletOutlined aria-hidden />}分期收款</h3>
        <DataTable<CustomerInstallment>
          h5Summary={["inst_no", "display_status", "remaining_amount", "overdue_periods"]}
          columns={[
            { title: "合约", dataIndex: "inst_no" },
            { title: "订单", dataIndex: "order_no", render: (_, row) => <PartyOrderNumber key={row.order_id} order={row} refresh={loadDetail} refreshList={onOrderChanged} /> },
            { title: "状态", dataIndex: "display_status", render: (status: string) => <StatusTag status={status} optionSet="INSTALLMENT_STATUS" /> },
            { title: "已收", align: "right", render: (_value, row) => <MoneyText value={row.paid_amount} yuan emptyText="—" /> },
            { title: "剩余", dataIndex: "remaining_amount", align: "right", render: (_value, row) => <MoneyText value={row.remaining_amount} yuan emptyText="—" /> },
            { title: "逾期", dataIndex: "overdue_periods", render: (_value, row) => row.overdue_periods > 0 ? `逾期 ${row.overdue_periods} 期` : !inline && "-" },
          ]}
          rows={detailData.installments}
          pageSize={20} resetKey={customer.id}
          pagination={detailData.installments.length > 20 ? undefined : false}
          emptyText="暂无分期合约"
        />
      </>}
    </>
  );
  if (inline) return selection ? <H5DetailPage inlineHeading className="h5-customer-detail h5-customer-profile"
    loading={detailLoading} error={detailError} onRetry={loadDetail} emptyText="未找到这条客户"
    title="客户详情" parent={parent} parentLabel="客户列表" action={customer &&
      <H5PartyActions key={customer.id} party={customer} onEdit={row => { clearDetail(); onRequestEdit(row); }}
        onMerge={onRequestMerge} onChangeStatus={onChangeStatus} />}>
    {content}
  </H5DetailPage> : null;
  return (
    <PartyDetailDrawer
      loadingLabel="正在加载客户详情" loading={detailLoading} error={detailError}
      onRetry={() => void loadDetail()}
      party={customer}
      title={<OverlayTitle icon={<IdcardOutlined />}>{detailTarget ? `客户档案 · ${detailTarget.customer_no}` : "客户档案"}</OverlayTitle>}
      open={selection !== null}
      onClose={() => { clearDetail(); onClose(); }}
      mobileWidth="min(720px, 100%)"
      extra={wechatAction}
      onEdit={row => { clearDetail(); onRequestEdit(row); }}
    >
      {content}
    </PartyDetailDrawer>
  );
}
