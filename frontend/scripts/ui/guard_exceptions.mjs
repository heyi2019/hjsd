/** 路径相对 frontend，使用正斜线。只对对应规则生效，新增例外须写明理由。 */

// 底层组件仅由这些实现文件直接引用，其他调用方必须走共享入口。
export const MODAL_OWNERS = new Set(["BusinessActionModal", "FeatureModal", "ConfirmDialog"]
  .map(name => "src/shared/ui/modals/" + name + ".tsx"));
export const SELECT_OWNER = "src/shared/ui/Select.tsx";
export const SEARCH_OWNER = "src/shared/ui/filters/SearchInput.tsx";
export const POOL_OWNER = "src/shared/lib/referenceOptions.ts";
export const DATE_OWNER = "src/shared/ui/DateField.tsx";
export const REGISTRATION_OWNER = "src/shared/ui/modals/BusinessRegistrationModal.tsx";

// 页面组件使用规则排除组件库本体和专用身份页面，不影响弹窗与表单检查。
export const PAGE_EXCLUSIONS = ["shared/ui", "auth/LoginPage", "auth/ChangePasswordPage", "auth/UserCenterPage"];

// 每项只允许在指定文件匹配一次，重复出现相同 JSX 仍提示。
// 精确豁免只读动作；后续在同一文件新增裸按钮仍会被守卫提示。
export const READ_ONLY_BUTTONS = new Map([
  ["src/finance/shared/ProofGallery.tsx", [
    `<Button type="link" size="small" icon={<ReloadOutlined />}
    onClick={event => { event.stopPropagation(); setFailed(false); setAttempt(value => value + 1); }}>重试</Button>`,
  ]],
  ["src/settings/users/teams/GuestInvitation.tsx", [
    '<Button disabled={action.pending} onClick={close}>关闭</Button>',
  ]],
  ["src/business/shared/order_detail/DesktopOrderDetail.tsx", [
    '<Button type="link" icon={<UpOutlined />} onClick={summary.onCollapse}>收起详情</Button>',
  ]],
  ["src/business/installments/InstallmentsPanel.tsx", [
    '<Button type="link" onClick={() => setDetailContractId(row.id)}>查看</Button>',
    '<Button onClick={() => setDetailContractId(null)}>关闭</Button>',
  ]],
  ["src/business/orders/ledger/table/OrdersLedgerExpandedRow.tsx", [
    '<Button size="small" onClick={(event) => { event.stopPropagation(); void editor.loadLedgerDetail(order); }}>重新加载订单详情</Button>',
  ]],
  ["src/finance/reconciliation/modals/ReconciliationModal.tsx", [
    '<Button size="small" onClick={retry}>重试</Button>',
  ]],
  ["src/business/inventory/InventoryPanel/list/InventoryLedger.tsx", [
    '<Button size="small" onClick={() => { list.setNonzeroTransitCost(false); list.setPage(1); }}>清除在途成本筛选</Button>',
  ]],
  ["src/settings/config_center/field_configuration/form_fields/OrderFormFieldsPanel.columns.tsx", [
    '<Button type="link" size="small" aria-label={`重试${label}`} onClick={() => void resource.reload()}>重试</Button>',
  ]],
  ["src/operations/reports/commission/CommissionReport.tsx", [
    '<Button type="link" aria-label={label} onClick={(event) => { event.stopPropagation(); setDetailOrderId(row.order_id); }}>{text}</Button>',
  ]],
  ["src/settings/business_dictionary/BusinessDictionaryPanel.tsx", [
    '<Button size="small" onClick={() => setLoadVersion((value) => value + 1)}>重试</Button>',
    '<Button size="small" onClick={() => { setOpen(false); setDocumentState(null); setLoadVersion((value) => value + 1); }}>放弃修改并重新加载</Button>',
  ]],
  ["src/workbench/notifications/ProfitNotificationModal.tsx", [
    '<Button type="link" onClick={() => setAttempt((n) => n + 1)}>重试</Button>',
    '<Button type={mobile ? "link" : "primary"} onClick={() => openOrderDetail(detail.order_id, setDetailRead, mobile)}>查看订单详情</Button>',
  ]],
  ["src/business/profit_allocation/OrderAllocationModal.tsx", [
    '<Button type={mobile ? "link" : "default"} htmlType="button" onClick={() => actionOrder && openOrderDetail(actionOrder.id, setDetailRead, mobile)}>查看订单详情</Button>',
    '<Button disabled={write.pending} onClick={cancelEditing}>取消</Button>',
  ]],
  ["src/business/shared/operations/profile-modal.tsx", [
    '<Button disabled={saving} onClick={cancelEditing.requestClose}>取消</Button>',
  ]],
  ["src/business/shared/order_detail/OrderDetailExecutionSection.tsx", [
    // 仅更新编辑草稿，实际保存由外层写操作及权限控制负责。
    '<Button type="link" size="small" onClick={() => onOrderExtraChange?.(item.orderId, "business_responsible_ids", defaultOperatorIds)}>关联当前操作人</Button>',
  ]],
  ["src/business/shared/rebate/RebateModal.tsx", [
    '<Button onClick={retryDetails}>重试加载</Button>',
  ]],
  ["src/business/shared/order_detail/editing/ReferenceDataErrors.tsx", [
    '<Button type="link" size="small" onClick={() => { void retryEmployees().catch(() => undefined); }}>重试员工</Button>',
    '<Button type="link" size="small" onClick={() => { void retryPools().catch(() => undefined); }}>重试资金账户</Button>',
  ]],
]);
// 可关闭的筛选条件不是业务状态；只豁免该标签的精确入口。
export const FILTER_TAGS = new Map([
  ["src/business/orders/ledger/OrdersLedgerCard.tsx", [
    '<Tag closable closeIcon={<span aria-label="清除订单状态筛选">×</span>}',
  ]],
]);

