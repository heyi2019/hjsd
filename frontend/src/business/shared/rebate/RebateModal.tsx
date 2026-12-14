import { PercentageOutlined } from "@ant-design/icons";
import { Button, Spin } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { Account } from "../../../shared/api/types/accounts";
import { BusinessActionModal, ErrorBanner, PermissionButton } from "../../../shared/ui";
import { InventoryAccountSummary } from "../inventory/InventoryAccountSummary";
import "./RebateModal.css";
import { RebateDetails } from "./RebateDetails";
import { RebateRegistrationForm } from "./RebateRegistrationForm";
import { useInventoryRebate } from "./useInventoryRebate";

export function InventoryRebateModal(props: {
  account: Account | null;
  onClose: () => void;
  onCreated: (account: Account) => void | Promise<void>;
}) {
  const mobile = useH5Viewport();
  const {
    open, config, configReady, configError, retryConfig, customFieldCount, labels,
    loading, error, detailsError, retryDetails, employeesError, employeesLoading, retryEmployees,
    form, editForm, formId, rebateOptions, availableKinds, unavailableMessage, employees,
    rebates, editTarget, editError, editSubmitting, submitting,
    submit, submitEdit, close, startEdit, setEditTarget, setEditError,
  } = useInventoryRebate(props);

  return (
    <BusinessActionModal
      h5Card
      title="登记返点"
      desktopPresentation={{ icon: <PercentageOutlined aria-hidden />, addCancel: true }}
      fieldCount={3 + customFieldCount}
      open={open}
      destroyOnHidden
      wrapClassName="inventory-rebate-modal"
      onCancel={close}
      width={mobile ? 900 : 760}
      cancelText="取消"
      cancelButtonProps={{ disabled: submitting || editSubmitting }}
      footer={
        <PermissionButton permission="order.event.post" type="primary" aria-label="确认登记" loading={submitting} disabled={!configReady || loading || !availableKinds.length} onClick={() => form.submit()}>
          确认登记
        </PermissionButton>
      }
    >
      <ErrorBanner error={error} />
      <ErrorBanner error={detailsError} />
      <ErrorBanner error={employeesError} onRetry={retryEmployees} retrying={employeesLoading} />
      <InventoryAccountSummary account={props.account} />
      {detailsError ? <Button onClick={retryDetails}>重试加载</Button> : loading ? <Spin size="small" /> : (
        <RebateRegistrationForm
          config={config} configReady={configReady} configError={configError} retryConfig={retryConfig}
          form={form} formId={formId} rebateOptions={rebateOptions} availableKinds={availableKinds} unavailableMessage={unavailableMessage}
          employees={employees} labels={labels} onSubmit={submit} submitting={submitting}
        />
      )}
      {!loading && !detailsError ? (
        <RebateDetails
          mobile={mobile}
          rebates={rebates} employees={employees} editTarget={editTarget} editForm={editForm}
          editError={editError} editSubmitting={editSubmitting}
          configReady={configReady} formId={formId} onSave={submitEdit}
          onStartEdit={startEdit} onCancelEdit={() => { setEditTarget(null); setEditError(null); }}
        />
      ) : null}
    </BusinessActionModal>
  );
}
