import ts from "typescript";

/** 路径相对 frontend，使用正斜线。只对对应规则生效，新增例外须写明理由。 */

// 底层组件仅由这些实现文件直接引用，其他调用方必须走共享入口。
export const MODAL_OWNERS = new Set(["BusinessActionModal", "FeatureModal", "ConfirmDialog"]
  .map(name => "src/shared/ui/modals/" + name + ".tsx"));
export const SELECT_OWNER = "src/shared/ui/Select.tsx";
export const SEARCH_OWNER = "src/shared/ui/filters/SearchInput.tsx";
export const POOL_OWNER = "src/shared/lib/referenceOptions.ts";
export const DATE_OWNER = "src/shared/ui/DateField.tsx";
export const REGISTRATION_OWNER = "src/shared/ui/modals/BusinessRegistrationModal.tsx";

// 只有共享组件库本体不适用页面复用规则。身份页仍检查每个独立操作。
export const COMPONENT_ROOTS = ["src/shared/ui/", "H5/shared/ui/"];

export const BUTTON_EXCEPTIONS = exceptionMap([
  ["src/finance/shared/ProofGallery.tsx", "ProofList",
    '<Button type="link" size="small" icon={<ReloadOutlined />}\n    onClick={event => { event.stopPropagation(); setFailed(false); setAttempt(value => value + 1); }}>重试</Button>', "重试凭证读取"],
  ["src/settings/users/teams/GuestInvitation.tsx", "InvitationDialog",
    '<Button disabled={action.pending} onClick={close}>关闭</Button>', "关闭邀请窗口"],
  ["src/business/shared/order_detail/DesktopOrderDetail.tsx", "DesktopOrderDetail",
    '<Button type="link" icon={<UpOutlined />} onClick={summary.onCollapse}>收起详情</Button>', "收起详情"],
  ["src/business/installments/InstallmentsPanel.tsx", "ContractTable",
    '<Button type="link" onClick={() => setDetailContractId(row.id)}>查看</Button>', "查看分期详情"],
  ["src/business/installments/InstallmentsPanel.tsx", "ContractTable",
    '<Button onClick={() => setDetailContractId(null)}>关闭</Button>', "关闭分期详情"],
  ["src/business/orders/ledger/table/OrdersLedgerExpandedRow.tsx", "OrdersLedgerExpandedRow",
    '<Button size="small" onClick={(event) => { event.stopPropagation(); void editor.loadLedgerDetail(order); }}>重新加载订单详情</Button>', "重载订单详情"],
  ["src/finance/reconciliation/modals/ReconciliationModal.tsx", "ReconciliationModal",
    '<Button size="small" onClick={retry}>重试</Button>', "重试对账预览"],
  ["src/business/inventory/InventoryPanel/list/InventoryLedger.tsx", "filterSummary",
    '<Button size="small" onClick={() => { list.setNonzeroTransitCost(false); list.setPage(1); }}>清除在途成本筛选</Button>', "清除在途成本筛选"],
  ["src/settings/config_center/field_configuration/form_fields/OrderFormFieldsPanel.columns.tsx", "referenceNames",
    '<Button type="link" size="small" aria-label={`重试${label}`} onClick={() => void resource.reload()}>重试</Button>', "重载选项"],
  ["src/operations/reports/commission/CommissionReport.tsx", "orderLink",
    '<Button type="link" aria-label={label} onClick={(event) => { event.stopPropagation(); setDetailOrderId(row.order_id); }}>{text}</Button>', "查看订单详情"],
  ["src/settings/business_dictionary/BusinessDictionaryPanel.tsx", "content",
    '<Button size="small" onClick={() => setLoadVersion((value) => value + 1)}>重试</Button>', "重载字典"],
  ["src/settings/business_dictionary/BusinessDictionaryPanel.tsx", "BusinessDictionaryPanel",
    '<Button size="small" onClick={() => { setOpen(false); setDocumentState(null); setLoadVersion((value) => value + 1); }}>放弃修改并重新加载</Button>', "放弃本地草稿并重载"],
  ["src/workbench/notifications/ProfitNotificationModal.tsx", "ProfitNotificationModal",
    '<Button type="link" onClick={() => setAttempt((n) => n + 1)}>重试</Button>', "重载消息"],
  ["src/workbench/notifications/ProfitNotificationModal.tsx", "ProfitNotificationModal",
    '<Button type={mobile ? "link" : "primary"} onClick={() => openOrderDetail(detail.order_id, setDetailRead, mobile)}>查看订单详情</Button>', "查看关联订单"],
  ["src/business/profit_allocation/OrderAllocationModal.tsx", "detailButton",
    '<Button type={mobile ? "link" : "default"} htmlType="button" onClick={() => actionOrder && openOrderDetail(actionOrder.id, setDetailRead, mobile)}>查看订单详情</Button>', "查看关联订单"],
  ["src/business/profit_allocation/OrderAllocationModal.tsx", "AllocationModal",
    '<Button disabled={write.pending} onClick={cancelEditing}>取消</Button>', "取消编辑"],
  ["src/business/shared/operations/profile-modal.tsx", "cancelButton",
    '<Button disabled={saving} onClick={cancelEditing.requestClose}>取消</Button>', "取消编辑"],
  ["src/business/shared/order_detail/OrderDetailExecutionSection.tsx", "columns",
    '<Button type="link" size="small" onClick={() => onOrderExtraChange?.(item.orderId, "business_responsible_ids", defaultOperatorIds)}>关联当前操作人</Button>', "更新本地草稿，保存由外层权限按钮负责"],
  ["src/business/shared/rebate/RebateModal.tsx", "dialog",
    '<Button onClick={retryDetails}>重试加载</Button>', "重载返点详情"],
  ["src/business/shared/order_detail/editing/ReferenceDataErrors.tsx", "ReferenceDataErrors",
    '<Button type="link" size="small" onClick={() => { void retryEmployees().catch(() => undefined); }}>重试员工</Button>', "重载员工"],
  ["src/business/shared/order_detail/editing/ReferenceDataErrors.tsx", "ReferenceDataErrors",
    '<Button type="link" size="small" onClick={() => { void retryPools().catch(() => undefined); }}>重试资金账户</Button>', "重载账户"],
  ["src/settings/auth/LoginPage.tsx", "LoginPage",
    '<Button type="primary" htmlType="submit" block loading={submitting}>登录</Button>', "身份操作，由认证流程校验"],
  ["src/settings/auth/ChangePasswordPage.tsx", "ChangePasswordPage",
    '<Button type="primary" htmlType="submit" block loading={submitting}>\n            保存新密码\n          </Button>', "身份操作，由认证流程校验"],
  ["src/settings/auth/ChangePasswordPage.tsx", "ChangePasswordPage",
    '<Button type="link" block onClick={() => void logout()}>\n            退出登录\n          </Button>', "身份操作，由认证流程校验"],
  ["src/settings/auth/UserCenterPage.tsx", "UsernameForm",
    '<Button type="primary" htmlType="submit" loading={action.pending}>修改用户名</Button>', "身份操作，由认证流程校验"],
  ["src/settings/auth/UserCenterPage.tsx", "PasswordForm",
    '<Button type="primary" htmlType="submit" loading={action.pending}>修改密码</Button>', "身份操作，由认证流程校验"],
]);

