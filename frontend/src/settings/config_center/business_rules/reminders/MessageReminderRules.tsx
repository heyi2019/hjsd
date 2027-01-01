import { Checkbox, Form, InputNumber, Switch } from "antd";
import { Fragment, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { useFieldConfig } from "@/shared/forms/configurable-field/context";
import { isFieldActive } from "@/shared/forms/configurable-field/rules";
import { profitReminderOptions, type BusinessReminderConfig, type ReminderGroup } from "./businessReminderConfig";
import { audienceModes, noticeGroups, notices, type NoticeKey, type NoticePolicy } from "./notificationPolicies";
import { NotificationRuleEditor } from "./NotificationRuleEditor";

const inherited: Partial<Record<NoticeKey, ReminderGroup>> = {
  followup: "due", missed: "overdue", profit_removed: "profit_modified",
};

function Thresholds({ kind }: { kind: NoticeKey }) {
  if (kind === "due") return <span className="reminder-control"><label htmlFor="installmentDueDays">提前</label>
    <Form.Item name="installmentDueDays" noStyle><InputNumber controls={false} aria-label="分期提前天数" min={0} max={365}
      precision={0} placeholder="关闭" suffix="天" /></Form.Item></span>;
  if (kind === "deposit") return <div className="reminder-deposit">
    <span className="reminder-control"><label htmlFor="depositOverdueDays">预计退回日后满</label><Form.Item name="depositOverdueDays" noStyle>
      <InputNumber controls={false} aria-label="押金逾期天数" min={1} max={365} precision={0} placeholder="关闭" suffix="天" />
    </Form.Item></span>
    <span className="reminder-control"><label htmlFor="depositHoldingDays">无日期时在押满</label><Form.Item name="depositHoldingDays" noStyle>
      <InputNumber controls={false} aria-label="押金占用天数" min={1} max={365} precision={0} placeholder="关闭" suffix="天" />
    </Form.Item></span>
  </div>;
  if (kind === "inventory") return <Form.Item noStyle shouldUpdate>{({ getFieldValue }) => {
    const days = getFieldValue("inventoryAgingDays");
    return <span>{days ? "默认超过 " + days + " 天" : "默认关闭"}，分业务按库存预警设置</span>;
  }}</Form.Item>;
  return <span>{notices[kind][1]}</span>;
}

function NoticeRow({ kind, mobile }: { kind: NoticeKey; mobile: boolean }) {
  const form = Form.useFormInstance<BusinessReminderConfig>();
  const [expanded, setExpanded] = useState(false);
  const [label, , audience] = notices[kind];
  return <Form.Item noStyle shouldUpdate>{() => {
    const rule: NoticePolicy = form.getFieldValue(["notificationRules", kind]) ?? {};
    const update = (patch: NoticePolicy) => {
      const next = { ...rule, ...patch };
      form.setFieldValue(["notificationRules", kind], Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)));
    };
    const profit: string[] = form.getFieldValue("profitNotificationsEnabled") ?? [];
    const legacy = profitReminderOptions.find(item => item.value === kind + "_enabled");
    const enabled = legacy ? profit.includes(legacy.value) : kind === "overdue" ? form.getFieldValue("overdueInstallmentsEnabled")
      : rule.enabled ?? (kind !== "profit_removed" || profit.includes("profit_modified_enabled"));
    const toggle = (checked: boolean) => {
      if (kind === "profit_modified" && form.getFieldValue(["notificationRules", "profit_removed", "enabled"]) == null) {
        form.setFieldValue(["notificationRules", "profit_removed", "enabled"], enabled);
      }
      if (legacy) form.setFieldValue("profitNotificationsEnabled", checked ? [...profit, legacy.value] : profit.filter(key => key !== legacy.value));
      else if (kind === "overdue") form.setFieldValue("overdueInstallmentsEnabled", checked);
      else update({ enabled: checked });
    };
    const latest = form.getFieldValue("latest") ?? {};
    const flags: string[] = latest[inherited[kind] ?? kind] ?? ["visible"];
    const visible = rule.visible ?? flags.includes("visible");
    const pin = rule.pinned ?? flags.includes("pinned");
    const setFlag = (key: "visible" | "pinned", checked: boolean) => {
      const child = (Object.keys(inherited) as NoticeKey[]).find(k => inherited[k] === kind);
      if (child && form.getFieldValue(["notificationRules", child, key]) == null) {
        form.setFieldValue(["notificationRules", child, key], flags.includes(key));
      }
      if (!latest[kind]) update({ [key]: checked });
      else form.setFieldValue(["latest", kind as ReminderGroup], checked ? [...flags, key] : flags.filter(flag => flag !== key));
    };
    const ownerOnly = kind === "inventory" ? form.getFieldValue("inventoryOwnerOnly") :
      kind === "deposit" ? form.getFieldValue("depositCreatorOnly") : ["due", "overdue"].includes(kind) && form.getFieldValue("installmentOwnerOnly");
    const recipient = audienceModes(rule.audience).map(mode => ({
      users: "指定人员", roles: "指定角色", operator: kind === "inventory" ? "业务操作人" : "售出操作人",
      owner: kind === "deposit" ? "登记人" : "入库操作人",
      default: ownerOnly ? kind === "deposit" ? "登记人" : "入库操作人" : audience,
    })[mode]).join("、") || "未选择";
    const repeat = kind === "inventory" ? form.getFieldValue("inventoryRepeatDays") : rule.repeat;
    const frequency = repeat ? repeat === 1 ? "每天" : "每 " + repeat + " 天" : "一次";
    const activeSwitch = <Switch aria-label={kind === "overdue" ? label : label + "提醒"} checked={enabled} onChange={toggle} />;
    const showSwitch = <Switch aria-label={label + "显示在最新消息"} checked={visible} onChange={v => setFlag("visible", v)} />;
    const readSwitch = <Switch aria-label={label + "已读后展示"} disabled={!visible || undefined}
      checked={visible && (rule.showRead ?? !["profit_allocated", "profit_modified", "profit_removed", "proof"].includes(kind))}
      onChange={showRead => update({ showRead })} />;
    const pinSwitch = <Switch aria-label={label + "置顶"} disabled={!visible || undefined} checked={visible && pin} onChange={v => setFlag("pinned", v)} />;
    const action = <LocalActionButton type="link" disabled={false} aria-label={label + "规则与模板"} onView={() => setExpanded(!expanded)}>
      {expanded ? "收起" : "规则与模板"}</LocalActionButton>;
    const editor = expanded && <NotificationRuleEditor kind={kind} rule={rule} update={update} />;
    if (mobile) return <div className="notice-phone-row">
      <div><strong>{label}</strong>{activeSwitch}</div><Thresholds kind={kind} />
      <div className="muted"><span>{recipient} · {frequency}</span>{action}</div>
      <div><label>最新消息 {showSwitch}</label><label>已读后展示 {readSwitch}</label><label>默认置顶 {pinSwitch}</label></div>{editor}
    </div>;
    return <><tr>
      <th scope="row">{label}</th><td><Thresholds kind={kind} /></td>
      <td>{recipient}<div className="muted">{frequency}</div></td>
      <td>{activeSwitch}</td><td>{showSwitch}</td><td>{readSwitch}</td><td>{pinSwitch}</td><td>{action}</td>
    </tr>{expanded && <tr><td colSpan={8}>{editor}</td></tr>}</>;
  }}</Form.Item>;
}