// 只有必须随数据动态计算的样式可按文件登记上限。
// 「写起来快」「懒得提类名」不构成理由。视觉定稿后应回收到 CSS 并删除条目。
export const INLINE_STYLE_ALLOWLIST = new Map([
  [
    "src/shared/ui/toolbar/ToolbarSelect.tsx",
    { max: 1, reason: "工具栏单选框宽度按选项与占位文字动态计算。" },
  ],
  [
    "src/shared/ui/toolbar/ToolbarMultiSelect.tsx",
    { max: 1, reason: "工具栏多选框宽度按已选人员动态计算。" },
  ],
  [
    "src/finance/studio/StudioExpensePanel.tsx",
    {
      max: 2,
      reason:
        "工作室收支登记弹窗视觉稿落地（2026-11-02 用户指定）：金额控件宽度与标签列宽需按字段实时取值，"
        + "静态类名无法表达；其余样式一律落 StudioExpensePanel.css，本豁免不含页面复选/筛选区。",
    },
  ],
]);

// 白名单 = 刻意不接的系统表单/配置管理界面，逐项带理由；新增录入表单
// 要么接线、要么显式加入白名单并写明理由——不允许静默漏接。
export const FORM_SCOPE_WHITELIST = new Map([
  ["src/settings/ai_search_configuration/AiSearchConfigurationPanel.tsx", "找号网站地址是受权限控制的系统配置，不是可扩展业务表单"],
  ["src/settings/ai_training/AiFinderSamplesPanel.tsx", "找号话术样本为系统配置，不属于可扩展业务表单"],
  ["src/settings/ai_configuration/AiConfigurationPanel.tsx", "AI 服务密钥是受权限保护的系统配置，不是可扩展业务表单"],
  ["src/finance/payroll/PayrollActionModal.tsx", "工资结算使用固定核算字段和资金账户；奖金扣款项目由工资项目配置管理，不能通过表单扩展字段改变核算"],
  ["src/customers/leads/LeadRegistrationModal.tsx", "需求登记复用 useLeadRegistration 的字段配置，并通过 FieldConfigContext 提供给表单"],
  ["src/customers/leads/LeadResolutionModals.tsx", "需求关闭和转单配置由 useLeadResolution 获取，并通过 FieldConfigContext 提供给各表单"],
  ["src/settings/config_center/business_rules/profit_rules/CompanyProfitSettingsPanel.tsx", "公司分润比例为系统策略配置，非业务表单字段；保存受 policy.manage 权限控制"],
  ["src/settings/config_center/business_rules/profit_rules/ProfitStartDateSettings.tsx", "分润起算日期为系统策略配置，非业务表单字段；保存受 policy.manage 权限控制"],
  ["src/shared/ui/modals/BusinessRegistrationForm.tsx", "共享表单容器，字段配置由使用它的业务表单提供"],
  ["src/settings/auth/LoginPage.tsx", "登录表单，非业务数据录入"],
  ["src/settings/auth/ChangePasswordPage.tsx", "改密表单，非业务数据录入"],
  ["src/settings/auth/UserCenterPage.tsx", "用户中心，非业务数据录入"],
  ["src/settings/config_center/field_configuration/form_fields/OrderFormFieldsPanel.tsx", "表单字段配置界面本身（即守卫所保护的设置页）"],
  ["src/settings/users/teams/TeamsPanel.tsx", "团队管理，系统表单"],
  ["src/settings/users/members/UsersPanel.tsx", "新增用户，系统表单"],
  ["src/settings/users/members/UserEditModal.tsx", "用户账号与授权，系统表单"],
  ["src/settings/users/members/PasswordResetModal.tsx", "账号密码重置，系统表单"],
  ["src/settings/users/roles/RolesPanel.tsx", "角色与权限管理，系统表单"],
  ["src/customers/profiles/CustomerEditModal.tsx", "客户编辑弹窗，由 CustomerPanel.tsx 逐字拆出（原与新建弹窗共驻同一文件、搭 FieldConfigScope 顺风车）；扩展字段已通过 activeDefs（orderFormFieldsApi.list CUSTOMER）接入配置体系，基础字段维持裸 Form.Item 以直接回写已建档联系方式；FieldConfigScope/CfgItem 统一接线改造另案。"],
  ["src/customers/shared/PartyMergeDialog.tsx", "客户和合作方合并确认表单，目标档案实时搜索，合并原因只记审计日志，两项均不属于档案字段"],
]);

