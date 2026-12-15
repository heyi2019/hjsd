function copyWithSelection(value: string): boolean {
  if (typeof document.execCommand !== "function") return false;
  const active = document.activeElement;
  const input = document.createElement("textarea");
  input.value = value;
  input.readOnly = true;
  input.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  document.body.appendChild(input);
  try {
    input.focus({ preventScroll: true });
    input.select();
    input.setSelectionRange(0, input.value.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    input.remove();
    if (active instanceof HTMLElement && active.isConnected) active.focus({ preventScroll: true });
  }
}

/** 写入调用方提供的原文。浏览器拒绝 Clipboard API 时尝试选区复制。 */
export async function copyText(value: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return;
    }
  } catch {
    // 某些浏览器或上下文拒绝 Clipboard API，但允许用户触发的选区复制。
  }
  if (!copyWithSelection(value)) throw new Error("无法访问剪贴板");
}
