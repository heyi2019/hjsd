import { copyText } from "@/shared/lib/clipboard";
import { AiFeedback } from "@/shared/ui/ai_training/AiFeedback";
import { useState } from "react";
import { Alert, Input, Space } from "antd";
import { PermissionButton } from "@/shared/ui";
import { artworkWrite, type Detail } from "@/shared/api/artwork.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";

export function AccountDescription({ job, reload }: { job: Detail; reload: () => void }) {
  const [draft, setDraft] = useState<{ text: string; revision: number }>();
  const [savedDraft, setSavedDraft] = useState<{ text: string; revision: number }>();
  const [message, setMessage] = useState("");
  const action = useAsyncAction();
  const session = useRequestSession(job.id);
  const request = useIdempotencyDraft();
  const waiting = savedDraft && savedDraft.revision > job.revision;
  const saved = waiting ? savedDraft.text : job.result.description ?? "";
  const revision = waiting ? savedDraft.revision : job.revision;
  const text = draft?.text ?? saved;
  const stale = draft && draft.revision < job.revision && text.trim() !== saved;

  function submit(copy: boolean) {
    void action.run(async () => {
      const token = session.start();
      setMessage("");
      if (copy) {
        await copyText(text.trim()).catch(() => { throw new Error("无法自动复制，请选中描述手动复制"); });
        if (session.isCurrent(token)) setMessage("已复制");
        return;
      }
      await artworkWrite("works/" + job.id + "/description",
        { description: text.trim(), expected_revision: draft?.revision ?? revision }, request.get().key);
      if (!session.isCurrent(token)) return;
      request.reset();
      setSavedDraft({ text: text.trim(), revision: (draft?.revision ?? revision) + 1 });
      setDraft(undefined);
      setMessage("已保存");
      reload();
    });
  }

  return <section className="ui-stack">
    <strong>账号描述</strong>
    <small>请对照{job.inputs.length ? "截图" : "原文"}核实，按需补充售价和缺款信息。保存后有权限的员工可见。</small>
    {stale && <Alert type="warning" message="其他员工已更新描述。请先复制草稿，再载入最新内容。" description={saved} />}
    <Input.TextArea aria-label="账号描述" value={text} disabled={action.pending} maxLength={2000}
      autoSize={{ minRows: 4, maxRows: 12 }} onChange={e => {
        setDraft({ text: e.target.value, revision: stale ? draft.revision : revision });
        setMessage(""); request.reset(); action.clearError();
      }} />
    <Space wrap>
      <PermissionButton permission="artwork.use" type="primary" disabled={!text.trim()} loading={action.pending}
        onClick={() => submit(true)}>复制描述</PermissionButton>
      <PermissionButton permission="artwork.use" disabled={!text.trim() || text.trim() === saved || stale}
        loading={action.pending} onClick={() => submit(false)}>保存描述</PermissionButton>
      {draft && <PermissionButton permission="artwork.use" disabled={action.pending} onClick={() => {
        setDraft(undefined); setMessage(""); request.reset(); action.clearError();
      }}>{stale ? "载入最新内容" : "撤销编辑"}</PermissionButton>}
      <span role="status">{message}</span>
    </Space>
    {action.error && <Alert type="error" message={action.error.message} />}
    {saved && !stale && <AiFeedback key={job.id + ":" + revision} feature="description" gameId={job.game_id ?? undefined}
      input={job.result.extracted_text || job.instructions || "根据账号截图生成商品描述"} output={saved}
      correction={text.trim() !== saved ? text : undefined} />}
  </section>;
}
