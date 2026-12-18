import { PercentageOutlined } from "@ant-design/icons";
import { Button, Spin } from "antd";
import { useLayoutEffect, useRef } from "react";
import { useModalDiscard } from "@/shared/ui/modals/useModalDiscard";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { BusinessActionModal, ErrorBanner, PermissionButton } from "../../../shared/ui";
import { InventoryAccountSummary } from "../inventory/InventoryAccountSummary";
import "./RebateModal.css";
import { RebateDetails } from "./RebateDetails";
import { RebateRegistrationForm } from "./RebateRegistrationForm";
import { type InventoryRebateProps, useInventoryRebate } from "./useInventoryRebate";

export function InventoryRebateModal(props: InventoryRebateProps) {
  const mobile = useH5Viewport();
  const {
    open, config, configReady, configError, retryConfig, customFieldCount, labels,
    loading, error, detailsError, retryDetails, employeesError, employeesLoading, retryEmployees,
    form, editForm, formId, rebateOptions, availableKinds, unavailableMessage, employees,
    rebates, editTarget, editError, editSubmitting, submitting,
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
  const dialog = (
    <BusinessActionModal
      h5FormCards
      h5Sheet="adaptive"
      title="登记返点"
      desktopPresentation={{ icon: <PercentageOutlined aria-hidden />, addCancel: true }}
      fieldCount={3 + customFieldCount}
      open={open}
      destroyOnHidden
      wrapClassName="inventory-rebate-modal"
      onCancel={requestClose}
      layoutScope="INVREBATE" desktopMinWidth={720}
      cancelText="取消"
      cancelButtonProps={{ disabled: submitting || editSubmitting }}
      footer={mobile ? null : submitButton}
    >
      <ErrorBanner error={error} />
      <ErrorBanner error={detailsError} />
      <ErrorBanner error={employeesError} onRetry={retryEmployees} retrying={employeesLoading} />
      <InventoryAccountSummary account={props.account} />
      {detailsError ? <Button onClick={retryDetails}>重试加载</Button> : loading ? <Spin size="small" /> : (
        <RebateRegistrationForm
          submitButton={mobile ? submitButton : null} hasCustomFields={customFieldCount > 0}
          onChange={() => { entryChanged.current = true; }}
          config={config} configReady={configReady} configError={configError} retryConfig={retryConfig}
          form={form} formId={formId} rebateOptions={rebateOptions} availableKinds={availableKinds} unavailableMessage={unavailableMessage}
          employees={employees} labels={labels} onSubmit={submit} submitting={submitting}
        />
      )}
      {!loading && !detailsError ? (
        <RebateDetails
          onChange={() => { editChanged.current = true; }}
          mobile={mobile}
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
