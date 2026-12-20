import { RegistrationActions } from "@/shared/ui/modals/BusinessRegistrationForm";
import { sumMoney } from "@/shared/lib/money";
import type { Rebate } from "@/shared/api/types/finance";
import { AccountBookOutlined, ShoppingOutlined, TagOutlined, PercentageOutlined } from "@ant-design/icons";
import { Button, Spin } from "antd";
import { useLayoutEffect, useRef } from "react";
import { useModalDiscard } from "@/shared/ui/modals/useModalDiscard";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { BusinessActionModal, ErrorBanner, MoneyText, PermissionButton } from "../../../shared/ui";
import { InventoryAccountSummary } from "../inventory/InventoryAccountSummary";
import "./RebateModal.css";
import "@h5/business/shared/H5RebateModal.css";
import { RebateDetails } from "./RebateDetails";
import { RebateRegistrationForm } from "./RebateRegistrationForm";
import { type InventoryRebateProps, useInventoryRebate } from "./useInventoryRebate";

export function InventoryRebateModal(props: InventoryRebateProps) {
  const mobile = useH5Viewport();
  const {
    open, config, configReady, configError, retryConfig, customFieldCount, labels,
    loading, error, detailsError, retryDetails, employeesError, employeesLoading, retryEmployees,
    form, editForm, formId, rebateOptions, availableKinds, unavailableMessage, employees,
    showTotals, rebates, editTarget, editError, editSubmitting, submitting,
    submit, submitEdit, close, startEdit, setEditTarget, setEditError,
  } = useInventoryRebate(props);
  const target = `${props.account?.id}:${props.account?.source_order_id}`;
  // 初始化会自动带入返点类型和操作人，只有手动改动才需要确认。
  const entryChanged = useRef(false);
  const editChanged = useRef(false);
  useLayoutEffect(() => { entryChanged.current = false; }, [target]);
  useLayoutEffect(() => { editChanged.current = false; }, [target, editTarget]);
  const { requestClose, confirmation } = useModalDiscard(open, submitting || editSubmitting, close,
    () => entryChanged.current || Boolean(editTarget && editChanged.current), target);

  const submitButton = (
    <PermissionButton permission="order.event.post" type="primary" aria-label="确认登记"
      className={mobile ? "h5-form-submit" : undefined} loading={submitting}
      disabled={!configReady || loading || !availableKinds.length} onClick={() => form.submit()}>
      确认登记
    </PermissionButton>
  );
  const summary = showTotals ? summarizeRebates(rebates) : undefined;
  const dialog = (
    <BusinessActionModal
      h5FormCards
      h5Sheet="adaptive"
      title={!mobile && props.account?.source_order_no ? `登记返点 · ${props.account.source_order_no}` : "登记返点"}
      desktopPresentation={{ icon: <PercentageOutlined aria-hidden /> }}
      fieldCount={3 + customFieldCount}
      open={open}
      destroyOnHidden
      wrapClassName="inventory-rebate-modal"
      onCancel={requestClose}
      layoutScope="INVREBATE" desktopMinWidth={900}
      cancelButtonProps={{ disabled: submitting || editSubmitting }}
      footer={null}
    >
      <ErrorBanner error={error} />
      <ErrorBanner error={detailsError} />
      <ErrorBanner error={employeesError} onRetry={retryEmployees} retrying={employeesLoading} />
      <InventoryAccountSummary account={props.account} />
      {!mobile && summary && <RebateOverview summary={summary} />}
      {detailsError ? <Button onClick={retryDetails}>重试加载</Button> : loading ? <Spin size="small" /> : (
        <RebateRegistrationForm
          submitButton={mobile ? submitButton : null} hasCustomFields={customFieldCount > 0}
          onChange={() => { entryChanged.current = true; }}
          config={config} configReady={configReady} configError={configError} retryConfig={retryConfig}
          form={form} formId={formId} rebateOptions={rebateOptions} availableKinds={availableKinds} unavailableMessage={unavailableMessage}
          employees={employees} labels={labels} onSubmit={submit} submitting={submitting}
        />
      )}
      {!mobile && <RegistrationActions hint="确认登记后，返点将计入所选资金账户的收入" busy={submitting || editSubmitting}>
        {submitButton}
      </RegistrationActions>}
      {!loading && !detailsError ? (
        <RebateDetails
          onChange={() => { editChanged.current = true; }}
          mobile={mobile} summary={summary}
          rebates={rebates} employees={employees} editTarget={editTarget} editForm={editForm}
          editError={editError} editSubmitting={editSubmitting}
          configReady={configReady} formId={formId} onSave={submitEdit}
          onStartEdit={startEdit} onCancelEdit={() => { setEditTarget(null); setEditError(null); }}
        />
      ) : null}
    </BusinessActionModal>
  );
  return <>{dialog}{confirmation}</>;
}

function summarizeRebates(rebates: Rebate[]) {
  const byKind = (kind: Rebate["rebate_type"]) => {
    const rows = rebates.filter(row => row.rebate_type === kind);
    return { count: rows.length, amount: sumMoney(rows.map(row => row.amount)) };
  };
  const buy = byKind("BUY");
  const sell = byKind("SELL");
  return { buy, sell, total: sumMoney([buy.amount, sell.amount]) };
}

function RebateOverview({ summary }: { summary: ReturnType<typeof summarizeRebates> }) {
  const { buy, sell, total } = summary;
  return (
    <section className="rebate-overview" aria-label="返点汇总">
      <div><span><ShoppingOutlined />买号返点</span><MoneyText value={buy.amount} yuan strong /></div>
      <div><span><TagOutlined />卖号返点</span><MoneyText value={sell.amount} yuan strong /></div>
      <div><span><AccountBookOutlined />累计返点</span><MoneyText value={total} yuan strong /></div>
    </section>
  );
}
