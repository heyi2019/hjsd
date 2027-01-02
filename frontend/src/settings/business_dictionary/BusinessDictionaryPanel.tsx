import { Alert, Card } from "antd";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5BusinessDictionary } from "@h5/settings/business_dictionary/H5BusinessDictionary";
import { H5SettingsIcon } from "@h5/settings/shared/H5SettingsIcon";
import { normalizeError } from "@/shared/api/client";
import { useSession } from "@/shared/state/session";
import { PermissionButton } from "@/shared/ui";
import { DetailLoading } from "@/shared/ui/PageLoading";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { readDictionary, validateDictionary, type DictionaryDocument } from "./businessDictionaryEntry";
import { effectiveTexts } from "./businessDictionaryDraft";
import { BusinessDictionaryEditor } from "./BusinessDictionaryEditor";
import { BusinessDictionaryView } from "./BusinessDictionaryView";
import "./BusinessDictionaryPanel.css";

export function BusinessDictionaryPanel({ active = true }: { active?: boolean } = {}) {
  const { dataOwnerKey } = useSession();
  return <DictionaryPanel key={dataOwnerKey} active={active} />;
}

function DictionaryPanel({ active }: { active: boolean }) {
  const mobile = useH5Viewport();
  const { can } = useSession();
  const [documentState, setDocumentState] = useState<DictionaryDocument>();
  const [loadError, setLoadError] = useState<string>();
  const [loadVersion, setLoadVersion] = useState(0);
  const [editing, setEditing] = useState<DictionaryDocument>();
  const [refreshing, setRefreshing] = useState(true);
  const pending = useRef<Promise<DictionaryDocument>>();
  const text = useMemo(() => documentState && effectiveTexts(documentState), [documentState]);
  const reading = useMemo(() => text && <BusinessDictionaryView text={text} />, [text]);

  useEffect(() => {
    if (!active) {
      pending.current = undefined;
      setRefreshing(true);
      return;
    }
    let current = true;
    setRefreshing(true);
    setLoadError(undefined);
    const request = pending.current ??= readDictionary().then(validateDictionary);
    request.then(data => {
      if (!current || pending.current !== request) return;
      setDocumentState(previous => previous?.revision === data.revision ? previous : data);
    }).catch(error => {
      if (current && pending.current === request) setLoadError(normalizeError(error).message);
    }).finally(() => {
      if (current && pending.current === request) {
        pending.current = undefined;
        setRefreshing(false);
      }
    });
    return () => { current = false; };
  }, [loadVersion, active]);

  const openEditor = (event: MouseEvent<HTMLElement>) => {
    if (!mobile) event.currentTarget.focus({ preventScroll: true });
    setEditing(documentState);
  };
  const edit = <PermissionButton permission="dictionary.update" disabled={!active || refreshing || !!loadError || !documentState} onClick={openEditor}
    icon={mobile ? <H5SettingsIcon name="pencil" /> : undefined}>编辑</PermissionButton>;
  const content = loadError ? <Alert type="error" showIcon message={`业务字典加载失败：${loadError}`}
    action={<LocalActionButton size="small" onRetry={() => setLoadVersion(value => value + 1)}>重试</LocalActionButton>} />
    : reading ?? <DetailLoading message="正在加载业务字典…" />;
  return <>
    {mobile ? <H5BusinessDictionary intro={loadError ? undefined : text?.intro} custom={documentState?.overrides.intro != null} edit={edit}>
      {content}
    </H5BusinessDictionary> : <Card className="glass business-dictionary settings-record-card ui-list-card--summary"
      title={<h2 className="ui-card-heading">业务分类口径</h2>} extra={edit}>{content}</Card>}
    {editing && can("dictionary.update") && <BusinessDictionaryEditor initial={editing} close={() => setEditing(undefined)}
      update={next => {
        pending.current = undefined;
        setRefreshing(false);
        setLoadError(undefined);
        setDocumentState(next);
      }} />}
  </>;
}
