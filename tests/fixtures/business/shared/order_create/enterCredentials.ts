import { screen } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

// 建单用例一次粘贴预设账号和密码，保留真实的焦点、输入事件及受控字段更新。
export async function enterCredentials(ui: UserEvent, account: string) {
  await ui.click(screen.getByLabelText("游戏账号"));
  await ui.paste(account);
  await ui.click(screen.getByLabelText("账号密码"));
  await ui.paste("secret");
}
