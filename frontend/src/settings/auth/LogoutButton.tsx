import { ConfirmButton } from "../../shared/ui";
import { useLogoutToWorkbench } from "./useLogoutToWorkbench";

export function LogoutButton({ className }: { className?: string }) {
  const logout = useLogoutToWorkbench();
  return (
    <ConfirmButton className={className} type="text" title="退出登录"
      description="退出后需要重新登录才能继续操作。" okText="退出" cancelText="取消" onConfirm={logout}>
      退出登录
    </ConfirmButton>
  );
}
