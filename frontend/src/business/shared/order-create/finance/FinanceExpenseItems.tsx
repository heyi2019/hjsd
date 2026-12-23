import { ExpenseProofField } from "../../forms/EvidenceImagesField";
import { Form, Input } from "antd";
import { createPortal } from "react-dom";
import { requiredMoneyRules } from "../../../../shared/lib/validators";
import { AdaptiveFormGrid, MoneyInput, PermissionButton } from "../../../../shared/ui";
import "./FinanceExpenseItems.css";

/**
 * 资金明细中的可选支出行。
 *
 * 主资金账户由业务费用卡片负责；这里仅维护 expense_items：金额、备注和本笔支出凭证。
 * 这里不负责业务类型判断，避免费用字段散落在多个表单区块。
 */
export function FinanceExpenseItems({ className, actionHost }: { className?: string; actionHost?: HTMLElement | null }) {
  return (
    <div className={["finance-expense-items", className].filter(Boolean).join(" ")}>
      <Form.List name="expense_items">
        {(fields, { add, remove }) => {
          // 仅移动按钮，仍由同一个 Form.List 维护支出行、校验和草稿。
          const action = (
            <PermissionButton permission="order.create" type="link" onClick={() => add({})}>
              + 增加支出
            </PermissionButton>
          );
          return <AdaptiveFormGrid className="finance-expense-items__list">
            {actionHost ? createPortal(action, actionHost) : <div className="finance-expense-items__action">{action}</div>}
            {fields.map((field) => (
              <div className="finance-expense-items__row" key={field.key}>
                <Form.Item
                  name={[field.name, "amount"]}
                  label="金额"
                  rules={[
                    ...requiredMoneyRules("支出金额", { maxIntegerDigits: 16 }),
                    { validator: (_rule, value) => value !== undefined && value !== null && value !== "" && Number(value) === 0
                      ? Promise.reject(new Error("支出金额必须大于 0")) : Promise.resolve() },
                  ]}
                >
                  <MoneyInput placeholder="金额" />
                </Form.Item>
                <Form.Item name={[field.name, "note"]} label="支出备注">
                  <Input placeholder="可选填" />
                </Form.Item>
                <PermissionButton permission="order.create" type="link" danger onClick={() => remove(field.name)}>
                  删除
                </PermissionButton>
                <ExpenseProofField index={field.name} />
              </div>
            ))}
          </AdaptiveFormGrid>;
        }}
      </Form.List>
    </div>
  );
}
