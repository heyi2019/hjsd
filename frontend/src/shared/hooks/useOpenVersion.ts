import { useEffect, useState } from "react";

/** 给复用且关闭时保留内容的弹窗提供每次打开的独立标识。 */
export function useOpenVersion(open: boolean) {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (open) setVersion((current) => current + 1);
  }, [open]);
  return version;
}
