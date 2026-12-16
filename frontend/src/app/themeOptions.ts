import { DesktopOutlined, MoonFilled, MoonOutlined, SunOutlined } from "@ant-design/icons";
import type { ThemeMode } from "../shared/state/theme";

export const themeOptions = [
  { value: "system", label: "跟随系统", shortLabel: "系统", Icon: DesktopOutlined },
  { value: "light", label: "浅色", shortLabel: "浅色", Icon: SunOutlined },
  { value: "dark", label: "深色", shortLabel: "深色", Icon: MoonOutlined },
  { value: "black", label: "科技黑", shortLabel: "科技黑", Icon: MoonFilled },
] satisfies { value: ThemeMode; label: string; shortLabel: string; Icon: typeof DesktopOutlined }[];
