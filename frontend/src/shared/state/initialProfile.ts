import { loadTeamScope } from "../api/teamSelection";
import { ACCESS_TOKEN_KEY, captureApiSession, currentUser as currentUserApi } from "../api/client";

// 在 React 加载期间发起同一次身份读取，不缓存权限，也不跨账号复用。
export function prepareInitialProfile(onReady?: () => void) {
  if (!import.meta.env.DEV && !localStorage.getItem(ACCESS_TOKEN_KEY)) return;
  let current = captureApiSession();
  let ownerActive: (() => boolean) | undefined;
  let pending: ReturnType<typeof currentUserApi> | undefined = currentUserApi();
  // 组件挂载前请求就可能失败。错误仍交给下方的会话恢复流程。
  void pending.then(user => {
    // 请求被接手后仍可在身份返回时预读，无需再等待 React 提交。卸载或切换账号时失效。
    if ((!pending && !ownerActive?.()) || !onReady || !current() || !Array.isArray(user.permissions) || user.must_change_password) return;
    loadTeamScope(user);
    current = captureApiSession();
    onReady();
  }).catch(() => undefined);
  return (isCurrent?: () => boolean) => {
    if (!pending) return;
    ownerActive = isCurrent;
    const request = pending;
    pending = undefined;
    return current() ? request : undefined;
  };
}
