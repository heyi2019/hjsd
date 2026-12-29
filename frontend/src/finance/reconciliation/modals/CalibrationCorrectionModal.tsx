import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { EditOutlined } from "@ant-design/icons";
import { Form, Input } from "antd";
import type { Reconciliation } from "../../../shared/api/types/finance";
import { reconciliationsApi } from "../../../shared/api/reconciliations.api";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { formatDateTimeMinute } from "../../../shared/lib/format";
import { formatHundredths, hundredths } from "../../../shared/lib/money";
import { requiredMoneyRules } from "../../../shared/lib/validators";
import { BusinessRegistrationGroup, BusinessRegistrationModal, BusinessRegistrationSection,
  InlineError, MoneyInput, MoneyText, PermissionButton } from "../../../shared/ui";
import { appMessage } from "../../../shared/ui/appFeedback";
import { refreshAfterFinanceWrite } from "../../shared/refreshAfterFinanceWrite";

export function CalibrationHistory({ row }: { row: Reconciliation }) {
  return <>
    <MoneyText value={row.effective_balance ?? row.statement_balance} />
    {!!row.corrections?.length && <H5Disclosure className="calibration-history" summary={<>更正记录（{row.corrections.length}）</>}>
      <p>首次校准 <MoneyText value={row.statement_balance} /> 元 · {row.reason}</p>
      {row.corrections.map(entry => <p key={entry.id}>
        {formatDateTimeMinute(entry.created_at)} · {entry.operator} · <MoneyText value={entry.statement_balance} /> 元 · {entry.reason}
      </p>)}
    </H5Disclosure>}
  </>;
}

type CorrectionValues = { statement_balance: string; reason: string };

export function CalibrationCorrectionModal({ row, onClose, load }: {
  row: Reconciliation;
  onClose: () => void;
  load: () => Promise<void>;
}) {
  const [form] = Form.useForm<CorrectionValues>();
  const write = useAsyncAction();
  const session = useRequestSession(row.id);
  const amount = Form.useWatch("statement_balance", form);
  const previous = row.effective_balance ?? row.statement_balance;
  const originalCents = hundredths(previous);
  const nextCents = typeof amount === "string" ? hundredths(amount) : null;
  const change = nextCents != null && originalCents != null ? formatHundredths(nextCents - originalCents) : undefined;
  const stale = write.error?.details?.field === "expected_correction_id";
  const submit = (values: CorrectionValues) => {
    if (stale || !change || change === "0.00") return;
    const token = session.current();
    void write.run(async () => {
      const history = row.corrections ?? [];
      await reconciliationsApi.correct(row.id, {
        statement_balance: values.statement_balance, reason: values.reason.trim(),
        expected_correction_id: history[history.length - 1]?.id ?? null,
      });
      if (!session.isCurrent(token)) return;
      appMessage.success("校准余额已更正");
      await refreshAfterFinanceWrite(load);
      if (session.isCurrent(token)) onClose();
    });
  };
  const mobile = useH5Viewport();
  const submitButton = <PermissionButton permission="reconciliation.correct" type="primary" loading={write.pending}
    className={mobile ? "h5-form-submit" : undefined}
    disabled={stale || !change || change === "0.00"} onClick={() => form.submit()}>确认更正</PermissionButton>;
  return <BusinessRegistrationModal<CorrectionValues> open h5FormCards title="更正校准余额" fieldCount={4}
    wrapClassName="funds-action-modal calibration-correction-modal registration-design"
    desktopPresentation={{ icon: <EditOutlined aria-hidden />, addCancel: true }}
    closable={!write.pending} maskClosable={!write.pending} cancelButtonProps={{ disabled: write.pending }}
    onCancel={() => {
      if (write.isPending()) return;
      onClose();
      if (stale) void refreshAfterFinanceWrite(load, "对账记录刷新失败，请重试");
    }}
    footer={mobile ? null : submitButton}
    formProps={{ fixedPurpose: "correction", form, disabled: write.pending, onFinish: submit }}>
    <InlineError error={write.error} />
    <BusinessRegistrationSection title={row.account_label + " · " + row.reconciled_on}
      h5Icon={<EditOutlined />} h5Submit={submitButton}>
      <p className="muted">填写当时核实的余额。之后的收支照常计算，后续校准保持不变。</p>
      <BusinessRegistrationGroup>
        <Form.Item label="原校准余额"><MoneyText value={previous} /> 元</Form.Item>
        <Form.Item name="statement_balance" label="正确余额" rules={requiredMoneyRules("正确余额")}>
          <MoneyInput placeholder="填写校准时的实际余额" />
        </Form.Item>
        <Form.Item className={mobile ? undefined : "correction-change"} label="更正差额"><span aria-live="polite">{change === undefined ? "—" :
          change === "0.00" ? "余额相同，无需更正" : <><MoneyText value={change} tone={mobile ? "plain" : "auto"} strong={!mobile} /> 元</>}</span></Form.Item>
        <Form.Item name="reason" label="更正原因" rules={[{ required: true, whitespace: true, message: "请填写更正原因" }]}>
          <Input.TextArea placeholder="请说明原校准余额有误的原因" rows={2} maxLength={500} />
        </Form.Item>
      </BusinessRegistrationGroup>
    </BusinessRegistrationSection>
  </BusinessRegistrationModal>;
}
