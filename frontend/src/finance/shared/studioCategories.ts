type Category = { value: string; label: string };

/** 行展示按方向查字典。筛选接口只接受编码，同码的名称合并为一个选项。 */
export function studioCategories(expenses: readonly Category[], incomes: readonly Category[], includeCapital = true) {
  const expense = new Map(expenses.map(item => [item.value, item.label]));
  const income = new Map(incomes.map(item => [item.value, item.label]));
  if (includeCapital) {
    expense.set("利润提取", "利润提取");
    income.set("投资款", "投资款");
  } else {
    expense.delete("利润提取");
    income.delete("投资款");
  }
  const options = Array.from(new Set([...expense.keys(), ...income.keys()]), value => ({
    value,
    label: [...new Set([expense.get(value), income.get(value)].filter(Boolean))].join(" / "),
  }));
  return {
    options,
    label(value: string, direction: string) {
      return (direction === "IN" ? income : expense).get(value);
    },
  };
}
