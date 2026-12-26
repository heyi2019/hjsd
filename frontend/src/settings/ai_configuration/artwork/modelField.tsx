import { HelpHint } from "@/shared/ui";
import { type ReactNode } from "react";

export function modelField(mobile: boolean, label: string, control: ReactNode, help?: string) {
  return <label className={mobile ? "h5-settings-field" : "ai-model-field"}>{help ? <HelpHint label={label} text={label}>{help}</HelpHint> : <span>{label}</span>}{control}</label>;
}
