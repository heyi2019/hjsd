import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ReconciliationSummary } from "./ReconciliationSummary";
import { HelpHint } from "@/shared/ui/HelpHint";
import { Alert, Checkbox, Form, Input } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { MoneyInput, MoneyText, StatusTag, Select } from "../../../shared/ui";
import { useSession } from "../../../shared/state/session";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import { money, today } from "../../../shared/lib/format";
import { requiredMoneyRules } from "../../../shared/lib/validators";
import type { FinancePageController } from "../../controller/useFinancePageController";
import { FundsActionModal } from "../../shared/FundsActionModal";
import { poolOptions } from "../../shared/poolOptions";
import { useReconciliationPreview } from "../useReconciliationPreview";
import { FundEvidenceField } from "../../../business/shared/forms/EvidenceImagesField";
import "../reconciliation.css";

export function ReconciliationModal({ ctrl }: { ctrl: Pick<FinancePageController["reconciliation"], "reconciliationOpen" | "setReconciliationOpen" | "reconciliationForm" | "existingReconciliation" | "checkAccount" | "submitReconciliation" | "write" | "pools" | "employees" | "employeesReady" | "employeeError" | "reloadEmployees" | "fundsReady"> }) {
  const { reconciliationOpen, setReconciliationOpen, reconciliationForm, submitReconciliation, write, pools, employees } = ctrl;
  const mobile = useH5Viewport();
  const options = useMemo(() => poolOptions(pools), [pools]);
  const selectedId = mobile ? undefined : ctrl.checkAccount?.id;
  const { can } = useSession();
  const canRecord = can("reconciliation.create");
  const canCalibrate = can("reconciliation.calibrate");
  // 弹窗和字段配置均按需加载，初始日期可读后再写入默认值。
  const date = Form.useWatch("reconciled_on", reconciliationForm) as string | undefined;
  const defaultApplied = useRef(false);
  useEffect(() => {
    if (!reconciliationOpen) { defaultApplied.current = false; return; }
    if (defaultApplied.current || !date) return;
    const currentDate = today();
    if (date !== currentDate) reconciliationForm.setFieldValue("reconciled_on", currentDate);
    if (!ctrl.fundsReady) return;
    defaultApplied.current = true;
    const pool = pools.find((item) => item.status === "ACTIVE" && (selectedId == null ? item.is_default : item.id === selectedId));
    if (pool && reconciliationForm.getFieldValue("pool_id") == null && !reconciliationForm.isFieldTouched("pool_id")) {
      reconciliationForm.setFieldsValue({ pool_id: pool.id, account_label: pool.name });
    }
  }, [reconciliationOpen, reconciliationForm, date, ctrl.fundsReady, pools, selectedId]);
  const poolId = Form.useWatch("pool_id", reconciliationForm) as number | undefined;
  const poolName = pools.find((pool) => pool.id === poolId)?.name;
  // 既有自定义字段可依赖账户名称。名称随选中的资金池变化。
  useEffect(() => {
    if (!reconciliationOpen || !date || reconciliationForm.getFieldValue("pool_id") !== poolId) return;
    if (reconciliationForm.getFieldValue("account_label") !== poolName) {
      reconciliationForm.setFieldValue("account_label", poolName);
    }
  }, [poolId, poolName, date, reconciliationOpen, reconciliationForm]);
  const listed = ctrl.existingReconciliation(poolId, date);
  const statement = Form.useWatch("statement_balance", reconciliationForm) as string | undefined;
  const { record, balance, difference, showReason, loadingMessage, error, retry, onSubmitReasonError } = useReconciliationPreview({
    open: reconciliationOpen, poolId, date, statement,
    lookupRecord: !mobile && !listed && can("reconciliation.read"), clearError: write.clearError,
  });
  const existing = listed ?? record;
  const [approved, setApproved] = useState("");
  const key = JSON.stringify([reconciliationOpen, poolId, date, statement, balance]);
  useEffect(() => setApproved(""), [key]);
  const eligible = !existing && canCalibrate && showReason && difference !== undefined && Boolean(date && date <= today());
  const adjust = eligible && approved === key;
  return (
    <FundsActionModal h5FormCards
      proofField={<FundEvidenceField title="对账凭证" amountField="statement_balance" />}
      title={canRecord ? "新增资金对账" : "校准余额"} fieldCount={8} wrapClassName="reconciliation-modal" compactActions
      open={reconciliationOpen} onCancel={() => { setReconciliationOpen(false); reconciliationForm.resetFields(); }}
      scope="FUNDRECON" form={reconciliationForm} onFinish={(values) => {
        if (existing || balance === undefined || (!canRecord && !adjust)) return;
        void submitReconciliation({ ...values, adjust_balance: adjust, expected_system_balance: balance },
          onSubmitReasonError(() => reconciliationForm.setFieldValue("reason", "")));
      }}
      accounts={{ ready: ctrl.fundsReady, pools, fields: ["pool_id"] }}
      initialValues={{ reconciled_on: today() }}
      write={write} permission={adjust || !canRecord ? "reconciliation.calibrate" : "reconciliation.create"}
      submitDisabled={balance === undefined || Boolean(existing) || (!canRecord && !adjust)} submitLabel={adjust || !canRecord ? "确认校准余额" : "提交对账"} employees={employees} employeesReady={ctrl.employeesReady} employeeError={ctrl.employeeError} reloadEmployees={ctrl.reloadEmployees} showOperator
      intro={existing && <Alert type="warning" showIcon role="alert" message="该资金账户在此日期已有对账记录"
        description={mobile ? <details key={existing.id}><summary>查看已有对账记录</summary>
          {existing.reconciled_on} · 账面余额 {money(existing.effective_balance ?? existing.statement_balance)} 元 · 差异 {money(existing.effective_difference ?? existing.difference)} 元
        </details> : <details className="reconciliation-existing" key={existing.id}>
          <summary>查看原记录</summary>
          <ReconciliationSummary row={existing} />
          {existing.effective_balance != null && existing.effective_balance !== existing.statement_balance &&
            <div>更正后余额 {money(existing.effective_balance)} 元 · 差异 {money(existing.effective_difference ?? existing.difference)} 元</div>}
          <div>操作人 {existing.operator || "—"}{existing.note && ` · 说明 ${existing.note}`}</div>
        </details>} />}
    >
      <CfgItem name="pool_id" fixedLabel="资金账户" rules={[{ required: true }]}><Select aria-label="资金账户" options={options} /></CfgItem>
      <CfgItem hidden name="reconciled_on" label="对账日期" rules={[{ required: true }]}><input type="hidden" /></CfgItem>
      {!mobile && <Form.Item label="对账日期"><time dateTime={date}>{date}</time></Form.Item>}
      <Form.Item label="系统余额"><span className="reconciliation-modal__balance" aria-live="polite">{balance !== undefined ? money(balance) : loadingMessage}</span></Form.Item>
      <CfgItem name="statement_balance" label="账面余额" rules={requiredMoneyRules("账面余额")}><MoneyInput placeholder="填写实际余额" /></CfgItem>
      <div className="reconciliation-modal__difference" data-mismatch={showReason || undefined} aria-live="polite"><HelpHint label="差异" text="差异">账面余额 − 系统余额</HelpHint>：{mobile || difference === undefined
          ? <strong>{difference === undefined ? "—" : money(difference)}</strong>
          : <><MoneyText value={difference} tone="auto" strong />
            <StatusTag status={showReason ? "OPEN" : "MATCHED"} color={showReason ? "warning" : "success"} label={showReason ? "待处理" : "已对平"} /></>}
        <span className="reconciliation-modal__hint">提交时按最新流水重新计算</span>
        {!canRecord && !existing && <p>请填写有差异的实际余额，核对后勾选“以此余额校准”。</p>}
        {eligible && <div>
          <Checkbox checked={adjust} disabled={write.pending} onChange={event => setApproved(event.target.checked ? key : "")}>以此余额校准</Checkbox>
          {adjust && mobile && <p>将 {date} 的余额从 {money(balance)} 元调至 {money(statement)} 元。差额单独记录，后续收支从新余额继续计算。</p>}
          {adjust && !mobile && <div className="reconciliation-adjustment">
            <dl className="reconciliation-summary__values">
              <div><dt>校准前余额</dt><dd><MoneyText value={balance} /></dd></div>
              <div><dt>校准后余额</dt><dd><MoneyText value={statement} /></dd></div>
              <div><dt>变化金额</dt><dd><MoneyText value={difference} tone="auto" strong /></dd></div>
            </dl>
            差额单独记录，后续收支从新余额继续计算。
          </div>}
        </div>}
      </div>
      {error ? <Alert className="reconciliation-modal__message" type="error" showIcon message={error} action={<LocalActionButton size="small" onRetry={retry}>重试</LocalActionButton>} /> : null}
      <Form.Item name="account_label" hidden getValueProps={value => ({ value: value ?? "" })}><input type="hidden" /></Form.Item>
      <CfgItem name="reason" label="差异原因" className="reconciliation-modal__reason ui-align-label-to-control" extra="有差异时必填"
        alwaysActive={showReason}><Input.TextArea rows={1} /></CfgItem>
      <CfgItem name="note" label="说明"><Input /></CfgItem>
    </FundsActionModal>
  );
}
