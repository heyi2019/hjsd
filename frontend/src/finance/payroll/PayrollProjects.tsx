import { Space, Typography } from "antd";
import { H5Actions } from "@h5/shared/ui/H5Actions";
import type { PayrollProject } from "@/shared/api/payroll.api";
import { PermissionButton } from "@/shared/ui";
import type { usePayrollActions } from "./usePayrollActions";

type Props = {
  projects: PayrollProject[];
  mobile: boolean;
  canManage: boolean;
  actionsBlocked: boolean;
  showEmpty: boolean;
  actions: Pick<ReturnType<typeof usePayrollActions>, "editProject" | "toggleProject">;
};

export function PayrollProjects({ projects, mobile, canManage, actionsBlocked, showEmpty, actions }: Props) {
  if (mobile && !projects.length) return null;
  const renderProject = (project: PayrollProject) => {
    const buttons = canManage && <>
      <PermissionButton permission="payroll.manage" size="small" disabled={actionsBlocked} onClick={() => actions.editProject(project)}>编辑</PermissionButton>
      <PermissionButton permission="payroll.manage" size="small" disabled={actionsBlocked} onClick={() => void actions.toggleProject(project)}>{project.active ? "停用" : "启用"}</PermissionButton>
    </>;
    return <span key={project.id} className="payroll-project">
      <span className={!mobile && !project.active ? "payroll-project-inactive" : undefined}>{project.name}{mobile
        ? `（${project.kind === "BONUS" ? "奖金" : "扣款"}${project.active ? "" : "，已停用"}）`
        : !project.active && "（已停用）"}</span>
      {mobile ? <H5Actions as="span">{buttons}</H5Actions> : buttons}
    </span>;
  };
  return <section className="payroll-projects">
    <Typography.Title level={3} className="ui-section-heading">工资项目</Typography.Title>
    {showEmpty && projects.length === 0 && <Typography.Text type="secondary">暂无工资项目</Typography.Text>}
    {mobile ? <Space wrap>{projects.map(renderProject)}</Space> : (["BONUS", "DEDUCTION"] as const).map(kind => {
      const group = projects.filter(project => project.kind === kind);
      return group.length > 0 && <div key={kind} className="payroll-project-group">
        <strong>{kind === "BONUS" ? "奖金项目" : "扣款项目"}</strong>
        <Space wrap>{group.map(renderProject)}</Space>
      </div>;
    })}
  </section>;
}
