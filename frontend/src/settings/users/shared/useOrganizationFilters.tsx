import { Input } from "antd";
import { useState } from "react";
import { Select } from "@/shared/ui";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import type { ManagedUser, Team } from "@/shared/api/types/org";
import { USER_ROLE_LABEL } from "@/shared/lib/labels";
import "./OrganizationFilters.css";

type Sources = { roles: Map<string, { name: string }>; teams: Map<number, Team> };

export function useOrganizationFilters<T extends ManagedUser | Team>(rows: T[], people: boolean, sources?: Sources) {
  const [query, setQuery] = useState("");
  const [state, setState] = useState<string>();
  const [role, setRole] = useState<string>();
  const [team, setTeam] = useState<number>();
  const keyword = query.trim().toLowerCase();
  const roles = new Set<string>();
  const activeCount = rows.filter(row => row.is_active).length;
  const visible = rows.filter(row => {
    if ("username" in row) roles.add(row.role);
    if (state && row.is_active !== (state === "active")) return false;
    if ("username" in row) {
      if (role && role !== row.role) return false;
      if (sources && team != null && !row.team_ids?.includes(team)) return false;
      return [row.display_name, row.username].some(value => value?.toLowerCase().includes(keyword));
    }
    return !keyword || row.name?.toLowerCase().includes(keyword);
  });
  const label = people ? "搜索姓名或账号" : "搜索团队名称";
  const filtered = Boolean(query || state || role || team != null);
  const controls = <div className="organization-filters">
    <Input aria-label={label} placeholder={label} allowClear value={query} onChange={event => setQuery(event.target.value)} />
    {people && <Select aria-label="角色筛选" placeholder="全部角色" allowClear value={role} onChange={setRole}
      options={[...roles].map(value => {
        const name = sources?.roles.get(value)?.name;
        return { value, label: name && name !== value ? name : USER_ROLE_LABEL[value] ?? value };
      })} />}
    {sources && <Select aria-label="团队筛选" placeholder="全部团队" allowClear value={team} onChange={setTeam}
      options={[...sources.teams.values()].map(item => ({ value: item.id, label: item.name + (item.is_active ? "" : "（已停用）") }))} />}
    <Select aria-label="状态筛选" placeholder="全部状态" allowClear value={state} onChange={setState}
      options={[{ value: "active", label: "已启用" }, { value: "inactive", label: "已停用" }]} />
    {filtered && <LocalActionButton type="link" onResetFilter={() => {
      setQuery(""); setState(undefined); setRole(undefined); setTeam(undefined);
    }}>清空筛选</LocalActionButton>}
    <span className="organization-count">{filtered ? `匹配 ${visible.length} / ${rows.length}` : `共 ${rows.length}`} {people ? "人" : "个团队"}</span>
  </div>;
  return { controls, visible, filtered, activeCount };
}