export const FILTER_TAGS = exceptionMap([
  ["src/business/orders/ledger/OrdersLedgerCard.tsx", "statusFilter",
    '<Tag closable closeIcon={<span aria-label="清除订单状态筛选">×</span>}\n      onClose={() => { setOrderStatusFilter("all"); setPage(1); }}>\n      订单状态：{orderStatusFilter === "IN_PROGRESS" ? "进行中" : ORDER_STATUS_LABEL[orderStatusFilter] ?? orderStatusFilter}\n    </Tag>', "可移除的筛选条件，不表示业务状态"],
]);

export const DYNAMIC_WIDTHS = exceptionMap([
  ["src/shared/ui/toolbar/ToolbarSelect.tsx", "ToolbarSelect",
    'Select.style={{ ...style, width }}', "单选框按选项及占位文字计算宽度"],
  ["src/shared/ui/toolbar/ToolbarMultiSelect.tsx", "ToolbarMultiSelect",
    'Select.style={{ ...style, width: toolbarSelectionWidth(selectedLabels) }}', "多选框按选中标签计算宽度"],
]);

export const FIXED_FORMS = exceptionMap([
  ["src/customers/leads/LeadFollowupModal.tsx", "LeadFollowupModal",
    'BusinessRegistrationModal:action.run', "跟进只记录内容和下次日期，需求建档字段由登记表维护"],
  ["src/finance/reconciliation/modals/CalibrationCorrectionModal.tsx", "CalibrationCorrectionModal",
    'BusinessRegistrationModal:submit', "校准更正沿用原快照，只填写更正金额和原因"],
  ["src/finance/transfers/TransferRepairModal.tsx", "TransferRepairModal",
    'Form:submit', "历史单边划转补录只补对方账户、实盘口径和原因，FUNDREPAIR 已退役"],
  ["src/settings/users/members/UserHandoverModal.tsx", "UserHandoverModal",
    'BusinessRegistrationModal:save', "停用交接只选择接收人或填写保留说明"],
  ["src/settings/ai_search_configuration/AiSearchConfigurationPanel.tsx", "AiSearchConfigurationPanel",
    'Form:save', "找号网站地址是受权限控制的系统配置，不是可扩展业务表单"],
  ["src/settings/ai_training/AiFinderSamplesPanel.tsx", "phrases",
    'Form:save', "找号话术样本为系统配置，不属于可扩展业务表单"],
  ["src/settings/ai_configuration/AiConfigurationPanel.tsx", "AiConfigurationPanel",
    'Form:save', "AI 服务密钥是受权限保护的系统配置，不是可扩展业务表单"],
  ["src/settings/config_center/business_rules/profit_rules/CompanyProfitSettingsPanel.tsx", "CompanyProfitSettingsPanel",
    'BusinessRegistrationForm:review', "公司分润比例为系统策略配置，非业务表单字段；保存受 policy.manage 权限控制"],
  ["src/settings/config_center/business_rules/profit_rules/ProfitStartDateSettings.tsx", "ProfitStartDateSettings",
    'BusinessRegistrationForm:save', "分润起算日期为系统策略配置，非业务表单字段；保存受 policy.manage 权限控制"],
  ["src/shared/ui/modals/BusinessRegistrationForm.tsx", "BusinessRegistrationForm",
    'Form:onFinish', "共享表单容器，字段配置由使用它的业务表单提供"],
  ["src/settings/auth/LoginPage.tsx", "LoginPage",
    'Form:submit', "登录表单，非业务数据录入"],
  ["src/settings/auth/ChangePasswordPage.tsx", "ChangePasswordPage",
    'Form:submit', "改密表单，非业务数据录入"],
  ["src/settings/auth/UserCenterPage.tsx", "UsernameForm",
    'Form:submit', "用户中心的用户名与个人资料表单"],
  ["src/settings/auth/UserCenterPage.tsx", "PasswordForm",
    'Form:submit', "用户中心的用户名与个人资料表单"],
  ["src/settings/users/teams/TeamsPanel.tsx", "TeamsPanel",
    'BusinessRegistrationForm:submit', "团队新增与编辑，系统表单"],
  ["src/settings/users/teams/TeamsPanel.tsx", "TeamsPanel",
    'BusinessRegistrationModal:save', "团队新增与编辑，系统表单"],
  ["src/settings/users/members/UsersPanel.tsx", "UsersPanel",
    'BusinessRegistrationForm:submit', "新增用户，系统表单"],
  ["src/settings/users/members/UserEditModal.tsx", "UserEditModal",
    'BusinessRegistrationModal:updateUser', "用户账号与授权，系统表单"],
  ["src/settings/users/members/PasswordResetModal.tsx", "PasswordResetModal",
    'BusinessRegistrationModal:resetPassword', "账号密码重置，系统表单"],
  ["src/settings/users/roles/RolesPanel.tsx", "RolesPanel",
    'Form:submit', "角色与权限管理，系统表单"],
  ["src/customers/profiles/CustomerEditModal.tsx", "CustomerEditModal",
    'BusinessRegistrationModal:onSubmit', "客户基础字段直连联系方式，扩展字段由 CUSTOMER 的 activeDefs 加载"],
  ["src/customers/shared/PartyMergeDialog.tsx", "PartyMergeDialog",
    'BusinessRegistrationModal:onFinish', "客户和合作方合并确认表单，目标档案实时搜索，合并原因只记审计日志，两项均不属于档案字段"],
]);

