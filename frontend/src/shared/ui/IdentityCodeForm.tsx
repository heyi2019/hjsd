import { useId, type FormEventHandler, type ReactNode } from "react";

/** 独立入口的轻量身份验证，保留原生校验、回车提交和表单重置。 */
export function IdentityCodeForm({ onSubmit, pending, label, placeholder, error, submitLabel, buttonClassName, children, footer }: {
  onSubmit: FormEventHandler<HTMLFormElement>;
  pending: boolean;
  label: string;
  placeholder: string;
  error?: string;
  submitLabel: string;
  buttonClassName?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const id = useId();
  return <form onSubmit={onSubmit} autoComplete="off" aria-busy={pending}>
    {children}
    <label htmlFor={id}>{label}</label>
    <input id={id} name="code" autoCapitalize="characters" placeholder={placeholder}
      maxLength={32} required aria-invalid={!!error} aria-describedby={error ? id + "-error" : undefined} />
    {error && <p id={id + "-error"} role="alert">{error}</p>}
    <button type="submit" className={buttonClassName} disabled={pending}>{pending ? "验证中…" : submitLabel}</button>
    {footer}
  </form>;
}
