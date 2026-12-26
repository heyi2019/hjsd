import { Form, Input } from "antd";
import { usersApi } from "@/shared/api/org.api";
import type { ManagedUser, Team } from "@/shared/api/types/org";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { BusinessRegistrationModal, BusinessRegistrationSection, ErrorBanner, Select } from "@/shared/ui";
import { appMessage } from "@/shared/ui/appFeedback";

interface Group {
  team_id: number | null;
  recipient_ids?: number[];
  active_order_count: number;
  revision: string;
}

export interface HandoverRequest {
  user: ManagedUser;
  groups: Group[];
}

export function handoverGroups(details?: Record<string, unknown>): Group[] | null {
  const groups = details?.handover_groups;
  if (!Array.isArray(groups) || !groups.length || !groups.every(group =>
    group && (group.team_id === null || Number.isInteger(group.team_id))
    && (group.recipient_ids === undefined || (Array.isArray(group.recipient_ids) && group.recipient_ids.every(Number.isInteger)))
    && typeof group.revision === "string" && group.revision.length > 0
    && Number.isInteger(group.active_order_count) && group.active_order_count > 0)) return null;
  return groups;
}

interface Props extends HandoverRequest {
  employees: ManagedUser[];
  teams: Map<number, Team>;
  mobile: boolean;
  close: () => void;
  reload: () => Promise<void>;
}

type Draft = { decisions: { recipient?: number; note?: string }[] };

export function UserHandoverModal({ user, groups, employees, teams, mobile, close, reload }: Props) {
  const [form] = Form.useForm<Draft>();
  const decisions = Form.useWatch("decisions", form) as Draft["decisions"] | undefined;
  const action = useAsyncAction();
  const session = useRequestSession(user.id);
  const save = (values: Draft) => action.run(async () => {
    const token = session.start();
    const handovers = groups.map(({ team_id, revision }, index) => {
      const { recipient, note } = values.decisions[index];
      const outcome = recipient ? { handover_user_id: recipient } : { handover_note: note?.trim() };
      return { team_id, expected_revision: revision, ...outcome };
    });
    await usersApi.update(user.id, { is_active: false, expected_revision: user.revision, handovers });
    if (!session.isCurrent(token)) return;
    appMessage.success("交接已登记，用户已停用");
    close();
    await reload();
  });
  return <BusinessRegistrationModal<Draft> h5Sheet="adaptive" open title={`停用用户：${user.display_name}`}
    wrapClassName={mobile ? undefined : "settings-overlay"} fieldCount={2}
    okText="确认停用" okButtonProps={{ danger: true, disabled: action.pending }}
    confirmLoading={action.pending} onOk={() => form.submit()}
    onCancel={() => { if (!action.isPending()) close(); }}
    afterOpenChange={visible => { if (visible && !mobile) form.focusField(["decisions", 0, "recipient"]); }}
    formProps={{ name: "userHandover", form, onFinish: save, disabled: action.pending }}
    renderContent={content => <>
      <ErrorBanner error={action.error?.details?.handover_groups
        ? { message: "在途订单范围已变化，请取消后重新办理停用。" } : action.error} />
      <p>请逐个工作室选择交接人。保留原负责人的订单需填写保留说明。</p>
      {content}
    </>}>
    {groups.map(({ team_id, active_order_count, recipient_ids }, index) => {
      const name = team_id === null ? "未分组" : teams.get(team_id)?.name ?? `工作室 ${team_id}`;
      const allowed = new Set(recipient_ids);
      const options = employees.filter(item => allowed.has(item.id) && item.id !== user.id && item.is_active
        && (team_id === null || item.team_ids?.includes(team_id)))
        .map(item => ({ value: item.id, label: `${item.display_name}（${item.username}）` }));
      const choice = decisions?.[index];
      const recipientField: ["decisions", number, "recipient"] = ["decisions", index, "recipient"];
      return <BusinessRegistrationSection key={team_id ?? "unassigned"} title={`${name} · ${active_order_count} 笔在途订单`}>
        <Form.Item name={recipientField} label="交接人">
          <Select aria-label="交接人" allowClear optionFilterProp="label" options={options}
            disabled={action.pending || !options.length || Boolean(choice?.note?.trim())}
            placeholder={options.length ? "选择在职成员" : "无可交接人员"} />
        </Form.Item>
        <Form.Item name={["decisions", index, "note"]} label="保留说明" dependencies={[recipientField]}
          rules={[{ validator: (_, note?: string) => form.getFieldValue(recipientField) || note?.trim()
            ? Promise.resolve() : Promise.reject(new Error("请选择交接人或填写保留说明")) }]}>
          <Input disabled={action.pending || Boolean(choice?.recipient)} placeholder="保留原负责人的原因" />
        </Form.Item>
      </BusinessRegistrationSection>;
    })}
  </BusinessRegistrationModal>;
}
