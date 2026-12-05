import { Alert, Button, Form, Input } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { DateField, MoneyInput, Select, dateValueFromEvent, dateValueProps } from "../../shared/ui";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { money, today } from "../../shared/lib/format";
import { requiredMoneyRules } from "../../shared/lib/validators";
import type { FinancePageController } from "../controller/useFinancePageController";
import { FundsActionModal, poolOptions } from "../shared/FundsActionModal";
import { reconciliationsApi } from "../../shared/api/reconciliations.api";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { isMoneyString, sumMoney } from "../../shared/lib/money";
import "./reconciliation.css";

export function ReconciliationModal({ ctrl }: { ctrl: Pick<FinancePageController, "reconciliationOpen" | "setReconciliationOpen" | "reconciliationForm" | "submitReconciliation" | "write" | "pools" | "employees" | "employeesReady" | "employeeError" | "reloadEmployees" | "fundsReady"> }) {
  const { reconciliationOpen, setReconciliationOpen, reconciliationForm, submitReconciliation, write, pools, employees } = ctrl;
  const defaultApplied = useRef(false);
  useEffect(() => {
    if (!reconciliationOpen) { defaultApplied.current = false; return; }
    if (defaultApplied.current || !ctrl.fundsReady) return;
    defaultApplied.current = true;
    const pool = pools.find((item) => item.status === "ACTIVE" && item.is_default);
    if (pool && reconciliationForm.getFieldValue("pool_id") == null && !reconciliationForm.isFieldTouched("pool_id")) {
      reconciliationForm.setFieldValue("pool_id", pool.id);
    }
  }, [reconciliationOpen, reconciliationForm, ctrl.fundsReady, pools]);
  const poolId = Form.useWatch("pool_id", reconciliationForm) as number | undefined;
  const poolName = pools.find((pool) => pool.id === poolId)?.name;
  // 既有自定义字段可依赖账户名称。名称随选中的资金池变化。
  useEffect(() => {
    if (reconciliationOpen) reconciliationForm.setFieldValue("account_label", poolName);
  }, [poolName, reconciliationOpen, reconciliationForm]);
  const date = Form.useWatch("reconciled_on", reconciliationForm) as string | undefined;
  const statement = Form.useWatch("statement_balance", reconciliationForm) as string | undefined;
  const key = reconciliationOpen && poolId && date ? `${poolId}:${date}` : "";
  const session = useRequestSession(key);
  const [preview, setPreview] = useState<{ key: string; balance?: string; error?: boolean; reasonRequested?: boolean }>({ key: "" });
  const refreshPreview = useCallback((reasonRequested = false) => {
    if (!key || !poolId || !date) {
      setPreview({ key: "" });
      return;
    }
    const token = session.start();
    setPreview({ key, reasonRequested });
    void (async () => {
      try {
        const result = await reconciliationsApi.preview(poolId, date);
        if (session.isCurrent(token)) setPreview({ key, balance: result.system_balance });
      } catch {
        if (session.isCurrent(token)) setPreview({ key, error: true, reasonRequested });
      }
    })();
  }, [key, poolId, date, session]);
  useEffect(() => {
    if (reconciliationOpen) write.clearError();
    refreshPreview();
  }, [reconciliationOpen, write.clearError, refreshPreview]);
  const balance = preview.key === key ? preview.balance : undefined;
  const difference = balance && isMoneyString(statement)
    ? sumMoney([statement, balance.startsWith("-") ? balance.slice(1) : `-${balance}`]) : undefined;
  const showReason = difference !== undefined ? difference !== "0.00" : preview.key === key && preview.reasonRequested;
  return (
    <FundsActionModal
      title="新增资金对账" fieldCount={7} wrapClassName="reconciliation-modal" compactActions
      open={reconciliationOpen} onCancel={() => { setReconciliationOpen(false); reconciliationForm.resetFields(); }}
      scope="FUNDRECON" form={reconciliationForm} onFinish={(values) => {
        const token = session.current();
        void submitReconciliation(values, () => {
          if (session.isCurrent(token)) refreshPreview(true);
        });
      }}
      accounts={{ ready: ctrl.fundsReady, pools, fields: ["pool_id"] }}
      initialValues={{ reconciled_on: today() }}
      write={write} permission="deposit.post" submitLabel="提交对账" employees={employees} employeesReady={ctrl.employeesReady} employeeError={ctrl.employeeError} reloadEmployees={ctrl.reloadEmployees} showOperator
    >
      <CfgItem name="pool_id" fixedLabel="资金账户" rules={[{ required: true }]}><Select aria-label="资金账户" options={poolOptions(pools)} /></CfgItem>
      <CfgItem name="reconciled_on" label="对账日期" rules={[{ required: true }]} getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}><DateField /></CfgItem>
      <Form.Item label="系统余额"><span aria-live="polite">{balance !== undefined ? money(balance) : !key ? "请选择资金账户和日期" : preview.error && preview.key === key ? "加载失败" : "加载中…"}</span></Form.Item>
      <CfgItem name="statement_balance" label="账面余额" rules={requiredMoneyRules("账面余额")}><MoneyInput placeholder="填写实际余额" /></CfgItem>
      <div className="reconciliation-modal__difference" aria-live="polite">差异（账面余额 − 系统余额）：<strong>{difference === undefined ? "—" : money(difference)}</strong><span>提交时按最新流水重新计算</span></div>
      {preview.error && preview.key === key ? <Alert className="reconciliation-modal__message" type="error" showIcon message="系统余额加载失败" action={<Button size="small" onClick={() => refreshPreview(preview.reasonRequested)}>重试</Button>} /> : null}
      <Form.Item name="account_label" hidden><Input type="hidden" /></Form.Item>
      <CfgItem name="reason" label="差异原因" className="reconciliation-modal__reason" extra="有差异时必填"
        alwaysActive={showReason}><Input.TextArea rows={1} /></CfgItem>
      <CfgItem name="note" label="说明"><Input.TextArea rows={1} /></CfgItem>
    </FundsActionModal>
  );
}

export function ResolveModal({ ctrl }: { ctrl: Pick<FinancePageController, "resolveTarget" | "setResolveTarget" | "resolveForm" | "resolveReconciliation" | "write" | "employees" | "employeesReady" | "employeeError" | "reloadEmployees"> }) {
  const { resolveTarget, setResolveTarget, resolveForm, resolveReconciliation, write, employees } = ctrl;
  return (
    <FundsActionModal
      title="核销对账差异" fieldCount={2}
      open={Boolean(resolveTarget)} onCancel={() => { setResolveTarget(null); resolveForm.resetFields(); }}
      scope="FUNDCLEAR" form={resolveForm} onFinish={resolveReconciliation}
      write={write} permission="deposit.post" submitLabel="确认核销" employees={employees} employeesReady={ctrl.employeesReady} employeeError={ctrl.employeeError} reloadEmployees={ctrl.reloadEmployees} showOperator
    >
      <CfgItem name="reason" label="处理说明" rules={[{ required: true }]}><Input.TextArea rows={3} /></CfgItem>
    </FundsActionModal>
  );
}
