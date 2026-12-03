import { useNavigate } from "react-router-dom";
import { useSession } from "../../shared/state/session";

export function useLogoutToWorkbench() {
  const { logout } = useSession();
  const navigate = useNavigate();
  return () => {
    const request = logout();
    navigate("/workbench", { replace: true });
    return request;
  };
}
