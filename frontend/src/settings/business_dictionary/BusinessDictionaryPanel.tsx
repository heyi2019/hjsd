import { DetailLoading } from "@/shared/ui/PageLoading";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { focusFirstModalField } from "@/shared/ui/modals/focusFirstModalField";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { BookOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5BusinessDictionary } from "@h5/settings/business_dictionary/H5BusinessDictionary";
import { H5SettingsIcon } from "@h5/settings/shared/H5SettingsIcon";
import { Alert, Card, Input, Tabs, Typography } from "antd";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { api, normalizeError } from "../../shared/api/client";
import type { CacheAwareRequestConfig } from "../../shared/api/getCache";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useModalErrorScroll } from "../../shared/hooks/useModalErrorScroll";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { BUSINESS_DICTIONARY_ENTRIES } from "./businessDictionaryData";
import { PermissionButton } from "../../shared/ui";
import { BusinessDictionaryView } from "./BusinessDictionaryView";
import "./BusinessDictionaryPanel.css";

type DictionaryDocument = { overrides: Record<string, string>; revision: string };
const EDITOR_GROUPS = ["基础信息", "业务动作", "状态机", "返点规则", "分润规则", "取消模型", "入库规则"] as const;
function editorGroup(entry: (typeof BUSINESS_DICTIONARY_ENTRIES)[number]): typeof EDITOR_GROUPS[number] {
  const prefix = entry.label.split(" · ")[0];
  return EDITOR_GROUPS.find((group) => group === prefix) ?? "基础信息";
}
function effectiveText(entry: (typeof BUSINESS_DICTIONARY_ENTRIES)[number], overrides: Record<string, string>): string {
  return overrides[entry.id] ?? entry.defaultText;
}

export function BusinessDictionaryPanel({ active = true }: { active?: boolean } = {}) {
  const mobile = useH5Viewport();
  const [documentState, setDocumentState] = useState<DictionaryDocument | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadVersion, setLoadVersion] = useState(0);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [editorTab, setEditorTab] = useState<string>("基础信息");
  const write = useAsyncAction();
  const editorRef = useRef<HTMLDivElement>(null);
  const saveErrorRef = useModalErrorScroll(write.error);
  const session = useRequestSession(open);
  const [refreshing, setRefreshing] = useState(true);
  const overrides = documentState?.overrides ?? {};
  const currentText = useMemo(() => Object.fromEntries(BUSINESS_DICTIONARY_ENTRIES.map(entry =>
    [entry.id, effectiveText(entry, documentState?.overrides ?? {})])), [documentState]);
  const reading = useMemo(() => <BusinessDictionaryView text={currentText} />, [currentText]);

  useEffect(() => {
    if (!active) {
      setRefreshing(true);
      return;
    }
    let current = true;
    setLoadError(null);
    api.get<DictionaryDocument>("/business-dictionary", { refreshCache: true } as CacheAwareRequestConfig).then(({ data }) => {
      if (!current) return;
      if (typeof data?.revision !== "string") throw new Error("业务字典数据格式无效");
      setDocumentState(previous => previous?.revision === data.revision ? previous : data);
      setRefreshing(false);
    }).catch((error) => { if (current) setLoadError(normalizeError(error).message); });
    return () => { current = false; };
  }, [loadVersion, active]);

  const openEditor = (event: MouseEvent<HTMLElement>) => {
    if (!mobile) event.currentTarget.focus({ preventScroll: true });
    setDraft(currentText);
    setEditorTab("基础信息");
    write.clearError();
    setOpen(true);
  };

  const save = () => void write.run(async () => {
    if (!documentState) return;
    const token = session.current();
    const nextOverrides = { ...documentState.overrides };
    for (const entry of BUSINESS_DICTIONARY_ENTRIES) {
      const value = draft[entry.id] ?? entry.defaultText;
      if (!value.trim()) { setEditorTab(editorGroup(entry)); throw new Error(`${entry.label}不能为空，请填写内容后保存`); }
      if (value === entry.defaultText) delete nextOverrides[entry.id];
      else nextOverrides[entry.id] = value;
    }
    const { data } = await api.put<DictionaryDocument>("/business-dictionary", { overrides: nextOverrides, expected_revision: documentState.revision });
    if (!session.isCurrent(token)) return;
    setDocumentState(data);
    setOpen(false);
  });

  const edit = <PermissionButton permission="dictionary.update" disabled={!active || refreshing || !!loadError || !documentState} onClick={openEditor}
    icon={mobile ? <H5SettingsIcon name="pencil" /> : undefined}>编辑</PermissionButton>;
  const content = <>
    {loadError && <Alert type="error" showIcon message={`业务字典加载失败：${loadError}`} action={<LocalActionButton size="small" onRetry={() => setLoadVersion((value) => value + 1)}>重试</LocalActionButton>} />}
    {documentState && !loadError ? reading : !loadError ? <DetailLoading message="正在加载业务字典…" /> : null}
  </>;
  return (
    <>
      {mobile ? (
        <H5BusinessDictionary intro={documentState ? currentText.intro : undefined} custom={overrides.intro != null} edit={edit}>
          {content}
        </H5BusinessDictionary>
      ) : (
        <Card className="glass business-dictionary settings-record-card" title={<h2 className="ui-card-heading">业务分类口径</h2>} extra={edit}>
          {content}
        </Card>
      )}
      <FeatureModal presentation="editor" dirty={open && Object.keys(currentText).some(key => currentText[key] !== draft[key])} rootClassName="settings-compact-dialog" wrapClassName={mobile ? undefined : "settings-overlay dictionary-editor"} title={<OverlayTitle icon={<BookOutlined />}>编辑业务字典说明</OverlayTitle>} open={open} onCancel={() => { if (!write.pending) setOpen(false); }} onOk={save} okText="保存" cancelText="取消" confirmLoading={write.pending} width={mobile ? 720 : 900} destroyOnHidden
        afterOpenChange={visible => { if (visible && !mobile) focusFirstModalField(editorRef.current); }}>
        {write.error && <Alert ref={saveErrorRef} type="error" showIcon message={write.error.message} action={<LocalActionButton size="small" onRetry={() => { setOpen(false); setDocumentState(null); setLoadVersion((value) => value + 1); }}>放弃修改并重新加载</LocalActionButton>} />}
        <Typography.Paragraph type="secondary">修改说明文字，保存后所有用户可见。</Typography.Paragraph>
        <div ref={editorRef}><Tabs activeKey={editorTab} onChange={setEditorTab} items={EDITOR_GROUPS.map((group) => ({ key: group, label: group, children: <div className="business-dictionary__editor">{BUSINESS_DICTIONARY_ENTRIES.filter((entry) => editorGroup(entry) === group).map((entry) => <label key={entry.id} className="business-dictionary__editor-field"><span>{entry.label}</span><Input.TextArea value={draft[entry.id] ?? ""} onChange={(event) => setDraft((current) => ({ ...current, [entry.id]: event.target.value }))} disabled={write.pending} autoSize={{ minRows: 2, maxRows: 5 }} maxLength={2000} /></label>)}</div> }))} /></div>
      </FeatureModal>
    </>
  );
}
