import { FixedForm } from "@/shared/ui/FixedForm";
/** AI 搜问配置目录主面板；与 ai_configuration（通用模型设置）分工。 */
import { Alert, Card, Form, Input, Space } from "antd";
import { useCallback, useEffect, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { aiSearchConfigurationApi, type AiSearchConfiguration } from "../../shared/api/aiSearchConfiguration.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useSettingsResource } from "../../shared/state/useSettingsResource";
import { ErrorBanner, PermissionButton } from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";
import "./AiSearchConfigurationPanel.css";

export function AiSearchConfigurationPanel() {
  const [form] = Form.useForm<AiSearchConfiguration>();
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState<AiSearchConfiguration | null>(null);
  const load = useCallback(() => aiSearchConfigurationApi.get(), []);
  const { data, loading, error, reload } = useSettingsResource(load);
  const write = useAsyncAction();
  const session = useRequestSession("ai-search-configuration");
  const { firstField, triggerId } = useInlineEditorFocus(useH5Viewport(), editing ? "search" : null, loading || write.pending);
  useEffect(() => { if (data) { setSaved(data); form.setFieldsValue(data); } }, [data, form]);
  const save = async (values: AiSearchConfiguration) => {
    if (write.isPending()) return;
    const token = session.start();
    await write.run(async () => {
      const saved = await aiSearchConfigurationApi.save(values);
      if (!session.isCurrent(token)) return;
      setSaved(saved);
      setEditing(false);
      form.setFieldsValue(saved);
      appMessage.success("找号网址已保存");
    });
  };
  return <Card className="glass settings-record-card" title={<h3 className="ui-card-heading">AI 找号</h3>} loading={loading && !data} extra={!editing && <PermissionButton permission="option-set.ai" id={triggerId("search")} disabled={loading || !!error || !saved} onClick={() => setEditing(true)}>编辑</PermissionButton>}>
    <Space direction="vertical" size="middle" className="ai-search-configuration__content">
      <ErrorBanner error={error} onRetry={() => void reload()} retrying={loading} />
      <ErrorBanner error={write.error} />
      {data && <>
        <Alert type="info" showIcon message="配置选号网址" description="保存网址后，还需接入对应网站的数据，才能使用 AI 搜索账号。" />
        <FixedForm fixedPurpose="configuration" form={form} layout="vertical" onFinish={save} disabled={!editing || loading || !!error || write.pending}>
          <Form.Item label="选号网址" name="website_url" rules={[{ max: 2048, message: "网址不能超过 2048 字符" }, { type: "url", message: "请输入有效的网址" }]}>
            <Input ref={firstField} placeholder="https://example.com/" autoComplete="off" />
          </Form.Item>
          {editing && <Space><PermissionButton permission="option-set.ai" type="primary" htmlType="submit" loading={write.pending}>保存网址</PermissionButton><PermissionButton permission="option-set.ai" disabled={write.pending} onClick={() => { if (saved) form.setFieldsValue(saved); write.clearError(); setEditing(false); }}>取消</PermissionButton></Space>}
        </FixedForm>
      </>}
    </Space>
  </Card>;
}
