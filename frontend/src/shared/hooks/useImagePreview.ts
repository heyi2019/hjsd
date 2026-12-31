import { cloneElement, type ImgHTMLAttributes, type ReactElement, useRef, useState } from "react";

/** 保留 Ant Design 原图节点上的缩放、移动及旋转处理。 */
export function useImageTapClose(close: () => void) {
  const tap = useRef<{ x: number; y: number } | null>(null);
  return (image: ReactElement) => cloneElement<ImgHTMLAttributes<HTMLImageElement>>(image, {
    // 拖动结束也可能产生 click，第二根手指落下时同样取消单击。
    onPointerDown: event => {
      tap.current = event.isPrimary && event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
    },
    onPointerMove: event => {
      const start = tap.current;
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) tap.current = null;
    },
    onPointerCancel: () => { tap.current = null; },
    onClick: event => {
      event.stopPropagation();
      if (tap.current || event.detail === 0) close();
      tap.current = null;
    },
  });
}

export function useImagePreview() {
  const [visible, setVisible] = useState(false);
  const imageRender = useImageTapClose(() => setVisible(false));
  return { visible, onVisibleChange: setVisible, imageRender };
}