// 登录大标题与工作台标题有独立排版，手机输入框保留 16px 以免聚焦时自动缩放。
export function exemptSize(file, decl) {
  const selector = decl.parent.selector;
  if (file === "src/settings/auth/LoginPage.css") {
    return selector === ".login-aside__headline" ||
      (selector === ".login-shell .login-card input" && decl.value === "16px");
  }
  if (file === "src/shared/styles/responsive.css") {
    return decl.parent.parent?.params === "(max-width: 640px)" &&
      selector?.startsWith("input:not(") && decl.value === "16px";
  }
  return file === "src/shared/styles/ui-components/workbench.css" &&
    selector === ".workbench-page .ui-page-header__title" && decl.value === "clamp(30px, 3vw, 42px)";
}

// 限定规则和文件，失效时按对应规则的级别提示，不自动扩大豁免范围。
export function checkExceptions({ sources }, fail) {
  for (const [rule, entries] of [
    ["no-raw-button", READ_ONLY_BUTTONS], ["no-antd-tag", FILTER_TAGS],
    ["form-scope", FORM_SCOPE_WHITELIST], ["no-inline-style", INLINE_STYLE_ALLOWLIST],
  ]) {
    for (const [file, entry] of entries) {
      const source = sources.get(file);
      if (source === undefined) {
        fail(rule, `豁免清单指向的文件不存在：${file}`);
      } else if (Array.isArray(entry) && entry.some(fragment => !source.includes(fragment))) {
        fail(rule, `${file} → 豁免片段已失效，请更新或移除`);
      }
    }
  }
}
