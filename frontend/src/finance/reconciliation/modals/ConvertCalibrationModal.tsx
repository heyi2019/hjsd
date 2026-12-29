import { DetailLoading } from "@/shared/ui/PageLoading";
import { ReconciliationSummary } from "./ReconciliationSummary";
import "@/shared/ui/modals/RegistrationDesign.css";
import { ReconciliationOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Alert, Descriptions, Flex } from "antd";
import { useCallback, useEffect, useState } from "react";
import { normalizeError, type NormalizedError } from "../../../shared/api/client";
import { reconciliationsApi } from "../../../shared/api/reconciliations.api";
import type { CalibrationPreview, Reconciliation } from "../../../shared/api/types/finance";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { isMoneyString, sumMoney } from "../../../shared/lib/money";
import { BusinessActionModal, BusinessRegistrationSection, InlineError, MoneyText, PermissionButton } from "../../../shared/ui";
import { appMessage } from "../../../shared/ui/appFeedback";
import { refreshAfterFinanceWrite } from "../../shared/refreshAfterFinanceWrite";

export function ConvertCalibrationModal({ row, load, onClose }: {
  row: Reconciliation;
  load: () => Promise<void>;
  onClose: () => void;
}) {
  const session = useRequestSession(row.id);
  const write = useAsyncAction();
  const [preview, setPreview] = useState<CalibrationPreview>();
  const [error, setError] = useState<NormalizedError>();
  const read = useCallback(async () => {
    const token = session.start();
    setPreview(undefined);
    setError(undefined);
    try {
      const data = await reconciliationsApi.calibrationPreview(row.id);
      if (![data?.current_balance, data?.projected_balance, data?.statement_balance].every(isMoneyString)) {
        throw new Error("校准预览数据不完整");
      }
      if (session.isCurrent(token)) setPreview(data);
    } catch (err) {
      if (session.isCurrent(token)) setError(normalizeError(err));
    }
  }, [row.id, session]);
  useEffect(() => { void read(); }, [read]);
  const retry = Boolean(error || write.error);
  const unchanged = preview && sumMoney([preview.current_balance]) === sumMoney([preview.projected_balance]);
  const submit = () => {
    if (write.isPending()) return;
    if (retry) {
      write.clearError();
      void read();
      return;
    }
    if (!preview || unchanged) return;
    const token = session.current();
    void write.run(async () => {
      await reconciliationsApi.calibrate(row.id, preview);
      if (!session.isCurrent(token)) return;
      appMessage.success("对账差异已转为校准");
      await refreshAfterFinanceWrite(load);
      if (session.isCurrent(token)) onClose();
    });
  };
  const mobile = useH5Viewport();
  const submitButton = <PermissionButton permission="reconciliation.calibrate" type="primary" loading={write.pending}
    className={mobile ? "h5-form-submit" : undefined}
    disabled={!retry && (!preview || unchanged)} onClick={submit}>{retry ? "重新预览" : "确认转为校准"}</PermissionButton>;
  const heading = row.account_label + " · " + row.reconciled_on;
  const content = <Flex vertical gap={mobile ? "middle" : undefined} className="calibration-preview">
    {!mobile && !preview && <strong>{heading}</strong>}
    <InlineError error={error ?? write.error} />
    {!preview && !error && <DetailLoading message="正在预览校准余额…" />}
    {preview && <>
      {mobile ? <>
      <Descriptions column={1} size="small" items={[
        { key: "original", label: "登记时系统余额", children: <MoneyText value={row.system_balance} /> },
        { key: "actual", label: "登记时实际余额", children: <MoneyText value={preview.statement_balance} /> },
        { key: "difference", label: "登记差异", children: <MoneyText value={row.difference} /> },
        { key: "current", label: "当前余额", children: <MoneyText value={preview.current_balance} /> },
        { key: "after", label: "校准后余额", children: <MoneyText value={preview.projected_balance} strong /> },
      ]} />
      {row.reason && <p>差异原因：{row.reason}</p>}
      </> : <ReconciliationSummary row={row} preview={preview} />}
      {unchanged ? <Alert type="info" showIcon message="差异已消除，无需校准，请核查后核销" /> :
        <p className="muted">按登记时的实际余额校准，保留之后的收支。原记录将标为已校准，不新增收支流水。</p>}
    </>}
  </Flex>;
  return <BusinessActionModal wrapClassName={mobile ? undefined : "registration-design desktop-form-dialog reconciliation-convert"} open h5FormCards size="compact" title="对账差异转为校准"
    desktopPresentation={{ icon: <ReconciliationOutlined aria-hidden />, addCancel: true }}
    closable={!write.pending} maskClosable={!write.pending} cancelButtonProps={{ disabled: write.pending }}
    onCancel={() => {
      if (write.isPending()) return;
      onClose();
      if (retry) void refreshAfterFinanceWrite(load, "对账记录刷新失败，请重试");
    }}
    footer={mobile ? null : submitButton}>
    {mobile ? <BusinessRegistrationSection title={heading} h5Icon={<ReconciliationOutlined />}>
      {content}
      {submitButton}
    </BusinessRegistrationSection> : content}
  </BusinessActionModal>;
}
