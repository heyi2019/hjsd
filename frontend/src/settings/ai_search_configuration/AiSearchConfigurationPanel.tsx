import { useAiConfigurationEditor } from "@/settings/ai_configuration/useAiConfigurationEditor";
import { FixedForm } from "@/shared/ui/FixedForm";
/** AI 搜问配置目录主面板；与 ai_configuration（通用模型设置）分工。 */
import { Alert, Card, Form, Input, Space } from "antd";
import { useEffect } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { aiSearchConfigurationApi, type AiSearchConfiguration } from "../../shared/api/aiSearchConfiguration.api";
import { ErrorBanner, PermissionButton } from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";
import "./AiSearchConfigurationPanel.css";

async function validateWebsite(_: unknown, raw: string) {
  const value = raw?.trim();
  if (!value) return;
  const message = "请输入有效的 HTTP 或 HTTPS 网址，且不能包含账号密码";
  if (!/^https?:\/\/[^/\s]/i.test(value) || /\s/.test(value) || value.includes("\\")) throw new Error(message);
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(message); }
  if (url.username || url.password) throw new Error(message);
}

export function AiSearchConfigurationPanel() {
  const [form] = Form.useForm<AiSearchConfiguration>();
  const { saved, loading, error, reload, write, editing, setEditing, changed, setChanged, close, commit } =
    useAiConfigurationEditor("选号网址", aiSearchConfigurationApi.get);
  const { firstField, triggerId } = useInlineEditorFocus(useH5Viewport(), editing ? "search" : null, loading || write.pending);
  useEffect(() => { if (saved) form.setFieldsValue(saved); }, [saved, form]);
  const save = (values: AiSearchConfiguration) => commit(
    () => aiSearchConfigurationApi.save({ website_url: values.website_url.trim() }),
    () => appMessage.success("找号网址已保存"),
  );
  return <Card className="glass settings-record-card ui-list-card--summary" title={<h3 className="ui-card-heading">AI 找号</h3>} loading={loading && !saved} extra={!editing && <PermissionButton permission="option-set.ai" id={triggerId("search")} disabled={loading || !!error || !saved} onClick={() => setEditing(true)}>编辑</PermissionButton>}>
    <Space direction="vertical" size="middle" className="ai-search-configuration__content">
      <ErrorBanner error={error} onRetry={() => void reload()} retrying={loading} />
      <ErrorBanner error={write.error} />
      {saved && <>
        <Alert type="info" showIcon message="配置选号网址" description="保存网址后，还需接入对应网站的数据，才能使用 AI 搜索账号。" />
        <FixedForm fixedPurpose="configuration" form={form} layout="vertical" onValuesChange={(_, values) => setChanged(values.website_url !== saved.website_url)} onFinish={save} disabled={!editing || loading || !!error || write.pending}>
          <Form.Item label="选号网址" name="website_url" rules={[{ max: 2048, message: "网址不能超过 2048 字符" }, { validator: validateWebsite }]}>
            <Input ref={firstField} placeholder="https://example.com/" autoComplete="off" />
          </Form.Item>
          {changed && <p role="status">{form.getFieldValue("website_url")?.trim() ? "网址已修改，尚未保存" : "保存后将清空选号网址"}</p>}
          {editing && <Space className="ai-save-actions" wrap><PermissionButton permission="option-set.ai" type="primary" htmlType="submit" loading={write.pending}>保存网址</PermissionButton><PermissionButton permission="option-set.ai" disabled={write.pending} onClick={() => { if (saved) form.setFieldsValue(saved); close(); }}>取消</PermissionButton></Space>}
        </FixedForm>
      </>}
    </Space>
  </Card>;
}
