/** 仅限制后台预加载，用户主动打开页面仍正常请求。 */
export function canWarmModules(allow3g = true) {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  const type = connection?.effectiveType;
  return !connection?.saveData && type !== "slow-2g" && type !== "2g" && (allow3g || type !== "3g");
}
