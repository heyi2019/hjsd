import type { PartyDetailSelection } from "../shared/usePartyDetailSelection";
import { partyContactDescriptions } from "../shared/partyContactDescriptions";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { BarChartOutlined, IdcardOutlined, RightOutlined, UnorderedListOutlined, WalletOutlined, WechatFilled } from "@ant-design/icons";
import { H5PartyActions } from "@h5/customers/shared/H5PartyActions";
import { H5DetailPage } from "@h5/shared/ui/H5DetailPage";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Descriptions } from "antd";
import { useNavigate } from "react-router-dom";
import { PartyExtraFields } from "../shared/PartyExtraFields";
import { customersApi } from "../../shared/api/customers.api";
import type { Customer, CustomerBusiness, CustomerInstallment } from "../../shared/api/types/customers";
import type { OrderFormField } from "../../shared/api/types/forms";
import { usePartyDetail } from "../shared/usePartyDetail";
import { PartyDetailDrawer } from "../shared/PartyDetailDrawer";
import { orderTypeLabel } from "../../shared/lib/labels";
import { configurableLabel } from "../../shared/lib/optionSets";
import { useSession } from "../../shared/state/session";
import { DataTable, MoneyText, PermissionButton, PermissionGate, StatRow, StatusTag } from "../../shared/ui";
import type { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { CustomerWechatUids } from "./CustomerWechatUids";
import "@h5/customers/shared/H5CustomerDetail.css";
import "./CustomerDetailDrawer.css";

async function fetchDetail(id: number) {
  const data = await customersApi.detail(id);
  if (!data?.customer || !data.overview || !Array.isArray(data.business) || !Array.isArray(data.installments)) throw new Error("客户详情数据不完整，请重新加载");
  return data;
}

export function CustomerDetailDrawer({
  selection,
  fieldDefs,
  fieldConfigResource,
  onClose,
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
  onRequestEdit: (target: Customer) => void;
}) {
  const mobile = useH5Viewport();
  const desktop = !mobile && !inline;
  const { can } = useSession();
  const showWechatUids = can("wechat.read");
  const columns = inline || !mobile ? 2 : 1;
  const navigate = useNavigate();
  const { detailData, detailError, detailLoading, loadDetail, clearDetail } = usePartyDetail(selection, fetchDetail);
  const detailTarget = selection?.row ?? detailData?.customer;
  const customer = detailData?.customer;
  const wechatAction = customer && (
    <PermissionGate permission="customer.read">
      <PermissionButton permission="wechat.read" className={inline ? "h5-customer-detail__wechat" : undefined}
        icon={inline && <WechatFilled aria-hidden />}
        onClick={() => { clearDetail(); onClose(); navigate(`/workbench/acquisition?customer_id=${customer.id}`); }}>
        查看关联微信
        {inline && <RightOutlined aria-hidden />}
      </PermissionButton>
    </PermissionGate>
  );
  const content = customer ? (
          <>
            {desktop && <div className="customer-detail__heading">
              <h3 className="customer-detail__section-title">基本信息</h3>
              {wechatAction}
            </div>}
            <Descriptions className={inline ? "h5-customer-detail__basic" : undefined} column={columns} bordered={!inline} colon={false} size="small">
              <Descriptions.Item label="客户编号" className="customer-detail__number">
                <CopyableValue inline label="客户编号" value={customer.customer_no} />
              </Descriptions.Item>
              <Descriptions.Item label="名字">{desktop ? <strong>{customer.display_name}</strong> : customer.display_name}</Descriptions.Item>
              {partyContactDescriptions(customer, showWechatUids && (
                <Descriptions.Item key="wechat-uids" label="微信 UID">
                  <CustomerWechatUids uids={customer.wechat_uids} />
                </Descriptions.Item>
              ))}
              <Descriptions.Item label="状态">
                <StatusTag status={customer.status} optionSet="CUSTOMER_STATUS" />
              </Descriptions.Item>
              <Descriptions.Item label="创建操作人" span={!inline && showWechatUids ? columns : 1}>{operatorDisplayName(customer.creator_display_name)}</Descriptions.Item>
              <Descriptions.Item label="备注" span="filled">{customer.note || "-"}</Descriptions.Item>
            </Descriptions>
            {!desktop && wechatAction}
            <PartyExtraFields scopeLabel="客户建档" values={customer.extra_values}
              fieldDefs={fieldDefs} resource={fieldConfigResource} columns={columns} inline={inline} />
            {detailData ? (
              <>
                <h3 className="ui-title-spaced customer-detail__section-title">{inline && <BarChartOutlined aria-hidden />}经营概览</h3>
                <StatRow
                  className={inline ? "h5-customer-detail__overview" : undefined}
                  items={[
                    { label: "关联订单", amount: detailData.overview.order_count, kind: "count" },
                    { label: "进行中订单", amount: detailData.overview.active_order_count, kind: "count" },
                    { label: "已完成订单", amount: detailData.overview.completed_order_count, kind: "count" },
                    { label: "累计利润", amount: detailData.overview.cumulative_profit, kind: "money", yuan: inline },
                    { label: "分期已收", amount: detailData.overview.installment_paid_total, kind: "money", yuan: inline },
                    { label: "分期应收", amount: detailData.overview.installment_receivable_total, kind: "money", yuan: inline },
                    { label: "剩余应收", amount: detailData.overview.installment_remaining_total, kind: "money", yuan: inline, tone: "warn" },
                    { label: "逾期期数", amount: detailData.overview.overdue_period_count, kind: "count", tone: detailData.overview.overdue_period_count > 0 ? "warn" : "plain" },
                  ]}
                />
                <h3 className="ui-title-spaced customer-detail__section-title">{inline && <UnorderedListOutlined aria-hidden />}关联订单</h3>
                <DataTable<CustomerBusiness>
                  className="h5-customer-detail__orders"
                  rowKey="order_id"
                  h5Summary={["order_no", "status", "roles", "profit", "trade_date"]}
                  columns={[
                    { title: "订单", dataIndex: "order_no" },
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
                <h3 className="ui-title-spaced customer-detail__section-title">{inline && <WalletOutlined aria-hidden />}分期收款</h3>
                <DataTable<CustomerInstallment>
                  h5Summary={["inst_no", "display_status", "remaining_amount", "overdue_periods"]}
                  columns={[
                    { title: "合约", dataIndex: "inst_no" },
                    { title: "订单", dataIndex: "order_no" },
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
              </>
            ) : null}
          </>
  ) : null;
  if (inline) return selection ? <H5DetailPage className="h5-customer-detail"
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
        title={<OverlayTitle icon={<IdcardOutlined />}>{detailTarget ? `客户档案 · ${detailTarget.customer_no}` : "客户档案"}</OverlayTitle>}
        open={selection !== null}
        onClose={() => { clearDetail(); onClose(); }}
        width={desktop ? "min(860px, 100%)" : "min(720px, 100%)"}
        rootClassName={desktop ? "customer-detail-design" : undefined}
        extra={
          customer && customer.status === "ACTIVE" ? (
            <PermissionButton
              permission="customer.update"
              size="small"
              onClick={() => { clearDetail(); onRequestEdit(customer); }}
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
