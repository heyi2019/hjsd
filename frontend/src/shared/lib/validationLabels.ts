/** 校验接口保留原字段路径供程序定位，提示使用末级字段名和明细行号。 */
const fieldLabels = new Map(Object.entries({
  limit: "每页条数", offset: "起始位置", page: "页码", page_size: "每页条数",
  from: "开始日期", to: "结束日期", start: "开始日期", end: "结束日期", date: "日期",
  occurred_on: "业务日期", occurred_at: "业务时间", occurred_from: "开始日期", occurred_to: "结束日期",
  keyword: "关键词", status: "状态", action: "动作", entity_type: "对象类型", entity_id: "对象编号",
  game_account: "游戏账号", game_password: "游戏密码", game_type: "游戏类型", channel: "渠道",
  order_type: "业务类型", order_id: "订单", order_no: "订单号", account_id: "账号",
  customer_id: "客户", counterparty_id: "合作方", pool_id: "资金账户", amount: "金额",
  category: "类别", direction: "收支方向", accounting_attribute: "核算属性", ledger_type: "账簿",
  operator_user_ids: "操作人", refund_amount: "退款金额", principal: "本金", periods: "期数",
  user_id: "用户", username: "用户名", password: "密码", display_name: "显示名称",
  name: "名称", phone: "手机号", wechat: "微信号", note: "备注", reason: "原因",
  role: "角色", permissions: "权限", team_id: "团队", label: "显示名称", code: "编码",
}));

export function validationHint(field: unknown, message: string) {
  const path = typeof field === "string" ? field.split(".") : [];
  const label = fieldLabels.get(path[path.length - 1]);
  const index = path.find(part => /^\d+$/.test(part));
  const title = [index && `第${Number(index) + 1}项`, label].filter(Boolean).join(" · ");
  // 兼容尚未更新的服务端，未知框架提示不显示英文原文或提交值。
  const text = message.replace(/^Value error, /, "");
  const reason = /[一-鿿]/.test(text) ? text
    : text === "Field required" ? "此项必填"
    : text.startsWith("Input should be a valid integer") ? "请输入整数"
    : "请检查填写内容和格式";
  return title ? `${title}：${reason}` : reason;
}
