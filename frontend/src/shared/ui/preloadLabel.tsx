/** 仅在用户指向可见页签时下载代码，不挂载组件或触发数据请求。 */
export function preloadLabel(label: string, preload?: () => void) {
  return preload ? <span onMouseEnter={preload} onPointerDown={preload}>{label}</span> : label;
}
