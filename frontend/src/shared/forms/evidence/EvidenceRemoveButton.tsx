import { CloseOutlined } from "@ant-design/icons";
import "./EvidenceRemoveButton.css";

export function EvidenceRemoveButton({ label, disabled, onClick }: {
  label: string; disabled?: boolean; onClick: () => void;
}) {
  return <button type="button" className="fund-proof-remove" aria-label={label} disabled={disabled} onClick={onClick}>
    <CloseOutlined />
  </button>;
}
