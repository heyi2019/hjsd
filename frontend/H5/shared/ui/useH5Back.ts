import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";

// 手动返回和详情自动关闭共用同一规则，直达链接不能退到系统外。
export function useH5Back(parent: string) {
  const navigate = useNavigate();
  const fromParent = useLocation().state?.h5Parent === parent;
  return useCallback(() => {
    if (fromParent) navigate(-1);
    else navigate(parent, { replace: true });
  }, [fromParent, navigate, parent]);
}
