/** 只在焦点仍停在 rc-dialog 的起始占位元素时接管，避免打断已开始的输入。 */
export function focusFirstModalField(root: HTMLElement | null) {
  if (!root || root.closest(".ant-modal")?.firstElementChild !== document.activeElement) return;

  const fields = root.querySelectorAll<HTMLElement>("input, textarea, select, [contenteditable='true']");
  for (const field of fields) {
    if (field.tabIndex < 0 || field.matches(":disabled, input[type=hidden], input[type=button], input[type=submit]")) continue;
    if (field.closest("[hidden], [inert], [aria-hidden=true], [aria-disabled=true]")) continue;
    // Ant Select 的非搜索模式也通过只读 combobox 接收键盘操作。
    if (field.matches("[readonly]:not([role=combobox])")) continue;
    if (field.checkVisibility && !field.checkVisibility({ visibilityProperty: true })) continue;
    field.focus({ preventScroll: true });
    if (document.activeElement === field) {
      field.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      return;
    }
  }
}
