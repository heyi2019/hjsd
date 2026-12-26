import { EvidenceUpload } from "@/shared/forms/evidence/EvidenceUpload";
import { ProofAmountSuggestions } from "./ProofAmountSuggestions";
import { useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import "@h5/business/shared/H5OrderRegistration.css";
import { H5OrderProofIcon } from "@h5/business/shared/H5OrderIcons";
import { BusinessRegistrationSection, H5FormCardsContext } from "@/shared/ui/modals/BusinessRegistrationForm";
import { useFieldConfig } from "@/shared/forms/configurable-field/context";
import { fieldLabel, isFieldActive } from "@/shared/forms/configurable-field/rules";
import { CfgItem } from "@/shared/forms/configurable-field/items";
import "./EvidenceImagesField.css";

const VIDEO_HINTS = ["支持 MP4、MOV、WebM", "单个视频不超过 14 MB"];
const EVIDENCE_HINTS = ["最多 3 个文件", ...VIDEO_HINTS];

export function EvidenceImagesField({ name, title, tileUpload = false, compactUpload, wideUpload, uploadHelp, required = false, h5Submit, ocrAmountField }: {
  name: string; title: string; tileUpload?: boolean; compactUpload?: boolean; wideUpload?: boolean; uploadHelp?: boolean; required?: boolean; h5Submit?: ReactNode; ocrAmountField?: string;
}) {
  const status = useRef("");
  const config = useFieldConfig();
  const proofCard = useContext(H5FormCardsContext);
  // 切换桌面和手机布局会卸载旧上传控件并取消读取，校验不能继续等待旧文件。
  useLayoutEffect(() => () => { status.current = ""; }, [proofCard]);
  if (proofCard && !required && !isFieldActive(config, name)) return null;
  // 业务凭证与资金凭证统一用紧凑标签样式（不带「选填」后缀、独立整行宽卡片）。
  const showTiles = tileUpload || Boolean(ocrAmountField);
  const compactLabel = compactUpload || name === "business_proof_images" || name === "proof_images" || required;
  const field = (
    <CfgItem name={name} label={compactLabel ? title : title + "（选填）"}
      labelHelp={uploadHelp && !proofCard ? EVIDENCE_HINTS.join("，") : undefined}
      alwaysActive={required} alwaysRequired={required}
      className={compactUpload ? "account-secondary-images fund-proof-field account-evidence-field" : tileUpload || name === "proof_images"
        ? "account-secondary-images business-registration-section__field--full fund-proof-field"
        : compactLabel ? "account-secondary-images" : "account-secondary-images ui-wrap-form-labels"}
      rules={[
        { validator: async () => { if (status.current) throw new Error(status.current); } },
        ...(required ? [{ required: true, type: "array" as const, min: 1, message: `请上传${title}` }] : []),
      ]}>
      <EvidenceUpload compactUpload={compactUpload} wideUpload={wideUpload} uploadHelp={uploadHelp} namePrefix={fieldLabel(config, name, title)}
        showTiles={showTiles} maxCount={ocrAmountField ? undefined : 3}
        hints={ocrAmountField && !compactUpload ? VIDEO_HINTS : EVIDENCE_HINTS}
        renderSuggestions={ocrAmountField ? (images, reading) =>
          <ProofAmountSuggestions reading={reading} images={images} amountField={ocrAmountField} /> : undefined}
        onReadStatus={(message) => { status.current = message; }} />
    </CfgItem>
  );
  return proofCard && !showTiles ? (
    <BusinessRegistrationSection className="h5-order-proof" title={fieldLabel(config, name, title)} h5Icon={<H5OrderProofIcon />} h5Submit={h5Submit}
      description={uploadHelp ? EVIDENCE_HINTS.join("，") : undefined}>
      {field}
    </BusinessRegistrationSection>
  ) : field;
}
