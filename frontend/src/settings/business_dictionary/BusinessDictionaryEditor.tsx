import { BookOutlined } from "@ant-design/icons";
import { Alert, Input, Space, Tabs } from "antd";
import { useRef, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useModalErrorScroll } from "@/shared/hooks/useModalErrorScroll";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { focusFirstModalField } from "@/shared/ui/modals/focusFirstModalField";
import { BUSINESS_DICTIONARY_ENTRIES as entries, type BusinessDictionaryEntry } from "./businessDictionaryData";
import { readDictionary, saveDictionary, validateDictionary, type DictionaryDocument } from "./businessDictionaryEntry";
import { effectiveTexts, groupOf, mergeDraft, overridesFor, sections } from "./businessDictionaryDraft";
import { BusinessDictionarySearch } from "./BusinessDictionarySearch";

export function BusinessDictionaryEditor({ initial, close, update }: {
  initial: DictionaryDocument; close: () => void; update: (doc: DictionaryDocument) => void;
}) {
  const mobile = useH5Viewport();
  const [base, setBase] = useState(initial);
  const [draft, setDraft] = useState(() => effectiveTexts(initial));
  const [tab, setTab] = useState("基础信息");
  const [compare, setCompare] = useState(false);
  const [conflicts, setConflicts] = useState<BusinessDictionaryEntry[]>([]);
  const [merged, setMerged] = useState(false);
  const editor = useRef<HTMLDivElement>(null);
  const write = useAsyncAction();
  const session = useRequestSession(initial);
  const errorRef = useModalErrorScroll(write.error);
  const original = effectiveTexts(base);
  const changes = entries.filter(({ id }) => draft[id] !== original[id]);
  const locate = (entry: BusinessDictionaryEntry) => {
    setCompare(false);
    setTab(groupOf(entry));
    requestAnimationFrame(() => {
      const field = editor.current?.querySelector<HTMLTextAreaElement>(`textarea[data-entry="${entry.id}"]`);
      field?.focus({ preventScroll: true });
      field?.scrollIntoView?.({ block: "center" });
    });
  };
  const reload = (keep: boolean) => void write.run(async () => {
    const token = session.start();
    const latest = validateDictionary(await readDictionary());
    if (!session.isCurrent(token)) return;
    update(latest);
    if (!keep) { close(); return; }
    const result = mergeDraft(original, draft, effectiveTexts(latest));
    setBase(latest);
    setDraft(result.merged);
    setConflicts(result.conflicts);
    setMerged(true);
    setCompare(true);
  });
  const save = () => void write.run(async () => {
    if (conflicts.length) return;
    const empty = entries.find(({ id }) => !draft[id].trim());
    if (empty) {
      locate(empty);
      throw new Error(empty.label + "不能为空，请填写内容后保存");
    }
    const token = session.start();
    const next = await saveDictionary(overridesFor(base, draft), base.revision);
    if (!session.isCurrent(token)) return;
    update(next);
    close();
  });
  const resolve = (id: string, mine: boolean) => {
    if (!mine) setDraft(previous => ({ ...previous, [id]: original[id] }));
    setConflicts(previous => previous.filter(entry => entry.id !== id));
  };
  return <FeatureModal presentation="editor" dirty={!!changes.length} open
    rootClassName="settings-compact-dialog" wrapClassName={mobile ? undefined : "settings-overlay dictionary-editor"}
    title={<OverlayTitle icon={<BookOutlined />}>编辑业务字典说明</OverlayTitle>}
    onCancel={() => { if (!write.isPending()) close(); }} onOk={save} okText="保存" cancelText="取消"
    confirmLoading={write.pending} okButtonProps={{ disabled: !!conflicts.length }} width={mobile ? 720 : 900}
    afterOpenChange={visible => { if (visible && !mobile) focusFirstModalField(editor.current); }}>
    <div className="dictionary-edit-body ui-stack">
      {write.error && <Alert ref={errorRef} type="error" showIcon message={write.error.message}
        description={<Space wrap>
          <LocalActionButton size="small" onRetry={() => reload(true)}>加载新版并保留草稿</LocalActionButton>
          <LocalActionButton size="small" onRetry={() => reload(false)}>放弃修改并重新加载</LocalActionButton>
        </Space>} />}
      {merged && <Alert type={conflicts.length ? "warning" : "info"} showIcon
        message={conflicts.length ? `有 ${conflicts.length} 条说明被同时修改，请逐条选择版本后保存。` : "已载入新版，请核对保留的修改后保存。"} />}
      <div className="dictionary-editor-tools">
        <small>保存后所有用户可见，仅修改说明文字。</small>
        <button type="button" disabled={!!conflicts.length || write.pending} onClick={() => setCompare(!compare)}>
          {compare ? "返回编辑" : "对比修改"}（{changes.length}）
        </button>
      </div>
      {compare ? <div className="dictionary-comparison">
        {!changes.length && <p>没有待保存的修改</p>}
        {changes.map(({ id, label }) => <section key={id}>
          <strong>{label}</strong>
          <div className="dictionary-versions">
            <div><small>{merged ? "最新版本" : "修改前"}</small><p>{original[id]}</p></div>
            <div><small>我的修改</small><p>{draft[id] || "（空白）"}</p></div>
          </div>
          {conflicts.some(entry => entry.id === id) && <Space wrap>
            <button type="button" onClick={() => resolve(id, false)}>采用新版</button>
            <button type="button" onClick={() => resolve(id, true)}>保留我的修改</button>
          </Space>}
        </section>)}
      </div> : <>
        <BusinessDictionarySearch editor text={draft} locate={locate} />
        <div ref={editor}><Tabs activeKey={tab} onChange={setTab} items={sections.map(({ group, entries: fields }) => ({
          key: group, label: group, children: group === tab && <div className="business-dictionary__editor">
            {fields.map(({ id, label, defaultText }) => <div key={id} className="business-dictionary__editor-field">
              <span>{label}</span>
              <div>
                <Input.TextArea aria-label={label} data-entry={id} value={draft[id]}
                  onChange={event => { const value = event.target.value; setDraft(previous => ({ ...previous, [id]: value })); }}
                  disabled={write.pending} autoSize={{ minRows: 2, maxRows: 5 }} maxLength={2000} />
                <div className="dictionary-field-tools">
                  <small>{draft[id] !== original[id] && "已修改 · "}{draft[id].length}/2000</small>
                  <button type="button" aria-label={label + "恢复默认"} disabled={write.pending || draft[id] === defaultText}
                    onClick={() => setDraft(previous => ({ ...previous, [id]: defaultText }))}>恢复默认</button>
                </div>
              </div>
            </div>)}
          </div>,
        }))} /></div>
      </>}
    </div>
  </FeatureModal>;
}
