import { CloseOutlined, CloudUploadOutlined, EyeOutlined, InfoCircleOutlined, PlayCircleOutlined, PlusOutlined, QuestionCircleOutlined } from "@ant-design/icons";
import { ConfigProvider, Form, Image, Tooltip, Typography, Upload } from "antd";
import { ProofAmountSuggestions } from "./ProofAmountSuggestions";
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

const VIDEO_HINTS = ["支持 MP4、MOV、WebM", "单个视频不超过 14 MB"];
const EVIDENCE_HINTS = ["最多 3 个文件", ...VIDEO_HINTS];

/** 凭证上传：受控值即 data URL 数组，资金凭证允许连续追加，其他业务保留原数量限制。 */
function EvidenceUpload({ compactUpload, wideUpload, value, onChange, namePrefix, onReadStatus, id, ocrAmountField }: {
  compactUpload?: boolean;
  wideUpload?: boolean;
  id?: string;
  namePrefix: string;
  value?: string[];
  onChange?: (next: string[]) => void;
  onReadStatus: (message: string) => void;
  ocrAmountField?: string;
}) {
  const cards = useContext(H5FormCardsContext);
  const [preview, setPreview] = useState("");
  const [video, setVideo] = useState("");
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [readError, setReadError] = useState<{ message: string; retryable: boolean } | null>(null);
  const { componentDisabled } = ConfigProvider.useConfig();
  const purchase = Boolean(ocrAmountField && wideUpload && !cards);
  const wide = !ocrAmountField && wideUpload && !cards && !fileList.length;
  const beginRead = useFileReadSignal(null);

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
    const files = ocrAmountField ? next.fileList : next.fileList.slice(0, 3);
    setFileList(files);
    setReadError(null);
    const readingLabel = files.some(file => file.type?.startsWith("video/") || (file.url && isEvidenceVideo(file.url))) ? "凭证" : "图片";
    onReadStatus(files.length ? `${readingLabel}正在读取，请稍后提交` : "");
    const prepare = async () => {
      const ready: UploadFile[] = [];
      const urls: string[] = [];
      for (const file of files) {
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

    };
    void prepare().catch((error) => {
      if (signal.aborted) return;
      const message = error instanceof RangeError ? error.message
        : files.some(file => file.type?.startsWith("video/")) ? "视频读取失败，请移除或重新选择" : "图片读取失败，请移除或重新选择";
      onReadStatus(message);
      setReadError({ message, retryable: !(error instanceof RangeError) });
    });
  };
  const content = (
    <>
    {(ocrAmountField || compactUpload) && <div className="fund-proof-heading">
      <strong>{namePrefix}</strong>
      <Tooltip title={(compactUpload ? EVIDENCE_HINTS : VIDEO_HINTS).join("，")} trigger={["click", "hover", "focus"]}>
        <button type="button" aria-label="凭证上传说明">{purchase || compactUpload ? <QuestionCircleOutlined /> : <InfoCircleOutlined />}</button>
      </Tooltip>
    </div>}
    <Upload
      id={id}
      className={ocrAmountField || compactUpload ? "fund-proof-upload" : undefined}
      listType="picture-card"
      onPreview={cards ? (file) => { if (file.url) setPreview(file.url); } : undefined}
      showUploadList={cards ? {
        showPreviewIcon: file => Boolean(file.url),
        previewIcon: <EyeOutlined aria-label="放大查看凭证" />,
        removeIcon: <span aria-label="移除凭证">移除</span>,
      } : undefined}
      accept={evidenceAccept}
      multiple
      itemRender={(node, file, _, actions) => ocrAmountField || compactUpload ? (
        <div className="fund-proof-tile">
          <button type="button" className="fund-proof-preview" disabled={!file.url}
            onClick={() => file.url && (isEvidenceVideo(file.url) ? setVideo(file.url) : setPreview(file.url))}>
            {!file.url ? "读取中" : isEvidenceVideo(file.url) ? <><PlayCircleOutlined aria-hidden /> 播放视频</>
              : <img src={file.url} alt={"查看" + file.name} />}
            {purchase && file.url && !isEvidenceVideo(file.url) && <EyeOutlined className="purchase-preview-zoom" aria-hidden />}
          </button>
          <button type="button" className="fund-proof-remove" disabled={componentDisabled}
            aria-label={"移除" + file.name} onClick={actions.remove}><CloseOutlined /></button>
        </div>
      ) : file.url && isEvidenceVideo(file.url)
        ? <div><button type="button" onClick={() => setVideo(file.url!)}>播放视频</button>
            <button type="button" onClick={actions.remove}>移除视频</button></div> : node}
      maxCount={ocrAmountField ? undefined : 3}
      fileList={fileList}
      beforeUpload={(file) => {
        onReadStatus(file.type.startsWith("video/") ? "凭证正在读取，请稍后提交" : "图片正在读取，请稍后提交");
        return false;
      }}
      onChange={handleChange}
    >
      {ocrAmountField || (compactUpload && fileList.length < 3) ? <div className="fund-proof-add">{purchase || compactUpload ? <><CloudUploadOutlined />上传图片或视频</> : <><PlusOutlined />添加凭证</>}</div> : wide ? <div className="order-create-upload">
        <CloudUploadOutlined aria-hidden />
        <div><strong>上传图片或录屏</strong><div>{EVIDENCE_HINTS.join("，")}</div></div>
      </div> : fileList.length < 3 ? <div><span aria-hidden="true">＋</span>
        <div>图片或录屏</div></div> : null}
    </Upload>
    {ocrAmountField ?
      <ProofAmountSuggestions reading={fileList.some(file => !file.url)} images={value} amountField={ocrAmountField} /> : null}
    {!compactUpload && !ocrAmountField && !wide && (cards
      ? <span className="h5-evidence-hints">{EVIDENCE_HINTS.map(text => <span key={text}>{text}</span>)}</span>
      : <Typography.Text type="secondary">{EVIDENCE_HINTS.join("，")}</Typography.Text>)}
    {(cards || ocrAmountField || compactUpload) && preview && <span hidden><Image src={preview} alt="凭证图片"
      preview={{ visible: true, onVisibleChange: (visible) => { if (!visible) setPreview(""); } }} /></span>}
    {video && <AccountEvidenceVideo src={video} onClose={() => setVideo("")} />}
    {readError ? <div role="alert" className={cards ? "h5-evidence-error" : undefined}>
      <Typography.Text type="danger">{readError.message}</Typography.Text>
      {cards && readError.retryable && <button type="button" className="ui-data-retry" onClick={() => handleChange({ fileList })}>重试读取</button>}
    </div> : null}
    </>
  );
  return ocrAmountField || compactUpload ? <div className={purchase || compactUpload ? "fund-proof purchase-proof" : "fund-proof"}>{content}</div> : content;
}

