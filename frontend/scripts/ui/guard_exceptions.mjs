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
export const READ_ONLY_BUTTONS = exceptionMap([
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
export const FILTER_TAGS = exceptionMap([
  ["src/business/orders/ledger/OrdersLedgerCard.tsx", [
    '<Tag closable closeIcon={<span aria-label="清除订单状态筛选">×</span>}',
  ]],
]);

// 只有必须随数据动态计算的样式可按文件登记上限。
// 「写起来快」「懒得提类名」不构成理由。视觉定稿后应回收到 CSS 并删除条目。
export const INLINE_STYLE_ALLOWLIST = exceptionMap([
  [
    "src/shared/ui/toolbar/ToolbarSelect.tsx",
    { max: 1, reason: "工具栏单选框宽度按选项与占位文字动态计算。" },
  ],
  [
    "src/shared/ui/toolbar/ToolbarMultiSelect.tsx",
    { max: 1, reason: "工具栏多选框宽度按已选人员动态计算。" },
  ],
]);

// 白名单 = 刻意不接的系统表单/配置管理界面，逐项带理由；新增录入表单
// 要么接线、要么显式加入白名单并写明理由——不允许静默漏接。
export const FORM_SCOPE_WHITELIST = exceptionMap([
  ["src/customers/leads/LeadFollowupModal.tsx", "跟进只记录内容和下次日期，需求建档字段由登记表维护"],
  ["src/finance/reconciliation/modals/CalibrationCorrectionModal.tsx", "校准更正沿用原快照，只填写更正金额和原因"],
  ["src/finance/transfers/TransferRepairModal.tsx", "历史单边划转补录只补对方账户、实盘口径和原因，FUNDREPAIR 已退役"],
  ["src/settings/users/members/UserHandoverModal.tsx", "停用交接只选择接收人或填写保留说明"],
  ["src/settings/ai_search_configuration/AiSearchConfigurationPanel.tsx", "找号网站地址是受权限控制的系统配置，不是可扩展业务表单"],
  ["src/settings/ai_training/AiFinderSamplesPanel.tsx", "找号话术样本为系统配置，不属于可扩展业务表单"],
  ["src/settings/ai_configuration/AiConfigurationPanel.tsx", "AI 服务密钥是受权限保护的系统配置，不是可扩展业务表单"],
  ["src/settings/config_center/business_rules/profit_rules/CompanyProfitSettingsPanel.tsx", "公司分润比例为系统策略配置，非业务表单字段；保存受 policy.manage 权限控制"],
  ["src/settings/config_center/business_rules/profit_rules/ProfitStartDateSettings.tsx", "分润起算日期为系统策略配置，非业务表单字段；保存受 policy.manage 权限控制"],
  ["src/shared/ui/modals/BusinessRegistrationForm.tsx", "共享表单容器，字段配置由使用它的业务表单提供"],
  ["src/settings/auth/LoginPage.tsx", "登录表单，非业务数据录入"],
  ["src/settings/auth/ChangePasswordPage.tsx", "改密表单，非业务数据录入"],
  ["src/settings/auth/UserCenterPage.tsx", "用户中心的用户名与个人资料表单", 2],
  ["src/settings/users/teams/TeamsPanel.tsx", "团队新增与编辑，系统表单", 2],
  ["src/settings/users/members/UsersPanel.tsx", "新增用户，系统表单"],
  ["src/settings/users/members/UserEditModal.tsx", "用户账号与授权，系统表单"],
  ["src/settings/users/members/PasswordResetModal.tsx", "账号密码重置，系统表单"],
  ["src/settings/users/roles/RolesPanel.tsx", "角色与权限管理，系统表单"],
  ["src/customers/profiles/CustomerEditModal.tsx", "客户编辑弹窗，由 CustomerPanel.tsx 逐字拆出（原与新建弹窗共驻同一文件、搭 FieldConfigScope 顺风车）；扩展字段已通过 activeDefs（orderFormFieldsApi.list CUSTOMER）接入配置体系，基础字段维持裸 Form.Item 以直接回写已建档联系方式；FieldConfigScope/CfgItem 统一接线改造另案。"],
  ["src/customers/shared/PartyMergeDialog.tsx", "客户和合作方合并确认表单，目标档案实时搜索，合并原因只记审计日志，两项均不属于档案字段"],
]);

// 在转 Map 前检查重复登记，避免后项静默覆盖前项。
function exceptionMap(entries) {
  const map = new Map();
  for (const [file, value, max = 1] of entries) {
    const entry = typeof value === "string" ? { reason: value, max } : value;
    const valid = Array.isArray(entry)
      ? entry.length && entry.every(item => item.trim()) && new Set(entry).size === entry.length
      : entry.reason?.trim() && Number.isInteger(entry.max) && entry.max > 0;
    if (map.has(file) || !valid) throw Error("豁免重复或缺少有效理由、片段和数量：" + file);
    map.set(file, entry);
  }
  return map;
}

export function checkExceptions({ pages, views }, rules, fail) {
  for (const [id, { exception, scope }] of Object.entries(rules)) {
    if (!(exception instanceof Map)) continue;
    for (const file of exception.keys()) {
      if (!(scope === "页面" ? pages : views).includes(file)) fail(id, file, 1, "豁免文件缺失或不在检查范围，请移除");
    }
  }
}

export function checkFragments({ file, source, report }, id, entries, hits, message) {
  const unused = new Set(entries?.get(file));
  for (const { element, node } of hits) {
    const text = element.getText(source);
    const match = [...unused].find(fragment => text === fragment || (id === "no-antd-tag" && text.startsWith(fragment)));
    if (match) unused.delete(match);
    else report(id, node, message);
  }
  if (unused.size) report(id, null, "豁免片段已失效，请更新或移除");
}

export function checkQuota({ file, report }, id, entries, hits, message) {
  const max = entries.get(file)?.max ?? 0;
  if (hits.length < max) report(id, null, "豁免数量过多，请缩减到 " + hits.length + " 处");
  for (const node of hits.slice(max)) {
    report(id, node, message + (max ? "（豁免上限 " + max + " 处，实有 " + hits.length + " 处）" : ""));
  }
}
