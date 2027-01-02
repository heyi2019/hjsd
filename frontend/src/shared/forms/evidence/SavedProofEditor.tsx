import { EvidenceRemoveButton } from "./EvidenceRemoveButton";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { DetailLoading } from "@/shared/ui/PageLoading";
import { Space } from "antd";
import { RetweetOutlined } from "@ant-design/icons";
import { useRef, useState } from "react";
import { attachmentsApi } from "@/shared/api/attachments.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { evidenceAccept, readEvidence } from "./accountEvidence";

type FileRef = { id: number; file_name: string };
export function SavedProofEditor({ file, onSaved }: { file: FileRef; onSaved: (replacement: FileRef | null) => void }) {
  const [open, setOpen] = useState(false);
  const [editable, setEditable] = useState<boolean>();
  const [mode, setMode] = useState<"replace" | "delete">("replace");
  const [replacement, setReplacement] = useState<File>();
  const picker = useRef<HTMLInputElement>(null);
  const read = useAsyncAction();
  const write = useAsyncAction();
  const session = useRequestSession(file.id);
  if (!/^(支付凭证|业务凭证)-[1-9]\d*\./.test(file.file_name)) return null;
  const title = file.file_name.split("-")[0];
  const load = () => read.run(async () => {
    const token = session.start();
    const result = await attachmentsApi.savedProof(file.id);
    if (session.isCurrent(token)) setEditable(result.can_edit);
  });
  const close = () => {
    if (write.isPending()) return;
    session.invalidate();
    setOpen(false);
  };
  const save = () => write.run(async () => {
    if (!editable) return;
    const token = session.current();
    let saved: FileRef | null = null;
    if (mode === "delete") await attachmentsApi.deleteProof(file.id);
    else {
      if (!replacement) return;
      const content = await readEvidence(replacement);
      if (!session.isCurrent(token)) return;
      saved = await attachmentsApi.replaceProof(file.id, content);
    }
    if (session.isCurrent(token)) { setOpen(false); onSaved(saved); }
  });
  const openEditor = (action: "replace" | "delete", selected?: File) => {
    setEditable(undefined);
    setMode(action);
    setReplacement(selected);
    write.clearError();
    setOpen(true);
    void load();
  };
  return <>
    <input hidden ref={picker} type="file" aria-label={"选择替换" + title} accept={evidenceAccept} onChange={event => {
      const selected = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (selected) openEditor("replace", selected);
    }} />
    <span className="proof-gallery__replace"><LocalActionButton type="text" size="small" icon={<RetweetOutlined />}
      aria-label={"替换" + title} onView={() => picker.current?.click()} /></span>
    <EvidenceRemoveButton label={"删除" + title} onClick={() => openEditor("delete")} />
    {open && <BusinessActionModal open size="compact" title={(mode === "delete" ? "删除" : "替换") + title} onCancel={close}
      confirmLoading={write.pending} cancelButtonProps={{ disabled: write.pending }} onOk={save}
      okText={mode === "delete" ? "确认删除凭证" : "保存替换"} cancelText="取消"
      okButtonProps={{ hidden: editable !== true, danger: mode === "delete", disabled: mode === "replace" && !replacement }}>
      <Space direction="vertical">
        <strong>{file.file_name}</strong>
        {read.pending && <DetailLoading compact message="正在加载凭证" />}
        <ErrorBanner error={read.error} onRetry={load} />
        {editable === false && <span>仅可查看该凭证</span>}
        {editable && <>
          {mode === "replace" ? <span>{replacement?.name}</span>
            : <span>确认后将从这条记录移除凭证，保留审计记录。</span>}
        </>}
        <ErrorBanner error={write.error} />
      </Space>
    </BusinessActionModal>}
  </>;
}
