import { Checkbox, Segmented, Tree } from "antd";
import { useState } from "react";
import type { ReactNode } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Select } from "@/shared/ui";
import { PERMISSION_LABEL } from "@/shared/lib/labels";
import type { Permission } from "@/shared/state/session";
import { actionTypes, rolePages } from "./rolePagePermissions";
import "./RolePageEditor.css";
import "@h5/settings/users/roles/H5RolePageEditor.css";

interface Props {
  allowed: Permission[];
  value?: Permission[];
  onChange?: (next: Permission[]) => void;
  children: ReactNode;
}

const sharedActions: Partial<Record<Permission, string>> = {
  "order.event.post": "换绑交付；终止退款的过账方式之一",
  "finance.order.event.post": "终止退款的过账方式之一",
  "installment.cancel": "终止分期并退款",
};

const mobileMenu: Record<string, string> = {
  业务中心: "业务", 客户中心: "客户", 资金中心: "资金", 工作台: "工作台",
  经营中心: "我的", 设置: "我的", 用户中心: "我的",
};

export function RolePageEditor({ allowed, value = [], onChange, children }: Props) {
  const mobile = useH5Viewport();
  const [mode, setMode] = useState("按页面");
  const [target, setTarget] = useState("分期与回款");
  const pages = rolePages.filter(page => Object.values(page.actions).some(items => items.some(code => allowed.includes(code))));
  const current = pages.find(item => item.page === target) ?? pages[0];
  const menuOf = (menu: string) => mobile ? mobileMenu[menu] : menu;
  const menus = mobile ? ["业务", "客户", "工作台", "资金", "我的"] : ["工作台", "业务中心", "客户中心", "资金中心", "经营中心", "设置", "用户中心"];
  const tree = menus.map(menu => ({
    title: menu, key: menu, selectable: false,
    children: pages.filter(page => menuOf(page.menu) === menu).map(page => ({
      title: (menu === "我的" ? page.menu + " / " : "") + page.page + (mobile && (page.page.endsWith("微信同步") || page.page.startsWith("微博铺货")) ? "（PC）" : ""), key: page.page,
    })),
  })).filter(group => group.children.length);
  function toggle(code: Permission, checked: boolean) {
    onChange?.(checked ? [...new Set([...value, code])] : value.filter(item => item !== code));
  }
  return <div className="role-page-editor">
    <Segmented aria-label="权限展示方式" options={["按页面", "全部权限"]} value={mode} onChange={setMode} />
    {mode === "全部权限" ? <Checkbox.Group className="roles-permission-groups" value={value} onChange={onChange}>{children}</Checkbox.Group> :
      current && <div className="role-page-editor__layout">
        {mobile ? <Select aria-label="选择权限页面" value={current.page} onChange={setTarget}
          options={tree.map(group => ({ label: group.title, options: group.children.map(page => ({ label: page.title, value: page.key })) }))} /> :
          <nav aria-label="权限页面"><Tree treeData={tree} defaultExpandedKeys={[current.menu]} selectedKeys={[current.page]}
            onSelect={keys => { if (keys.length) setTarget(String(keys[0])); }} /></nav>}
        <section aria-label="页面权限"><h3>{current.menu} / {current.page}</h3>
          <div className="role-page-editor__matrix">{actionTypes.map(type => <div key={type} className="role-page-editor__column">
            <h4>{type}</h4>
            {current.actions[type]?.filter(code => allowed.includes(code)).map(code => {
              const related = pages.filter(page => Object.values(page.actions).some(actions => actions.includes(code)));
              const localUses = Object.values(current.actions).filter(actions => actions.includes(code)).length;
              const buttons = current.page === "分期与回款" && type === "特殊操作" ? sharedActions[code] : undefined;
              return <div key={code} className="role-page-editor__grant">
                <Checkbox checked={value.includes(code)} onChange={event => toggle(code, event.target.checked)}>{PERMISSION_LABEL[code]}</Checkbox>
                {buttons && <small>{buttons}</small>}
                {(related.length > 1 || localUses > 1 || buttons) && <details><summary>当前共用 · 查看关联</summary>
                  <small>{related.map(page => page.page).join("、")}</small>
                </details>}
              </div>;
            })}
            {current.page === "角色与权限" && type === "查看" ? <small>随角色新增、编辑、启停、删除或用户管理权限开放</small> :
              !current.actions[type]?.some(code => allowed.includes(code)) && <span aria-label="无可配置项">—</span>}
          </div>)}</div>
        </section>
      </div>}
  </div>;
}
