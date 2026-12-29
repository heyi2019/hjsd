import { FixedForm } from "@/shared/ui/FixedForm";
/** 通用 AI 模型与设置目录（含 artwork 子目录）的主配置面板；与 ai_acquisition（微信获客）、ai_search_configuration（AI 搜问）、ai_training（训练样本）分工。 */
import { AiModelRow } from "./AiModelRow";
import { Alert, Form, Input, Space } from "antd";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { aiConfigurationApi, type AiConfiguration } from "../../shared/api/aiConfiguration.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useSettingsResource } from "../../shared/state/useSettingsResource";
import { ErrorBanner, HelpHint, PermissionButton, Select } from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";
import "./AiConfigurationPanel.css";

type FormValues = { api_key: string; model: string };
const MODEL_OPTIONS = ["deepseek-flash", "deepseek-v4-pro"];

export function AiConfigurationPanel({ onSaved }: { onSaved?: (model: string) => void }) {
  const [form] = Form.useForm<FormValues>();
  const [saved, setSaved] = useState<AiConfiguration | null>(null);
  const [editing, setEditing] = useState(false);
  const load = useCallback(() => aiConfigurationApi.get(), []);
  const { data, loading, error, reload } = useSettingsResource(load);
  const write = useAsyncAction();
  const connection = useAsyncAction();
  const [connectionMessage, setConnectionMessage] = useState("");
  const [connectionHint, setConnectionHint] = useState("");
  const session = useRequestSession("ai-configuration");
  const editor = useRef<HTMLDivElement>(null);
  const mobile = useH5Viewport();
  const { triggerId } = useInlineEditorFocus(mobile, editing ? "deepseek" : null,
    loading || write.pending || connection.pending, editor);
  useLayoutEffect(() => {
    if (data) {
      setSaved(data);
      form.setFieldsValue({ model: data.model, api_key: "" });
    }
  }, [data, form]);

  const save = async (values: FormValues) => {
    if (write.isPending() || connection.isPending()) return;
    const token = session.start();
    await write.run(async () => {
      const result = await aiConfigurationApi.save({ model: values.model, ...(values.api_key ? { api_key: values.api_key } : {}) });
      if (!session.isCurrent(token)) return;
      setSaved(result);
      onSaved?.(result.model);
      setEditing(false);
      setConnectionMessage("");
      setConnectionHint("");
      connection.clearError();
      form.setFieldsValue({ api_key: "", model: result.model });
      appMessage.success("AI 接口配置已保存");
    });
  };

  const testConnection = async () => {
    if (write.isPending() || connection.isPending()) return;
    setConnectionMessage("");
    connection.clearError();
    if (!saved?.has_api_key) {
      setConnectionHint("请先保存 DeepSeek API Key");
      return;
    }
    setConnectionHint("");
    const token = session.start();
    await connection.run(async () => {
      const result = await aiConfigurationApi.test();
      if (session.isCurrent(token)) setConnectionMessage(result.message);
    });
  };

  const testButton = <PermissionButton permission="option-set.ai" htmlType="button" disabled={write.pending || loading || !!error}
    loading={connection.pending} onClick={() => void testConnection()}>测试连接</PermissionButton>;
  const testHelp = "测试使用已保存的密钥和模型，发送少量内容，可能产生少量费用。";
  return <div className="ui-stack" aria-busy={loading && !saved}>
      <ErrorBanner error={error} onRetry={() => void reload()} retrying={loading} />
      <ErrorBanner error={write.error} />
      <ErrorBanner error={connection.error} />
      {connectionHint && <Alert type="warning" showIcon message={connectionHint} />}
      {connectionMessage && <Alert type="success" showIcon message={connectionMessage} />}
      {saved && <>
        <AiModelRow mobile={mobile} provider="DeepSeek" model={saved.model}
          status={<HelpHint label="API Key" text={saved.has_api_key ? "已配置 API Key" : "未配置 API Key"}>密钥保存后不会显示；更换密钥时请重新输入。</HelpHint>}
          edit={<PermissionButton permission="option-set.ai" id={triggerId("deepseek")} disabled={editing || loading || !!error || connection.pending} onClick={() => setEditing(true)}>编辑</PermissionButton>}
          test={testButton} testPermission="option-set.ai" help={testHelp} />
        {!MODEL_OPTIONS.includes(saved.model) && <Alert type="warning" showIcon message={`已保存的旧模型：${saved.model}，请选择可用模型后保存。`} />}
        <div ref={editor} hidden={!editing}>
        <FixedForm fixedPurpose="configuration" className="ai-configuration-panel__form" form={form} layout="horizontal" onFinish={save} disabled={!editing || loading || !!error || write.pending || connection.pending}>
          <Form.Item className="ai-configuration-panel__model" label="模型" name="model" rules={[{ required: true, message: "请选择模型" }, { validator: (_, value) => MODEL_OPTIONS.includes(value) ? Promise.resolve() : Promise.reject(new Error("请选择可用模型")) }]}>
            <Select options={[...(!MODEL_OPTIONS.includes(saved.model) ? [{ value: saved.model, label: `${saved.model}（已保存的旧模型）`, disabled: true }] : []), ...MODEL_OPTIONS.map((model) => ({ value: model, label: model }))]} />
          </Form.Item>
          <Form.Item label="API Key" name="api_key" rules={[{ required: !saved.has_api_key, message: "请输入 API Key" }, { pattern: /^\S{1,512}$/, message: "API Key 不能包含空格" }]}>
            <Input.Password autoComplete="new-password" placeholder={saved.has_api_key ? "输入新密钥以更换" : "请输入 DeepSeek API Key"} />
          </Form.Item>
          {editing && <Space wrap>
            <PermissionButton permission="option-set.ai" type="primary" htmlType="submit" loading={write.pending}>保存配置</PermissionButton>
            <PermissionButton permission="option-set.ai" disabled={write.pending} onClick={() => { form.setFieldsValue({ model: saved.model, api_key: "" }); write.clearError(); setEditing(false); }}>取消</PermissionButton>
          </Space>}
        </FixedForm>
        </div>
      </>}
  </div>;
}
