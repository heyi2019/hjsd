import type { OptionItem } from "../api/types/common";

/** 与服务端当期配置写入规则保持一致。 */
export function parseBusinessPeriodOptions(options: OptionItem[] | null | undefined): number {
  if (!Array.isArray(options) || options.length !== 1 || options[0].value !== "start_day"
    || typeof options[0].label !== "string" || !options[0].label || /[^0-9]/.test(options[0].label)) {
    throw new Error("当期起始日配置无效");
  }
  const startDay = Number(options[0].label);
  if (!Number.isInteger(startDay) || startDay < 1 || startDay > 31) throw new Error("当期起始日配置无效");
  return startDay;
}
