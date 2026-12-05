import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

/** 只点日期，不点日历确定；返回预期提交的本地时间（到分钟）。 */
export async function selectDifferentDay(label: string) {
  const input = screen.getByLabelText<HTMLInputElement>(label);
  const [date, time] = input.value.split(" ");
  const target = date.slice(0, 8) + (date.endsWith("-06") ? "07" : "06");
  await userEvent.click(input);
  await userEvent.click(await screen.findByTitle(target));
  return target + "T" + time;
}
