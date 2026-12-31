import type { ProofCheck } from "../api/proofChecks.api";
import { money } from "./format";

export function proofSummary(row: ProofCheck) {
  return row.proof_files.map((file, index) => {
    const values = file.amounts.map(value => money(value)).join(" / ");
    const label = file.auxiliary ? "辅助图，未计入" : file.amounts.length > 1 ? "候选 " + values : values || "未识别";
    return "图" + (index + 1) + " " + label;
  });
}
