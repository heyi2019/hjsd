const shanghaiTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric", month: "numeric", day: "numeric",
  hour: "numeric", minute: "numeric", second: "numeric",
});

export function formatWechatTime(date: Date): string {
  if (Number.isNaN(date.getTime())) return date.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });
  return shanghaiTime.format(date);
}
