/** 资金录入表单的凭证字段：统一从表单值提取并作为 API 的 proof_images 透传。 */

/**
 * 从表单值中提取凭证图 data URL 数组。
 * 空数组或不传时返回空对象，避免给后端发送无意义的空数组。
 *
 * 各资金录入表单（收支、返点、押金、划转、对账、工作室）的凭证控件
 * 统一绑定到 proof_images 字段，本体存储在附件表，随流水/业务记录落库。
 */
export function proofImagesPayload(values: Record<string, unknown>): { proof_images?: string[] } {
  const images = values.proof_images;
  if (!Array.isArray(images) || images.length === 0) return {};
  return { proof_images: images.filter((item): item is string => typeof item === "string") };
}
