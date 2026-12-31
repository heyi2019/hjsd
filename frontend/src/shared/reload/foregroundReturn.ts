/** 首次聚焦由挂载读取覆盖。一次离开后的可见、聚焦事件只触发一次刷新。 */
export function onForegroundReturn(refresh: () => void) {
  let away = document.visibilityState === "hidden";
  const leave = () => { away = true; };
  const resume = () => {
    if (!away || document.visibilityState === "hidden") return;
    away = false;
    refresh();
  };
  const visibility = () => {
    if (document.visibilityState === "hidden") leave();
    else resume();
  };
  window.addEventListener("blur", leave);
  window.addEventListener("focus", resume);
  document.addEventListener("visibilitychange", visibility);
  return () => {
    window.removeEventListener("blur", leave);
    window.removeEventListener("focus", resume);
    document.removeEventListener("visibilitychange", visibility);
  };
}
