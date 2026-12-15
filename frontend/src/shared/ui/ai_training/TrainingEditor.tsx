import { useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { TrainingField } from "./TrainingField";
import { Input, Space, Typography } from "antd";
import { aiTrainingApi, type TrainingDraft, type TrainingFeature, type TrainingFeedback, type TrainingSample } from "../../api/aiTraining.api";
import { useAsyncAction } from "../../hooks/useAsyncAction";
import { useGameReferences } from "../../hooks/useGameReferences";
import { useIdempotencyDraft } from "../../hooks/useIdempotencyDraft";
import { useRequestSession } from "../../hooks/useLatestRequest";
import type { Permission } from "../../state/session";
import { ErrorBanner } from "../ErrorBanner";
import { PermissionButton } from "../PermissionButton";
import { Select } from "../Select";

export const featureNames = { finder: "找号", acquisition: "获客", artwork: "作图", description: "描述" };
export const feedbackNames = { adopt: "采纳", correct: "纠正", sample: "加入训练" };
const scenarios = {
  finder: ["客户找号原话", "游戏、区服、预算、必需及排除条件"],
  acquisition: ["概述客户原话或咨询情境，去掉身份信息", "客户意向、分类或跟进建议"],
  artwork: ["作图要求与可展示的素材", "选图、布局和展示顺序，文字描述即可"],
  description: ["账号资料与文案要求", "商品标题、卖点和描述正文"],
};

export type FeedbackContext = {
  feature: TrainingFeature;
  input: string;
  output: string;
  correction?: string;
  gameId?: number | null;
  gameName?: string;
};

type Props = FeedbackContext & {
  editorRef?: React.Ref<HTMLElement>;
  permission: Permission;
  feedback: TrainingFeedback;
  sample?: TrainingSample;
  onSaved: () => void;
  onCancel: () => void;
};

/** 业务反馈内联展开，避免在找号和聊天弹窗内再次打开 Modal。 */
export function TrainingEditor(props: Props) {
  const mobile = useH5Viewport();
  const { feature, permission, sample } = props;
  const [feedback, setFeedback] = useState(props.feedback);
  const games = useGameReferences();
  const [selected, setSelected] = useState<number | undefined>(props.gameId === null ? 0 : props.gameId);
  const [input, setInput] = useState(props.input);
  const [output, setOutput] = useState(props.output);
  const [correction, setCorrection] = useState(feedback === "adopt" ? "" : props.correction ?? "");
  const draft = useIdempotencyDraft();
  const action = useAsyncAction();
  const session = useRequestSession(sample?.id ?? feature);
  const matches = games.data.filter(g => g.is_active && g.name === props.gameName);
  const game = selected ?? (matches.length === 1 ? matches[0].id : undefined);
  const validGame = game === 0 || games.data.some(g => g.id === game && g.is_active);
  const invalidCorrection = feedback === "correct" && (!correction.trim() || correction.trim() === output.trim());
  const invalid = !validGame || invalidCorrection || !input.trim() || !output.trim()
    || input.length > 2000 || output.length > 4000 || correction.length > 4000;
  const changed = () => { draft.reset(); action.clearError(); };
  function submit() {
    if (invalid) return;
    void action.run(async () => {
      const token = session.start();
      const data: TrainingDraft = {
        game_id: game || null, feedback, input: input.trim(), output: output.trim(), correction: correction.trim(),
      };
      if (sample) await aiTrainingApi.edit(feature, sample, data);
      else await aiTrainingApi.create(feature, data, draft.get().key);
      if (session.isCurrent(token)) props.onSaved();
    });
  }
  function field(label: string, value: string, change: (next: string) => void, placeholder: string, limit: number) {
    return <label>
      <Typography.Text strong>{label}</Typography.Text>
      <Input.TextArea aria-label={label} placeholder={placeholder} value={value} autoSize={{ minRows: 2, maxRows: 7 }}
        disabled={action.pending} maxLength={limit} onChange={e => { changed(); change(e.target.value); }} />
      {value.length > limit && <Typography.Text type="danger">请缩减至 {limit} 字以内</Typography.Text>}
    </label>;
  }
  return <section ref={props.editorRef} className={mobile ? "ui-stack" : "ui-stack training-desktop-editor"} aria-label="专项样本编辑">
    <Typography.Text strong>{featureNames[feature]} · {feedbackNames[feedback]}</Typography.Text>
    {sample && <TrainingField mobile={mobile} label="反馈类型"><Select aria-label="样本反馈类型" value={feedback} disabled={action.pending}
      onChange={(value: TrainingFeedback) => { changed(); setFeedback(value); if (value === "adopt") setCorrection(""); }}
      options={Object.entries(feedbackNames).map(([value, label]) => ({ value, label }))} /></TrainingField>}
    <Typography.Text type="secondary">保存后，训练输入、原始结果和纠正结果可用于同类任务，并可能发送给所选模型。请移除手机号、微信号、客户身份和密码。通用样本适用于所有游戏。</Typography.Text>
    {feature === "finder" && <Typography.Text type="secondary">请尽量写全游戏名。原话一致时，AI 可参考完整答案。同一游戏的相似话术只帮助理解说法，预算、平台和排除条件以本次要求为准。</Typography.Text>}
    <TrainingField mobile={mobile} label="适用游戏"><Select aria-label="样本适用游戏" placeholder="请选择适用游戏或通用" value={game}
      loading={games.loading} disabled={action.pending} onChange={(id: number) => { changed(); setSelected(id); }}
      options={[{ value: 0, label: "通用" }, ...games.data.filter(g => g.is_active || g.id === game)
        .map(g => ({ value: g.id, label: g.name + (g.is_active ? "" : "（停用）"), disabled: !g.is_active }))]} /></TrainingField>
    <ErrorBanner error={games.error} onRetry={games.reload} retrying={games.loading} />
    {!games.loading && !validGame && game !== undefined && <Typography.Text type="warning">原游戏已不可用，请重新选择。</Typography.Text>}
    {field("训练输入", input, setInput, scenarios[feature][0], 2000)}
    {field("原始结果", output, setOutput, scenarios[feature][1], 4000)}
    {feedback !== "adopt" && field("纠正结果", correction, setCorrection,
      feedback === "correct" ? "填写正确结果，需与原始结果不同" : "可选，留空则以原始结果作为参考", 4000)}
    {invalidCorrection && correction.trim() && <Typography.Text type="warning">纠正结果与原始结果相同</Typography.Text>}
    <ErrorBanner error={action.error} />
    <Space wrap>
      <PermissionButton permission={permission} type="primary" disabled={invalid} loading={action.pending} onClick={submit}>
        保存并生效
      </PermissionButton>
      <PermissionButton permission={permission} disabled={action.pending} onClick={props.onCancel}>取消</PermissionButton>
    </Space>
  </section>;
}
