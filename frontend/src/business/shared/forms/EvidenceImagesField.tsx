import { CloudUploadOutlined, EyeOutlined } from "@ant-design/icons";
import { Form, Image, Typography, Upload } from "antd";
import { attachmentsApi } from "../../../shared/api/attachments.api";
import { appConfirm } from "../../../shared/ui/appFeedback";
import type { UploadFile } from "antd/es/upload/interface";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import "@h5/business/shared/H5OrderRegistration.css";
import { H5OrderProofIcon } from "@h5/business/shared/H5OrderIcons";
import { BusinessRegistrationSection, H5FormCardsContext } from "@/shared/ui/modals/BusinessRegistrationForm";
import { useFieldConfig } from "@/shared/forms/configurable-field/context";
import { fieldLabel, isFieldActive } from "@/shared/forms/configurable-field/rules";
import { CfgItem } from "@/shared/forms/configurable-field/items";
import { useFileReadSignal } from "@/shared/hooks/useFileReadSignal";
import { AccountEvidenceVideo } from "./AccountEvidenceVideo";
import { evidenceAccept, isEvidenceVideo, readEvidence } from "./accountEvidence";
import "./EvidenceImagesField.css";

const EVIDENCE_HINTS = ["最多 3 个文件", "支持 MP4、MOV、WebM", "单个视频不超过 14 MB"];

/** 凭证上传：受控值即 data URL 数组，最多 3 个文件。二次验证、钱包实名注销与业务凭证共用。 */
function EvidenceUpload({ wideUpload, value, onChange, namePrefix, onReadStatus, id, ocrAmountField }: {
  wideUpload?: boolean;
  id?: string;
  namePrefix: string;
  value?: string[];
  onChange?: (next: string[]) => void;
  onReadStatus: (message: string) => void;
  ocrAmountField?: string;
}) {
  const form = Form.useFormInstance();
  const cards = useContext(H5FormCardsContext);
  const [preview, setPreview] = useState("");
  const [video, setVideo] = useState("");
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [readError, setReadError] = useState<{ message: string; retryable: boolean } | null>(null);
  const wide = wideUpload && !cards && !fileList.length;
  const beginRead = useFileReadSignal(null);

  // 资金录入凭证：识别图中金额，空则回填、非空则校对；OCR 失败不阻断录入。
  const recognizeAmount = async (image: string) => {
    if (!ocrAmountField || !form) return;
    try {
      const { amounts } = await attachmentsApi.recognizeAmount(image);
      if (!amounts.length) return;
      const detected = amounts[0];
      const current = form.getFieldValue(ocrAmountField);
      const normalize = (v: unknown) => {
        const text = String(v ?? "").replace(/,/g, "").trim();
        const num = Number(text);
        return text && Number.isFinite(num) ? num.toFixed(2) : "";
      };
      const currentNorm = normalize(current);
      if (!currentNorm) {
        form.setFieldValue(ocrAmountField, detected);
        return;
      }
      if (currentNorm === normalize(detected)) return;
      const keepCurrent = await appConfirm({
        title: "凭证金额与填写金额不一致",
        content: `已填写 ¥${currentNorm}，凭证识别为 ¥${normalize(detected)}。是否仍按已填金额继续录入？`,
        okText: "按已填金额继续",
        cancelText: "改用识别金额",
      });
      if (!keepCurrent) form.setFieldValue(ocrAmountField, detected);
    } catch {
      // OCR 仅辅助，失败不影响凭证上传和表单提交。
    }
  };

  useEffect(() => {
    setFileList((current) => {
      const currentUrls = current.map((file) => file.url).filter((url): url is string => Boolean(url));
      const nextUrls = value ?? [];
      if (currentUrls.length === nextUrls.length && currentUrls.every((url, index) => url === nextUrls[index])) {
        return current;
      }
      return nextUrls.map((url, index) => ({ uid: `${namePrefix}-${index}`, name: `${namePrefix}${index + 1}`, status: "done" as const, url }));
    });
  }, [namePrefix, value]);
  const handleChange = (next: { fileList: UploadFile[] }) => {
    const signal = beginRead();
    const sliced = next.fileList.slice(0, 3);
    setFileList(sliced);
    setReadError(null);
    const readingLabel = sliced.some(file => file.type?.startsWith("video/") || (file.url && isEvidenceVideo(file.url))) ? "凭证" : "图片";
    onReadStatus(sliced.length ? `${readingLabel}正在读取，请稍后提交` : "");
    const prepare = async () => {
      const ready: UploadFile[] = [];
      const urls: string[] = [];
      for (const file of sliced) {
        if (signal.aborted) return;
        const url = file.url ?? (file.originFileObj ? await readEvidence(file.originFileObj, signal) : undefined);
        if (!url) continue;
        urls.push(url);
        // 编码完成后仅保留表单使用的数据，释放原始文件和旧预览引用。
        ready.push({ uid: file.uid, name: file.name, type: file.type, status: "done", url });
      }
      if (signal.aborted) return;
      onReadStatus("");
      setFileList(ready);
      onChange?.(urls);
      const first = urls[0];
      if (ocrAmountField && first && !isEvidenceVideo(first)) void recognizeAmount(first);
    };
    void prepare().catch((error) => {
      if (signal.aborted) return;
      const message = error instanceof RangeError ? error.message
        : sliced.some(file => file.type?.startsWith("video/")) ? "视频读取失败，请移除或重新选择" : "图片读取失败，请移除或重新选择";
      onReadStatus(message);
      setReadError({ message, retryable: !(error instanceof RangeError) });
    });
  };
  return (
    <>
    <Upload
      id={id}
      className={ocrAmountField ? "fund-proof-upload" : undefined}
      listType="picture-card"
      onPreview={cards ? (file) => { if (file.url) setPreview(file.url); } : undefined}
      showUploadList={cards ? {
        showPreviewIcon: file => Boolean(file.url),
        previewIcon: <EyeOutlined aria-label="放大查看凭证" />,
        removeIcon: <span aria-label="移除凭证">移除</span>,
      } : undefined}
      accept={evidenceAccept}
      multiple
      itemRender={(node, file, _, actions) => file.url && isEvidenceVideo(file.url)
        ? <div><button type="button" onClick={() => setVideo(file.url!)}>播放视频</button>
            <button type="button" onClick={actions.remove}>移除视频</button></div> : node}
      maxCount={3}
      fileList={fileList}
      beforeUpload={(file) => {
        onReadStatus(file.type.startsWith("video/") ? "凭证正在读取，请稍后提交" : "图片正在读取，请稍后提交");
        return false;
      }}
      onChange={handleChange}
    >
      {wide ? <div className="order-create-upload">
        <CloudUploadOutlined aria-hidden />
        <div><strong>上传图片或录屏</strong><div>{EVIDENCE_HINTS.join("，")}</div></div>
      </div> : fileList.length < 3 ? <div><span aria-hidden="true">＋</span>
        <div>图片或录屏</div></div> : null}
    </Upload>
    {!wide && (cards
      ? <span className="h5-evidence-hints">{EVIDENCE_HINTS.map(text => <span key={text}>{text}</span>)}</span>
      : <Typography.Text type="secondary">{EVIDENCE_HINTS.join("，")}</Typography.Text>)}
    {cards && preview && <span hidden><Image src={preview} alt="凭证图片"
      preview={{ visible: true, onVisibleChange: (visible) => { if (!visible) setPreview(""); } }} /></span>}
    {video && <AccountEvidenceVideo src={video} onClose={() => setVideo("")} />}
    {readError ? <div role="alert" className={cards ? "h5-evidence-error" : undefined}>
      <Typography.Text type="danger">{readError.message}</Typography.Text>
      {cards && readError.retryable && <button type="button" className="ui-data-retry" onClick={() => handleChange({ fileList })}>重试读取</button>}
    </div> : null}
    </>
  );
}

