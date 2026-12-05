import { Spin } from "antd";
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
  const {
    open, config, configReady, configError, retryConfig, customFieldCount, labels,
    loading, error, form, editForm, formId, rebateOptions, availableKinds, employees,
    rebates, editTarget, editError, editSubmitting, deleteWrite, submitting,
    submit, submitEdit, removeRebate, close, startEdit, setEditTarget, setEditError,
  } = useInventoryRebate(props);

  return (
    <>
    <BusinessActionModal
      mobileCard
      title="登记返点"
      fieldCount={3 + customFieldCount}
      open={open}
      destroyOnHidden
      wrapClassName="inventory-rebate-modal"
      onCancel={close}
      width={900}
      footer={
        <PermissionButton permission="order.event.post" type="primary" aria-label="确认登记" loading={submitting} disabled={!configReady} onClick={() => form.submit()}>
          确认登记
        </PermissionButton>
      }
    >
      <ErrorBanner error={error} />
      <InventoryAccountSummary account={props.account} />
      {loading ? <Spin size="small" /> : (
        <RebateRegistrationForm
          config={config} configReady={configReady} configError={configError} retryConfig={retryConfig}
          form={form} formId={formId} rebateOptions={rebateOptions} availableKinds={availableKinds}
          employees={employees} labels={labels} onSubmit={submit} submitting={submitting}
        />
      )}
      {!loading ? (
        <RebateDetails
          rebates={rebates} employees={employees} editTarget={editTarget} editForm={editForm}
          editError={editError} editSubmitting={editSubmitting} deleting={deleteWrite.pending}
          configReady={configReady} formId={formId} onSave={submitEdit} onRemove={removeRebate}
          onStartEdit={startEdit} onCancelEdit={() => { setEditTarget(null); setEditError(null); }}
        />
      ) : null}
    </BusinessActionModal>
    </>
  );
}
