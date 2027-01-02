import { PermissionButton } from "@/shared/ui/PermissionButton";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { Checkbox, Dropdown } from "antd";
import { DeleteOutlined, EllipsisOutlined, PushpinOutlined } from "@ant-design/icons";
import { useEffect, useState, type ReactNode } from "react";
import type { NotificationItem } from "@/shared/api/types/common";
import type { InboxAction } from "@/shared/api/notifications.api";

export type ManageInbox = {
  pending: boolean;
  disabled: boolean;
  run: (action: InboxAction, ids: number[]) => Promise<boolean>;
};

export function InboxRowControls({ item, children, controls, mobile, preview, batch, toggle, quick }: {
  item: NotificationItem; children: ReactNode; controls: ManageInbox; mobile?: boolean; preview?: boolean;
  quick?: { label: string; run: () => void };
  batch?: number[]; toggle?: () => void;
}) {
  const pin = item.is_pinned ? "取消置顶" : "置顶";
  const run = (action: InboxAction) => void controls.run(action, [item.id]);
  const disabled = controls.disabled || controls.pending;
  const Wrapper = preview ? "div" : "li";
  return <Wrapper className="inbox-row">
    {batch && <Checkbox aria-label={"选择消息 " + item.id} checked={batch.includes(item.id)} disabled={disabled}
      onChange={toggle} />}
    {mobile && !batch ? <div className="h5-inbox-swipe">
      {children}
      <div className="h5-inbox-actions">
        <PermissionButton permission="notification.read" type="text" disabled={disabled} onClick={() => run(item.is_pinned ? "unpin" : "pin")}>{pin}</PermissionButton>
        <PermissionButton permission="notification.read" type="text" disabled={disabled} onClick={() => run("delete")}>删除</PermissionButton>
      </div>
    </div> : children}
    {quick && !batch && <LocalActionButton type="link" disabled={disabled} onView={quick.run}>{quick.label}</LocalActionButton>}
    {!mobile && !batch && <Dropdown trigger={["click"]} disabled={disabled} menu={{
      items: [{ key: item.is_pinned ? "unpin" : "pin", label: pin, icon: <PushpinOutlined /> },
        { key: "delete", label: "删除", danger: true, icon: <DeleteOutlined /> }],
      onClick: ({ key }) => run(key as InboxAction),
    }}><PermissionButton permission="notification.read" type="text" aria-label={"更多操作 " + item.id} icon={<EllipsisOutlined />} /></Dropdown>}
  </Wrapper>;
}

export function useInboxSelection(scope: string, items: NotificationItem[], controls: ManageInbox) {
  const [selection, setSelection] = useState<number[]>();
  useEffect(() => setSelection(undefined), [scope]);
  const batch = selection?.filter(id => items.some(item => item.id === id));
  const ids = items.slice(0, 100).map(item => item.id);
  const toggle = (id: number) => {
    if (!batch || controls.pending) return;
    setSelection(batch.includes(id) ? batch.filter(value => value !== id) : [...batch, id].slice(0, 100));
  };
  const submit = async (action: InboxAction) => {
    if (batch?.length && await controls.run(action, batch)) setSelection(undefined);
  };
  const toolbar = batch ? <div className="inbox-batch">
    <Checkbox disabled={controls.pending} checked={!!ids.length && ids.every(id => batch.includes(id))}
      onChange={e => setSelection(e.target.checked ? ids : [])}>{items.length > 100 ? "前100条" : "全选"} ({batch.length})</Checkbox>
    <PermissionButton permission="notification.read" type="link" disabled={!batch.length || controls.disabled} loading={controls.pending} onClick={() => void submit("read")}>标为已读</PermissionButton>
    <PermissionButton permission="notification.read" type="link" danger disabled={!batch.length || controls.disabled || controls.pending} onClick={() => void submit("delete")}>删除</PermissionButton>
    <LocalActionButton type="text" disabled={controls.pending} onDismiss={() => setSelection(undefined)}>取消</LocalActionButton>
  </div> : null;
  const trigger = <span className="inbox-batch-slot">
    {!batch && items.length > 0 && <PermissionButton permission="notification.read" type="link" className="inbox-batch-trigger"
      disabled={controls.pending || controls.disabled} onClick={() => setSelection([])}>批量</PermissionButton>}
  </span>;
  return { batch, toggle, toolbar, trigger };
}
