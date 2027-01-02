import { CashflowProof } from "@/finance/shared/ProofGallery";
import { CashflowRecordLink } from "../cashflow/CashflowRecordLink";
/** 工资员工明细展示（PC 展开区与 H5 历史区共用，拆分自 PayrollPanel）。 */
import { Alert, Typography } from "antd";
import { ApartmentOutlined, GiftOutlined, MinusCircleOutlined, WalletOutlined } from "@ant-design/icons";
import type { ReactNode } from "react";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { profitRuleLabel } from "@/shared/lib/labels";
import { H5Actions } from "@h5/shared/ui/H5Actions";
import { ConfirmButton, MoneyText, StatusTag } from "../../shared/ui";
import { CopyableValue } from "../../shared/ui/CopyableValue";
import { ExpandedDetailSection } from "@/shared/ui/details/ExpandedDetailSection";
import type { PayrollRow } from "../../shared/api/payroll.api";

function PayrollDetailGroup({ title, icon, mobile, children }: { title: string; icon: ReactNode; mobile: boolean; children: ReactNode[] }) {
  if (!children.length) return null;
  if (mobile) return <><Typography.Title level={3} className="ui-section-heading">{title}</Typography.Title>{children}</>;
  return <ExpandedDetailSection className="payroll-detail__group" title={title} icon={icon} count={`${children.length} 笔`}>
    {children}
  </ExpandedDetailSection>;
}