export function MessageReminderRules() {
  const config = useFieldConfig();
  const mobile = useH5Viewport();
  const profitActive = isFieldActive(config, "profitNotificationsEnabled");
  const groups = noticeGroups.map(({ label, keys }) => {
    const rows = keys.filter(key => key.startsWith("profit_") ? profitActive :
      key !== "overdue" || isFieldActive(config, "overdueInstallmentsEnabled"));
    if (!rows.length) return null;
    const content = rows.map(key => <NoticeRow key={key} kind={key} mobile={mobile} />);
    return mobile ? <H5Disclosure key={label} summary={label} className="h5-detail-group">{content}</H5Disclosure>
      : <tbody key={label}><tr><th scope="rowgroup" colSpan={8}>{label}</th></tr>{content}</tbody>;
  });
  const general = <div className="notice-general">
    <strong>接收范围</strong>
    <div className="reminder-recipient-options">
      <Form.Item name="inventoryOwnerOnly" valuePropName="checked" noStyle><Checkbox>库存仅入库操作人</Checkbox></Form.Item>
      <Form.Item name="installmentOwnerOnly" valuePropName="checked" noStyle><Checkbox>分期仅入库操作人</Checkbox></Form.Item>
      <Form.Item name="depositCreatorOnly" valuePropName="checked" noStyle><Checkbox>押金仅登记人</Checkbox></Form.Item>
    </div>
    <span className="muted">以上限制与单条规则同时生效，只影响新提醒。跟进与失约仅限本人登记的事项。</span>
  </div>;
  return <>
    {profitActive && <Form.Item name="profitNotificationsEnabled" hidden><Checkbox.Group options={[...profitReminderOptions]} /></Form.Item>}
    <Form.Item name="overdueInstallmentsEnabled" hidden valuePropName="checked"><Switch /></Form.Item>
    <p className="muted">分期提前 0 天表示当天提醒。分期、押金天数留空时关闭对应条件。已读后展示仅影响最新消息，待分润完成后已读隐藏。个人置顶优先，分类保留历史。</p>
    {mobile ? <div className="notice-phone-groups">{groups}<H5Disclosure className="h5-detail-group" summary="通用设置">{general}</H5Disclosure></div>
      : <Fragment><table className="notice-matrix" aria-label="业务提醒设置">
        <thead><tr>{["提醒类型", "触发条件", "接收对象与频率", "启用", "最新消息", "已读后展示", "默认置顶", "配置"].map(title => <th key={title} scope="col">{title}</th>)}</tr></thead>
        {groups}
      </table><h4>通用设置</h4>{general}</Fragment>}
  </>;
}
