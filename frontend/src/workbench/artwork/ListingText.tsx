import { HelpHint } from "@/shared/ui/HelpHint";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { FileTextOutlined } from "@ant-design/icons";
import { useState } from "react";
import { Alert, Checkbox, Input, Space } from "antd";
import { useNavigate } from "react-router-dom";
import { PermissionButton } from "@/shared/ui";
import { artworkWrite, type ListingDetails, type Runtime } from "@/shared/api/artwork.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";

const fields = [
  ["price", "售价（元）", 16], ["code", "编号", 40], ["server", "区服", 40],
  ["camp", "营地号", 20], ["closing", "结尾文案", 120],
] as const;

export function ListingText({ runtime, original = "", sourceId, initialDetails }: {
  runtime?: Runtime; original?: string; sourceId?: number; initialDetails?: ListingDetails;
}) {
  const mobile = useH5Viewport();
  const [text, setText] = useState(original);
  const [details, setDetails] = useState<ListingDetails>(initialDetails ?? {});
  const grouped = /【(?:稀有英雄|荣耀水晶|荣耀典藏|典藏|珍品无双|无双皮?|珍品传说|珍传|传说皮?|珍宝阁皮?)】/.test(text);
  const [ai, setAI] = useState(false);
  const action = useAsyncAction();
  const draft = useIdempotencyDraft();
  const session = useRequestSession(sourceId);
  const navigate = useNavigate();
  function change(value: string) {
    draft.reset();
    action.clearError();
    setText(value);
  }
  function read(file: File) {
    void action.run(async () => {
      const token = session.start();
      if (!/\.txt$/i.test(file.name) || file.size > 65536) throw new Error("请选择 64 KB 以内的 TXT 文件");
      const content = await file.text();
      if (!session.isCurrent(token)) return;
      if (!content.trim() || /[\u0000\uFFFD]/.test(content)) throw new Error("无法读取内容，请使用非空的 UTF-8 文本");
      change([text.trim(), content.trim()].filter(Boolean).join("\n"));
    });
  }
  const price = details.price?.trim() ?? "";
  const camp = details.camp?.trim() ?? "";
  const detailError = price && !/^[0-9]+(?:\.[0-9]{1,2})?$/.test(price)
    ? "售价请填写数字，最多保留两位小数"
    : camp && !/^[0-9]+$/.test(camp) ? "营地号只能填写数字" : "";
  function submit() {
    if (detailError) return;
    void action.run(async () => {
      const token = session.start();
      const id = await artworkWrite("descriptions/text", {
        text: text.trim(), use_model: ai && !grouped, source_id: sourceId, details: { ...details, ...(details.price != null && { price }), ...(details.camp != null && { camp }) },
      }, draft.get().key);
      if (session.isCurrent(token)) navigate("/workbench/artwork/describe/works/" + id);
    });
  }
  return <section className={mobile ? "ui-stack" : "ui-stack art-text-input"}>
    {!mobile && <div className="art-field-heading"><strong>账号原文</strong><span>{text.trim().length} / 2000 字</span></div>}
    <Input.TextArea aria-label="账号原文" placeholder="粘贴原文，例如：售价3688，苹果QQ 无双V10，满皮西施，瑶差无双"
      autoSize={{ minRows: mobile ? 4 : 7, maxRows: 14 }} disabled={action.pending} value={text} onChange={e => change(e.target.value)} />
    <Space wrap>
      <label className="art-picker ui-file-picker">{!mobile && <FileTextOutlined aria-hidden />}导入 TXT
        <input type="file" aria-label="导入 TXT" accept=".txt,text/plain" disabled={action.pending} onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) read(file);
        }} />
      </label>
      <small>{mobile && text.trim().length + " / 2000 字 · "}导入会追加到原文</small>
    </Space>
    {text.trim().length > 2000 && <Alert type="warning" message="请精简至 2000 字以内再生成" />}
    <H5Disclosure summary="补充售价、编号、区服、营地号和结尾（选填）">
      <div className="art-listing-fields">{fields.map(([key, label, length]) =>
        <label key={key}>{key === "camp" ? <HelpHint label={label} text={label}>填写的营地号会显示在描述中。</HelpHint> : label}
          <Input value={details[key] ?? ""} maxLength={length} disabled={action.pending}
            inputMode={key === "price" ? "decimal" : key === "camp" ? "numeric" : "text"}
            onChange={e => {
              draft.reset(); action.clearError();
              setDetails({ ...details, [key]: e.target.value });
            }} />
        </label>)}</div>
    </H5Disclosure>
    <small>原文和描述将与有权限的员工共享。请移除密码和联系方式。</small>
    {grouped ? <small>已识别分组清单，将按长版模板整理，不调用模型。</small> : <>
    <Checkbox checked={ai} disabled={action.pending || (!runtime?.mode && !ai)} onChange={e => {
      draft.reset(); action.clearError(); setAI(e.target.checked);
    }}>AI 辅助分类</Checkbox>
    <small>{ai ? "原文将发送至 " + (runtime?.provider ?? "未配置的模型服务") : "使用本地规则整理，不调用模型。"}</small>
    </>}
    {detailError && <Alert type="warning" message={detailError} />}
    {action.error && <Alert type="error" message={action.error.message} />}
    <PermissionButton permission="artwork.use" type="primary" loading={action.pending}
      disabled={Boolean(detailError) || !text.trim() || text.trim().length > 2000 || (ai && !grouped && !runtime?.mode)} onClick={submit}>
      {sourceId ? "生成新版本" : "文字转描述"}
    </PermissionButton>
  </section>;
}