export function PayrollDetailView({ row, month, accountingStart, periodEnd, mobile, canManage, actionsBlocked, poolName, onRemoveItem }: {
  row: PayrollRow;
  month: string; accountingStart: string; periodEnd: string;
  mobile: boolean;
  canManage: boolean;
  actionsBlocked: boolean;
  poolName: (id: number) => string;
  onRemoveItem: (id: number) => Promise<void>;
}) {
  const flowLink = (number: string, payment: PayrollRow["payments"][number], label: string) =>
    <CashflowRecordLink number={number} poolId={payment.pool_id} poolName={poolName(payment.pool_id)}
      studio copyLabel={mobile ? undefined : label} />;
  const renderItem = (item: PayrollRow["items"][number]) => {
    const amount = <>{item.kind === "BONUS" ? "+" : "−"}<MoneyText value={item.amount} /></>;
    const remove = canManage && !row.locked_at && <ConfirmButton dialog permission="payroll.manage" size="small" danger disabled={actionsBlocked} title={`删除${item.name}？`} description="删除后该笔奖金或扣款将从工资中移除。" details={[{ label: "员工", value: row.user_name }, { label: "工资月份", value: month.slice(0, 7) }, { label: item.name, value: <MoneyText value={item.amount} yuan /> }]} okText="确认删除" onConfirm={() => onRemoveItem(item.id)}>删除</ConfirmButton>;
    return mobile ? <H5Actions as="div" key={item.id}>
      {item.name} {amount} {item.recognized_on && <span>核算日期 {item.recognized_on}</span>}{item.note && <span className="payroll-detail__note"> · {item.note}</span>} {remove}
    </H5Actions> : (
      <div key={item.id} className="payroll-detail__entry">
        <div>{item.name}{item.recognized_on && <small>核算日期 {item.recognized_on}</small>}{item.note && <small>{item.note}</small>}</div>
        <strong>{amount}</strong>
        {remove}
      </div>
    );
  };
  return <div className={mobile ? "payroll-history" : "payroll-detail payroll-detail--desktop"}>
    <div className="payroll-detail__note">核算周期 {accountingStart} 至 {periodEnd}</div>
    {!row.pending_orders.length && !row.orders.length && !row.items.length && !row.payments.length &&
      <div className="muted">本月暂无工资明细</div>}
    {mobile ? row.pending_orders.map(item => <Alert key={item.order_id} type="warning" showIcon message={<>订单 {item.order_no ?? item.order_id} 分润{item.reason}，<a href={`#/business/ledger?allocation_order_id=${item.order_id}`}>前往处理</a>。</>} />) : row.pending_orders.length > 0 && (
      <Alert type="warning" showIcon message={
        <div className="payroll-detail__pending">
          <strong>分润待处理（{row.pending_orders.length} 笔）</strong>
          {row.pending_orders.map(item => (
            <a key={item.order_id} href={`#/business/ledger?allocation_order_id=${item.order_id}`}>
              {item.order_no ?? item.order_id} · {item.reason}
            </a>
          ))}
        </div>
      } />
    )}
    <PayrollDetailGroup title="订单分润" icon={<ApartmentOutlined />} mobile={mobile}>
      {row.orders.map(item => {
        const rule = profitRuleLabel(item.rule, item.direction)
          + (item.recognized_on ? ` · 核算日期 ${item.recognized_on}` : "")
          + (item.deferred_from ? ` · 补录分润（原月份 ${item.deferred_from.slice(0, 7)}）` : "");
        return mobile ? <div key={item.order_id}>订单 {item.order_no} · {rule} <MoneyText value={item.amount} yuan /></div> : (
          <div key={item.order_id} className="payroll-detail__entry">
            <div>订单 {item.order_no && <CopyableValue inline label="订单编号" value={item.order_no} />}<small>{rule}</small></div>
            <strong><MoneyText value={item.amount} /></strong>
          </div>
        );
      })}
    </PayrollDetailGroup>
    {mobile ? <PayrollDetailGroup title="奖金和扣款" icon={<GiftOutlined />} mobile>
      {row.items.map(renderItem)}
    </PayrollDetailGroup> : <>
      <PayrollDetailGroup title="奖金明细" icon={<GiftOutlined />} mobile={false}>
        {row.items.filter(item => item.kind === "BONUS").map(renderItem)}
      </PayrollDetailGroup>
      <PayrollDetailGroup title="扣款明细" icon={<MinusCircleOutlined />} mobile={false}>
        {row.items.filter(item => item.kind === "DEDUCTION").map(renderItem)}
      </PayrollDetailGroup>
    </>}
    <PayrollDetailGroup title="发放记录" icon={<WalletOutlined />} mobile={mobile}>
      {row.payments.map(item => {
        const amount = item.effective_amount ?? item.amount;
        const deduction = item.effective_deduction_amount ?? item.deduction_amount;
        const status = item.voided_at ? "历史已撤销" : item.partially_reversed ? "部分冲销" : "已锁定";
        const original = (item.voided_at || item.partially_reversed) && (
          <small>原实发 {item.amount} · 原扣款 {item.deduction_amount}</small>
        );
        return mobile ? <div key={item.id}>
            {item.occurred_on} · {poolName(item.pool_id)} <MoneyText value={amount} yuan />
            <div>发放凭证 <CashflowProof number={item.flow_no} studio label="发放凭证" /></div>
            <div className="payroll-detail__note">流水 {flowLink(item.flow_no, item, "流水编号")} · 操作人 {item.operator} · {status}</div>
            {item.deduction_flow_no && <div className="payroll-detail__note">扣款 {deduction} · 流水 {flowLink(item.deduction_flow_no, item, "扣款流水编号")}</div>}
            {original}
            {item.note && <div className="payroll-detail__note">{item.note}</div>}
          </div> : (
            <div key={item.id} className="payroll-detail__entry payroll-detail__payment">
              <div>{item.occurred_on}<small>流水 {flowLink(item.flow_no, item, "流水编号")}</small>
                {item.deduction_flow_no && <small>扣款 {deduction} · 流水 {flowLink(item.deduction_flow_no, item, "扣款流水编号")}</small>}</div>
              <div>{poolName(item.pool_id)}<small>操作人 {item.operator}</small></div>
              <div><strong><MoneyText value={amount} /></strong>
                <small>发放凭证 <CashflowProof number={item.flow_no} studio label="发放凭证" /></small>
              </div>
              <StatusTag status={item.voided_at ? "VOIDED" : item.partially_reversed ? "PARTIAL" : "LOCKED"} label={status} />
              {original}
              {item.note && <small className="payroll-detail__note">{item.note}</small>}
            </div>
        );
      })}
    </PayrollDetailGroup>
    {row.locked_at && <div className="payroll-detail__locked">锁定时间：{formatDateTimeMinute(row.locked_at)}</div>}
  </div>;
}