// 每条记录只消费一次。组件或局部变量名限定归属，目标限定允许的操作。
function exceptionMap(entries) {
  const byFile = new Map();
  for (const [file, owner, target, reason] of entries) {
    const items = byFile.get(file) ?? [];
    if (![file, owner, target, reason].every(value => typeof value === "string" && value.trim())
      || items.some(item => item.owner === owner && item.target === target)) {
      throw Error("豁免重复或缺少文件、归属、目标、理由：" + file);
    }
    items.push({ owner, target, reason });
    byFile.set(file, items);
  }
  return byFile;
}

export function checkExceptions({ pages, views, sources }, rules, fail) {
  for (const [id, { exception, scope }] of Object.entries(rules)) {
    if (!exception) continue;
    if (exception instanceof Map) {
      for (const file of exception.keys()) {
        if (!(scope === "页面" ? pages : views).includes(file)) fail(id, file, 1, "豁免文件缺失或不在检查范围，请移除");
      }
    } else {
      for (const file of typeof exception === "string" ? [exception] : exception) {
        if (!sources.has(file)) fail("guard-input", file, 1, "缺少 " + id + " 的共享实现，迁移时须同步规则入口");
      }
    }
  }
}

export function checkTargets({ file, report }, id, entries, hits, message) {
  const registered = entries?.get(file) ?? [];
  const unused = new Set(registered);
  for (const { node, target } of hits) {
    if (!registered.length) {
      report(id, node, message);
      continue;
    }
    const owner = ts.findAncestor(node, n => ts.isVariableDeclaration(n) || (ts.isFunctionLike(n) && n.name))?.name.getText();
    const match = [...unused].find(item => item.owner === owner && item.target === target);
    if (match) unused.delete(match);
    else report(id, node, message + "（当前操作未登记或重复，豁免上限 " + registered.length + " 处）");
  }
  for (const item of unused) report(id, null, "豁免片段已失效，请核对 " + item.owner + "（" + item.reason + "）");
}
