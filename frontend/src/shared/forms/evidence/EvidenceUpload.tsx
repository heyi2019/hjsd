import { EvidenceAdd } from "./EvidenceAdd";
import { EvidenceRemoveButton } from "./EvidenceRemoveButton";
import { EyeOutlined, PlayCircleOutlined } from "@ant-design/icons";
import { HelpHint } from "@/shared/ui/HelpHint";
import { ConfigProvider, Typography, Upload } from "antd";
import { useEvidenceFiles, type EvidenceFilesOptions } from "./useEvidenceFiles";
import { useState, type ReactNode } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { EvidencePreview } from "./EvidencePreview";
import { evidenceAccept, evidenceHint, isEvidenceVideo } from "./accountEvidence";

type EvidenceUploadProps = EvidenceFilesOptions & {
  sectionHeading: boolean;
  id?: string;
  renderSuggestions?: (images: string[] | undefined, reading: boolean) => ReactNode;
};

export function EvidenceUpload(props: EvidenceUploadProps) {
  const { sectionHeading, value, namePrefix, id, maxCount, renderSuggestions } = props;
  const mobile = useH5Viewport();
  const { componentDisabled } = ConfigProvider.useConfig();
  const { fileList, readError, handleChange, reading, canAdd, retry, beforeUpload } = useEvidenceFiles(props);
  const [preview, setPreview] = useState("");
  return (
    <div className={mobile ? "fund-proof" : "fund-proof purchase-proof"}>
      {!sectionHeading && <div className="fund-proof-heading">
        <HelpHint label="凭证上传" text={<strong>{namePrefix}</strong>}>
          {evidenceHint(maxCount)}
        </HelpHint>
      </div>}
      <Upload
        id={id}
        className="fund-proof-upload"
        listType="picture-card"
        accept={evidenceAccept}
        multiple
        itemRender={(_node, file, _, actions) => (
          <div className="fund-proof-tile">
            <button type="button" className="fund-proof-preview" disabled={!file.url}
              onClick={() => file.url && setPreview(file.url)}>
              {!file.url ? "读取中" : isEvidenceVideo(file.url) ? <><PlayCircleOutlined aria-hidden /> 播放视频</>
                : <img src={file.url} alt={"查看" + file.name} />}
              {!mobile && file.url && !isEvidenceVideo(file.url) && <EyeOutlined className="purchase-preview-zoom" aria-hidden />}
            </button>
            <EvidenceRemoveButton label={"移除" + file.name} disabled={componentDisabled} onClick={actions.remove} />
          </div>
        )}
        maxCount={maxCount}
        fileList={fileList}
        beforeUpload={beforeUpload}
        onChange={handleChange}
      >
        {canAdd && <EvidenceAdd />}
      </Upload>
      {renderSuggestions?.(value, reading)}
      <EvidencePreview source={preview} onClose={() => setPreview("")} />
      {readError ? <div role="alert" className={mobile ? "h5-evidence-error" : undefined}>
        <Typography.Text type="danger">{readError.message}</Typography.Text>
        {mobile && readError.retryable && <button type="button" className="ui-data-retry" onClick={retry}>重试读取</button>}
      </div> : null}
    </div>
  );
}
