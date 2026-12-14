import {
  BUSINESS_REMINDER_CONFIG_CODE, buildBusinessReminderOptions, parseBusinessReminderConfig,
  type BusinessReminderConfig,
} from "./businessReminderConfig";

export function reminderBackup(config: BusinessReminderConfig) {
  return JSON.stringify({ code: BUSINESS_REMINDER_CONFIG_CODE, version: 1, options: buildBusinessReminderOptions({ ...config, profitStartDate: "" }) }, null, 2);
}

export function readReminderBackup(text: string) {
  const data = JSON.parse(text);
  if (data?.code !== BUSINESS_REMINDER_CONFIG_CODE || data.version !== 1 || !Array.isArray(data.options)) {
    throw new Error("请选择本系统导出的业务提醒配置文件");
  }
  const entries = new Map<string, string>();
  for (const item of data.options) {
    if (typeof item?.value !== "string" || typeof item.label !== "string" || entries.has(item.value)) {
      throw new Error("配置项格式错误或重复");
    }
    entries.set(item.value, item.label);
  }
  const config = parseBusinessReminderConfig(data.options);
  // 重新编码，拒绝解析器对缺失键、非法天数等使用的兼容默认值。
  const canonical = buildBusinessReminderOptions(config);
  if (canonical.length !== entries.size || canonical.some(row => entries.get(row.value) !== row.label)) {
    throw new Error("配置不完整、包含未知字段或数值超出范围");
  }
  if (config.profitStartDate) throw new Error("分润起算日期须在分润规则中单独维护");
  const amount = config.inventoryCostLimit;
  if (amount && (!/^[0-9]{1,16}(?:\.[0-9]{1,2})?$/.test(amount) || !/[1-9]/.test(amount))) throw new Error("库存金额上限无效");
  if (config.inboxTitle.length > 12 || config.auditTitle.length > 12 || config.inboxEmpty.length > 40
    || [config.inboxTitle, config.auditTitle, config.inboxEmpty].some(value => /\p{C}/u.test(value))) throw new Error("界面文案无效");
  return config;
}
