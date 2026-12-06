import { useLayoutEffect, useRef } from "react";

/** 供异步回调判断组件是否仍在当前挂载周期。 */
export function useMountedRef() {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return mounted;
}
