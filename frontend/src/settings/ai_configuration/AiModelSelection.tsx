import { useAiDraft } from "@/settings/ai_configuration/AiDraftGuard";
import { HelpHint } from "@/shared/ui/HelpHint";
import { useEffect, useMemo, useRef, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { isAxiosError } from "axios";
import { Alert, Card, Space } from "antd";
import { artworkSettings } from "@/shared/api/artwork.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useSettingsListPreview } from "@/settings/shared/useSettingsListPreview";
import { ErrorBanner, PermissionButton, Select } from "@/shared/ui";
import { appMessage } from "@/shared/ui/appFeedback";
import { DetailLoading } from "@/shared/ui/PageLoading";

const labels = { acquisition: "AI获客分析", artwork: "AI作图", description: "AI描述", finder: "AI找号" };
type Feature = keyof typeof labels;
type Values = Record<Feature, string>;
type State = {
  revision: string;
  default_model: string;
  choices: { label: string; value: string; features: Feature[] }[];
  values: Values;
};
const load = () => artworkSettings<State>("model-selection");

const features = Object.keys(labels) as Feature[];
type Draft = Partial<Record<Feature, { previous: string; value: string }>>;

export function AiModelSelection({ version }: { version: number }) {
  const { data, loading, reload, error } = useSettingsListPreview("models", load);
  const optionsByFeature = useMemo(() => new Map(features.map(feature => [
    feature, data?.choices.filter(item => item.features.includes(feature)) ?? [],
  ])), [data?.choices]);
  const [draft, setDraft] = useState<Draft>();
  const lastVersion = useRef(version);
  useEffect(() => {
    if (lastVersion.current === version) return;
    lastVersion.current = version;
    void reload();
  }, [version, reload]);
  const values = { ...data?.values } as Values;
  let changed = false;
  const conflicts: Feature[] = [];
  for (const feature of features) {
    const edit = draft?.[feature];
    if (!data || !edit || edit.value === data.values[feature]) continue;
    values[feature] = edit.value;
    changed = true;
    const available = !edit.value || optionsByFeature.get(feature)?.some(item => item.value === edit.value);
    if (!available || edit.previous !== data.values[feature]) conflicts.push(feature);
  }
  useAiDraft("模型选择", changed);
  const canSave = changed && !loading && !error && !conflicts.length;
  const write = useAsyncAction();
  const session = useRequestSession("models");
  const editor = useRef<HTMLDivElement>(null);
  const mobile = useH5Viewport();
  const { triggerId } = useInlineEditorFocus(mobile, draft ? "features" : null, loading || write.pending, editor);
  function save() {
    if (!data || !draft || !canSave || write.isPending()) return;
    const token = session.start();
    void write.run(async () => {
      try {
        await artworkSettings("model-selection", { ...values, revision: data.revision }, "PUT");
      } catch (cause) {
        if (!session.isCurrent(token)) return;
        if (!isAxiosError(cause) || cause.response?.status !== 409) throw cause;
        appMessage.warning("配置已变化，正在刷新。请核对选择后再保存。");
        await reload();
        return;
      }
      if (!session.isCurrent(token)) return;
      appMessage.success("功能模型已保存");
      setDraft(undefined);
      await reload();
    });
  }
  if (loading && !data && !error) return <DetailLoading message="正在加载功能模型…" />;
  return <Card className="glass settings-record-card ui-list-card--summary" title="功能模型"
    extra={draft ? <Space>
      <PermissionButton permission="artwork.configure" disabled={write.pending}
        onClick={() => { setDraft(undefined); write.clearError(); }}>取消</PermissionButton>
      <PermissionButton permission="artwork.configure" type="primary" aria-label="保存功能模型"
        disabled={!canSave} loading={write.pending} onClick={save}>保存</PermissionButton>
    </Space> : <PermissionButton permission="artwork.configure" id={triggerId("features")} aria-label="编辑功能模型"
      disabled={!data || loading || !!error || write.pending} onClick={() => setDraft({})}>编辑</PermissionButton>}>
    <div className="ui-stack ai-feature-grid" data-editing={Boolean(draft)} ref={editor}>
      <ErrorBanner error={error} onRetry={() => void reload()} />
      <ErrorBanner error={write.error} />
      {data && features.map(feature => {
        const options = optionsByFeature.get(feature) ?? [];
        const fallback = feature === "acquisition" || feature === "finder"
          ? options.find(item => item.value.startsWith("deepseek:"))?.label ?? "DeepSeek 未配置"
          : data.default_model;
        const latest = data.values[feature];
        const model = latest ? options.find(item => item.value === latest)?.label ?? "原模型不可用" : fallback;
        const currentLabel = latest ? model : "跟随默认配置 · " + fallback;
        const available = !values[feature] || options.some(item => item.value === values[feature]);
        function choose(value: string) {
          setDraft(current => current && { ...current, [feature]: value === latest ? undefined : { previous: latest, value } });
        }
        return <div key={feature} className="ui-stack ai-feature">
          <strong>{feature === "finder" ? <HelpHint label="AI 找号模型" text={labels[feature]}>找号话术识别与评测使用 AI 找号模型。</HelpHint> : labels[feature]}</strong>
          {mobile && !draft ? <>
            {!latest && <span className="ai-feature__default">跟随默认</span>}
            <span className="ai-feature__model">{model}</span>
          </> : <Select id={"ai-model-" + feature} aria-label={labels[feature]} disabled={!draft || loading || write.pending}
            value={values[feature]}
            options={[{ value: "", label: "跟随默认配置 · " + fallback },
              ...options, ...(available
                ? [] : [{ value: values[feature], label: "原模型不可用，请重新选择", disabled: true }])]}
            onChange={choose} />}
          {conflicts.includes(feature) && <Alert type="warning" showIcon
            message={available ? "这项配置已被修改，当前使用 " + currentLabel : "所选模型已不可用，请重新选择。"}
            description={<Space wrap>
              <PermissionButton permission="artwork.configure" disabled={loading || write.pending}
                onClick={() => choose(latest)}>采用最新配置</PermissionButton>
              {available && <PermissionButton permission="artwork.configure" disabled={loading || write.pending}
                onClick={() => choose(values[feature])}>保留我的选择</PermissionButton>}
            </Space>} />}
        </div>;
      })}
      <small>新任务会将会话、图片或找号要求发送给对应服务商。作图和描述需要支持图片输入。 <HelpHint label="微信语音和图片识别" text="微信语音和图片识别">微信语音转写与图片识别仍使用 DeepSeek。</HelpHint></small>
    </div>
  </Card>;
}
