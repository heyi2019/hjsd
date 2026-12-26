import { VIDEO_HINTS, EVIDENCE_HINTS } from "@/shared/forms/evidence/accountEvidence";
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

export function EvidenceImagesField({ name, title, inlineProof = false, compactUpload, required = false, h5Submit, ocrAmountField }: {
  name: string; title: string; inlineProof?: boolean; compactUpload?: boolean; required?: boolean; h5Submit?: ReactNode; ocrAmountField?: string;
}) {
  const status = useRef("");
  const config = useFieldConfig();
  const proofCard = useContext(H5FormCardsContext);
  // 切换桌面和手机布局会卸载旧上传控件并取消读取，校验不能继续等待旧文件。
  useLayoutEffect(() => () => { status.current = ""; }, [proofCard]);
  if (proofCard && !required && !isFieldActive(config, name)) return null;
  const sectionHeading = proofCard && !inlineProof && !ocrAmountField;
  const hints = ocrAmountField && !compactUpload ? VIDEO_HINTS : EVIDENCE_HINTS;
  const field = (
    <CfgItem name={name} label={title}
      alwaysActive={required} alwaysRequired={required}
      className={compactUpload ? "account-secondary-images fund-proof-field account-evidence-field"
        : "account-secondary-images business-registration-section__field--full fund-proof-field"}
      rules={[
        { validator: async () => { if (status.current) throw new Error(status.current); } },
        ...(required ? [{ required: true, type: "array" as const, min: 1, message: `请上传${title}` }] : []),
      ]}>
      <EvidenceUpload sectionHeading={sectionHeading} namePrefix={fieldLabel(config, name, title)}
        maxCount={ocrAmountField ? undefined : 3} hints={hints}
        renderSuggestions={ocrAmountField ? (images, reading) =>
          <ProofAmountSuggestions reading={reading} images={images} amountField={ocrAmountField} /> : undefined}
        onReadStatus={(message) => { status.current = message; }} />
    </CfgItem>
  );
  return sectionHeading ? (
    <BusinessRegistrationSection className="h5-order-proof" title={fieldLabel(config, name, title)} h5Icon={<H5OrderProofIcon />} h5Submit={h5Submit}
      description={hints.join("，")}>
      {field}
    </BusinessRegistrationSection>
  ) : field;
}
