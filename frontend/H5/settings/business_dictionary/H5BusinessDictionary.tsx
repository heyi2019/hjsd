import { useId, type ReactNode } from "react";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { H5SettingsIcon } from "../shared/H5SettingsIcon";
import { H5SettingsIllustration } from "../shared/H5SettingsIllustration";

type DictionaryProps = { intro?: string; custom: boolean; edit: ReactNode; children: ReactNode };

export function H5BusinessDictionary({ intro, custom, edit, children }: DictionaryProps) {
  const title = useId();
  // 仅把内置的两句说明分行排版，用户维护的内容保留原文和换行。
  const description = custom ? intro : intro?.replace("；", "\n").replace(/。$/, "");
  return <div className="business-dictionary ui-stack">
    <section className="h5-dictionary-intro" aria-labelledby={title}>
      <svg className="h5-dictionary-wave" viewBox="0 0 370 34" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 12C83 1 81 44 184 18S270 0 370 8V36H0Z" fill="#badcff" opacity=".65" />
        <path d="M0 25Q63 9 134 27T323 18L370 1V35H0Z" fill="#cae5ff" opacity=".55" />
      </svg>
      <div className="h5-dictionary-head">
        <h2 id={title}>业务分类口径</h2>
        {edit}
      </div>
      {description && <p tabIndex={-1} data-dictionary-entry="intro">{description}</p>}
    </section>
    {children}
  </div>;
}

export function H5DictionaryChapter({ label, children }: { label: string; children: ReactNode }) {
  return <H5Disclosure summary={<>
    <H5SettingsIllustration code={label} />
    {label}
    <H5SettingsIcon name="fold" />
  </>}>
    {children}
  </H5Disclosure>;
}
