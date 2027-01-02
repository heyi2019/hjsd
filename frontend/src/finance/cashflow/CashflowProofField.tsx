import { useState } from "react";
import { attachmentsApi } from "@/shared/api/attachments.api";
import { evidenceAccept, readEvidence } from "@/shared/forms/evidence/accountEvidence";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { EvidenceAdd } from "@/shared/forms/evidence/EvidenceAdd";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { CashflowProof } from "../shared/ProofGallery";

export function CashflowProofField({ number }: { number: string }) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File>();
  const [revision, setRevision] = useState(0);
  const write = useAsyncAction();
  const session = useRequestSession(number);
  const save = () => write.run(async () => {
    if (!file) return;
    const token = session.current();
    const content = await readEvidence(file);
    if (!session.isCurrent(token)) return;
    await attachmentsApi.addPaymentProof(number, content);
    if (session.isCurrent(token)) {
      setRevision(value => value + 1);
      setOpen(false);
    }
  });
  return <>
    <span className="cashflow-proof-field"><button type="button" className="cashflow-proof-add" aria-label="添加图片" onClick={() => {
      setFile(undefined);
      write.clearError();
      setOpen(true);
    }}><EvidenceAdd /></button>
      <CashflowProof key={revision} number={number} order editable />
    </span>
    {open && <BusinessActionModal open size="compact" title="添加支付凭证" okText="保存凭证" cancelText="取消"
      onOk={save} confirmLoading={write.pending} okButtonProps={{ disabled: !file }}
      onCancel={() => { if (!write.isPending()) setOpen(false); }}>
      <input type="file" aria-label="选择支付凭证" accept={evidenceAccept} disabled={write.pending}
        onChange={event => setFile(event.target.files?.[0])} />
      <ErrorBanner error={write.error} />
    </BusinessActionModal>}
  </>;
}
