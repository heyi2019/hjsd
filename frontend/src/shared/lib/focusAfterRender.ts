/** 等返回的内容恢复可见后，将键盘焦点交还给下钻入口。 */
export function focusAfterRender(target: HTMLElement | null) {
  if (!target) return;
  const frame = requestAnimationFrame(() => {
    if (target.isConnected && target.getClientRects().length > 0 && !target.matches(":disabled")) {
      target.focus();
    }
  });
  return () => cancelAnimationFrame(frame);
}