export function EvidenceImagesField({ name, title, wideUpload, required = false, h5Submit, ocrAmountField }: {
  name: string; title: string; wideUpload?: boolean; required?: boolean; h5Submit?: ReactNode; ocrAmountField?: string;
}) {
  const status = useRef("");
  const config = useFieldConfig();
  const proofCard = useContext(H5FormCardsContext);
  // 切换桌面和手机布局会卸载旧上传控件并取消读取，校验不能继续等待旧文件。
  useLayoutEffect(() => () => { status.current = ""; }, [proofCard]);
  if (proofCard && !required && !isFieldActive(config, name)) return null;
  // 业务凭证与资金凭证统一用紧凑标签样式（不带「选填」后缀、独立整行宽卡片）。
  const compactLabel = name === "business_proof_images" || name === "proof_images" || required;
  const field = (
    <CfgItem name={name} label={compactLabel ? title : title + "（选填）"}
      alwaysActive={required} alwaysRequired={required}
      className={name === "proof_images"
        ? "account-secondary-images business-registration-section__field--full fund-proof-field"
        : compactLabel ? "account-secondary-images" : "account-secondary-images ui-wrap-form-labels"}
      rules={[
        { validator: async () => { if (status.current) throw new Error(status.current); } },
        ...(required ? [{ required: true, type: "array" as const, min: 1, message: `请上传${title}` }] : []),
      ]}>
      <EvidenceUpload wideUpload={wideUpload} namePrefix={title} ocrAmountField={ocrAmountField} onReadStatus={(message) => { status.current = message; }} />
    </CfgItem>
  );
  return proofCard ? (
    <BusinessRegistrationSection className="h5-order-proof" title={fieldLabel(config, name, title)} h5Icon={<H5OrderProofIcon />} h5Submit={h5Submit}>
      {field}
    </BusinessRegistrationSection>
  ) : field;
}
