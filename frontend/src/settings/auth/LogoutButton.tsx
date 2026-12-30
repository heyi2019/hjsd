import type { ReactNode } from "react";
import { ConfirmButton } from "../../shared/ui/ConfirmButton";
import { useLogoutToWorkbench } from "./useLogoutToWorkbench";

export function LogoutButton({ className, icon }: { className?: string; icon?: ReactNode }) {
  const logout = useLogoutToWorkbench();
  if (import.meta.env.MODE === "guest") return (
    <ConfirmButton className={className} icon={icon} type="text" title="退出体验"
      description="本次模拟操作将全部清除。" okText="退出" cancelText="取消" onConfirm={logout}>
      退出体验
    </ConfirmButton>
  );
  return (
    <ConfirmButton className={className} icon={icon} type="text" title="退出登录"
      description="退出后需要重新登录才能继续操作。" okText="退出" cancelText="取消" onConfirm={logout}>
      退出登录
    </ConfirmButton>
  );
}