/** 每行持有独立的上传状态；Form.List 的索引随行移动，不能与主付款共用字段。 */
export function ExpenseProofField({ index }: { index: number }) {
  const status = useRef("");
  const field = useFieldConfig().expense_proof_images;
  if (!field?.is_active || field.is_custom) return null;
  return <Form.Item name={[index, "proof_images"]} label={field.label}
    className="account-secondary-images fund-proof-field finance-expense-proof"
    rules={[
      { validator: async () => { if (status.current) throw new Error(status.current); } },
      ...(field.required ? [{ type: "array" as const, required: true, min: 1, message: "请上传" + field.label }] : []),
    ]}>
    <EvidenceUpload compactUpload namePrefix={field.label} onReadStatus={message => { status.current = message; }} />
  </Form.Item>;
}

export function EvidenceImagesField({ name, title, compactUpload, wideUpload, required = false, h5Submit, ocrAmountField }: {
  name: string; title: string; compactUpload?: boolean; wideUpload?: boolean; required?: boolean; h5Submit?: ReactNode; ocrAmountField?: string;
}) {
  const status = useRef("");
  const config = useFieldConfig();
  const proofCard = useContext(H5FormCardsContext);
  // 切换桌面和手机布局会卸载旧上传控件并取消读取，校验不能继续等待旧文件。
  useLayoutEffect(() => () => { status.current = ""; }, [proofCard]);
  if (proofCard && !required && !isFieldActive(config, name)) return null;
  // 业务凭证与资金凭证统一用紧凑标签样式（不带「选填」后缀、独立整行宽卡片）。
  const compactLabel = compactUpload || name === "business_proof_images" || name === "proof_images" || required;
  const field = (
    <CfgItem name={name} label={compactLabel ? title : title + "（选填）"}
      alwaysActive={required} alwaysRequired={required}
      className={compactUpload ? "account-secondary-images fund-proof-field account-evidence-field" : name === "proof_images"
        ? "account-secondary-images business-registration-section__field--full fund-proof-field"
        : compactLabel ? "account-secondary-images" : "account-secondary-images ui-wrap-form-labels"}
      rules={[
        { validator: async () => { if (status.current) throw new Error(status.current); } },
        ...(required ? [{ required: true, type: "array" as const, min: 1, message: `请上传${title}` }] : []),
      ]}>
      <EvidenceUpload compactUpload={compactUpload} wideUpload={wideUpload} namePrefix={fieldLabel(config, name, title)} ocrAmountField={ocrAmountField} onReadStatus={(message) => { status.current = message; }} />
    </CfgItem>
  );
  return proofCard && !ocrAmountField ? (
    <BusinessRegistrationSection className="h5-order-proof" title={fieldLabel(config, name, title)} h5Icon={<H5OrderProofIcon />} h5Submit={h5Submit}>
      {field}
    </BusinessRegistrationSection>
  ) : field;
}
