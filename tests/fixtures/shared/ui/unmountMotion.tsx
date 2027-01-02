import React from "react";
import { vi } from "vitest";

// 这些交互测试观察关闭后的 DOM 卸载。保留通用桩的列表与上下文逻辑。
export const { CSSMotionList, Provider } = await vi.importActual<typeof import("./motion-stub")>("rc-motion");
export const CSSMotion = React.forwardRef<unknown, any>(function CSSMotion({ children, visible = true, ...rest }, ref) {
  if (!visible) return null;
  const content = typeof children === "function" ? children({ ...rest, visible: true }, ref) : children;
  if (React.isValidElement(content) && ref) {
    return React.cloneElement(content as React.ReactElement<{ ref?: React.Ref<unknown> }>, { ref });
  }
  return (content ?? null) as React.ReactNode;
});

export default CSSMotion;
