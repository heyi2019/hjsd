// jsdom 每次 getComputedStyle 都会复制并解析整份声明。仅在当前同步读操作内
// 复用已连接元素的只读快照；DOM 写入后不能等观察器回调，须先取出待处理记录。
export function installStyleReads() {
  const read = window.getComputedStyle.bind(window);
  let snapshots: WeakMap<Element, CSSStyleDeclaration> | undefined;
  const invalidate = () => { snapshots = undefined; };
  const changes = new MutationObserver(invalidate);
  for (const event of ["focus", "blur", "input", "change"]) {
    document.addEventListener(event, invalidate, true);
  }
  let observing = false;
  window.getComputedStyle = (element, _pseudoElement) => {
    // 保持原有伪元素降级。独立文档、Shadow DOM 和游离节点不在观察范围内。
    if (element.getRootNode() !== document) return read(element);
    if (!observing) {
      changes.observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
      observing = true;
      void Promise.resolve().then(() => {
        changes.disconnect();
        observing = false;
        invalidate();
      });
    }
    if (changes.takeRecords().length) invalidate();
    snapshots ??= new WeakMap();
    let style = snapshots.get(element);
    if (!style) {
      style = read(element);
      snapshots.set(element, style);
    }
    return style;
  };
}
