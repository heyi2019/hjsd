import { reviewAccess } from "./reviewAccess";
import type { UserOptions } from "./useUserOptions";

export function UserAccessReview({ loaded }: { loaded: NonNullable<UserOptions["loaded"]> }) {
  const findings = loaded.rows.filter(user => user.is_active).flatMap(user => {
    const role = loaded.roleByCode.get(user.role);
    const warnings = role?.permissions
      ? reviewAccess(loaded, role, user.owner_scope, user.pool_ids ?? [], user.team_ids ?? [], true, false).warnings
      : ["角色资料缺失，无法核对权限。"];
    return warnings.length ? [{ user, warnings }] : [];
  });
  return <details className="user-access-preview" aria-label="账号权限体检">
    <summary>权限体检 · {findings.length} 个账号需核对</summary>
    <div>按当前列表中启用账号的角色授权核对。工作室功能限制仍然生效，以下提示不会改变授权。</div>
    {findings.map(({ user, warnings }) => <div key={user.id}>
      <strong>{user.display_name}（{user.username}）</strong>
      {warnings.map(message => <div key={message}>{message}</div>)}
    </div>)}
  </details>;
}
