import { CloseOutlined } from "@ant-design/icons";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { DetailLoading } from "@/shared/ui/PageLoading";
import { Radio, Space } from "antd";
import { useState } from "react";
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
  const openEditor = (action: "replace" | "delete") => {
    setEditable(undefined);
    setMode(action);
    setReplacement(undefined);
    write.clearError();
    setOpen(true);
    void load();
  };
  return <>
    {title === "支付凭证" ? <span className="proof-gallery__actions">
      <LocalActionButton type="link" size="small" aria-label="编辑支付凭证" onView={() => openEditor("replace")}>编辑</LocalActionButton>
      <span className="proof-gallery__remove"><LocalActionButton type="text" size="small" icon={<CloseOutlined />}
        aria-label="删除支付凭证" onView={() => openEditor("delete")} /></span>
    </span> : <LocalActionButton type="link" size="small" onView={() => openEditor("replace")}>编辑{title}</LocalActionButton>}
    {open && <BusinessActionModal open size="compact" title={title + "详情"} onCancel={close}
      confirmLoading={write.pending} cancelButtonProps={{ disabled: write.pending }} onOk={save}
      okText={mode === "delete" ? "确认删除凭证" : "保存替换"} cancelText="取消"
      okButtonProps={{ hidden: editable !== true, danger: mode === "delete", disabled: mode === "replace" && !replacement }}>
      <Space direction="vertical">
        <strong>{file.file_name}</strong>
        {read.pending && <DetailLoading compact message="正在加载凭证" />}
        <ErrorBanner error={read.error} onRetry={load} />
        {editable === false && <span>仅可查看该凭证</span>}
        {editable && <>
          <Radio.Group aria-label="编辑凭证" value={mode} disabled={write.pending}
            onChange={event => setMode(event.target.value)}>
            <Radio.Button value="replace">替换</Radio.Button><Radio.Button value="delete">删除</Radio.Button>
          </Radio.Group>
          {mode === "replace" ? <input type="file" aria-label="选择替换文件" accept={evidenceAccept}
            disabled={write.pending} onChange={event => setReplacement(event.target.files?.[0])} />
            : <span>确认后将从这条记录移除凭证，保留审计记录。</span>}
        </>}
        <ErrorBanner error={write.error} />
      </Space>
    </BusinessActionModal>}
  </>;
}
