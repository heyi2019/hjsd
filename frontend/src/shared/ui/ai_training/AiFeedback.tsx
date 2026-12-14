import { Space, Typography } from "antd";
import { useRef, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useInlineEditorFocus } from "../../hooks/useInlineEditorFocus";
import type { TrainingFeedback } from "../../api/aiTraining.api";
import { useSession } from "../../state/session";
import { PermissionButton } from "../PermissionButton";
import { GameLearningForm } from "./GameLearningForm";
import { feedbackNames, featureNames, TrainingEditor, type FeedbackContext } from "./TrainingEditor";

const permissions = {
  artwork: "artwork.use", description: "artwork.use", finder: "order.create", acquisition: "wechat.manage",
} as const;

export function AiFeedback(props: FeedbackContext) {
  const { can, dataOwnerKey } = useSession();
  if (!can(permissions[props.feature]) || (props.feature === "acquisition" && !can("wechat.read"))) return null;
  return <FeedbackActions key={dataOwnerKey} {...props} />;
}

function FeedbackActions(props: FeedbackContext) {
  const [feedback, setFeedback] = useState<TrainingFeedback | "knowledge">();
  const [saved, setSaved] = useState(false);
  const [notice, setNotice] = useState("");
  const permission = permissions[props.feature];
  const editor = useRef<HTMLElement>(null);
  const { triggerId } = useInlineEditorFocus(useH5Viewport(), feedback ?? null, false, editor);
  const label = featureNames[props.feature] + "反馈";
  if (feedback === "knowledge") return <GameLearningForm editorRef={editor} feature={props.feature} permission={permission}
    gameId={props.gameId} gameName={props.gameName} onCancel={() => setFeedback(undefined)}
    onSaved={result => {
      setNotice(result.unchanged ? "知识库已包含这条资料。" : "公共知识已保存并生效。");
      setFeedback(undefined);
    }} />;
  if (feedback) return <TrainingEditor {...props} editorRef={editor} feedback={feedback} permission={permission}
    onCancel={() => setFeedback(undefined)} onSaved={() => { setFeedback(undefined); setSaved(true); }} />;
  return <Space wrap>
    {saved ? <Typography.Text role="status">{label}已保存并生效。</Typography.Text>
      : <Typography.Text type="secondary">{label}</Typography.Text>}
    {!saved && (["adopt", "correct", "sample"] as const).map(mode =>
      <PermissionButton key={mode} id={triggerId(mode)} permission={permission} size="small" aria-label={featureNames[props.feature] + feedbackNames[mode]}
        onClick={() => setFeedback(mode)}>{feedbackNames[mode]}</PermissionButton>)}
    <PermissionButton permission={permission} id={triggerId("knowledge")} size="small" aria-label={featureNames[props.feature] + "教给知识库"}
      onClick={() => { setNotice(""); setFeedback("knowledge"); }}>教给知识库</PermissionButton>
    {notice && <Typography.Text role="status">{notice}</Typography.Text>}
  </Space>;
}
