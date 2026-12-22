/** 仅信任本次登录资料提供的工作室。切换时旧页面仍使用原请求范围，刷新后再启用新范围。 */
export type TeamChoice = { id: number; name: string };
const storageKey = "erp.activeTeam";
let multiple = false;
let activeId: number | undefined;

export function needsTeamHeader() {
  return multiple;
}

export function requestTeamId() {
  return activeId;
}

type TeamProfile = { id: number; team_ids?: number[]; team_choices?: TeamChoice[] };

export function resolveTeamScope(user: TeamProfile) {
  const teams = user.team_choices ?? [];
  const saved = sessionStorage.getItem(storageKey);
  const assigned = teams.find(team => user.team_ids?.includes(team.id));
  const selected = teams.find(team => saved === user.id + "/" + team.id) ?? assigned ?? teams[0];
  return { userId: user.id, teams, selected };
}

export function loadTeamScope(user: TeamProfile) {
  const scope = resolveTeamScope(user);
  multiple = scope.teams.length > 1 || (user.team_ids?.length ?? 0) > 1;
  activeId = scope.selected?.id;
  return scope;
}

export function resetTeamScope() {
  multiple = false;
  activeId = undefined;
  sessionStorage.removeItem(storageKey);
}

export function enterTeam(userId: number, team: TeamChoice) {
  sessionStorage.setItem(storageKey, userId + "/" + team.id);
  window.history.replaceState(null, "", "#/workbench");
  window.location.reload();
}
