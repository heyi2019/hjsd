import type { ReactNode } from "react";
import { ConfirmButton } from "../../shared/ui";
import { useLogoutToWorkbench } from "./useLogoutToWorkbench";

export function LogoutButton({ className, icon }: { className?: string; icon?: ReactNode }) {
  const logout = useLogoutToWorkbench();
  return (
    <ConfirmButton className={className} icon={icon} type="text" title="退出登录"
      description="退出后需要重新登录才能继续操作。" okText="退出" cancelText="取消" onConfirm={logout}>
      退出登录
    </ConfirmButton>
  );
}
