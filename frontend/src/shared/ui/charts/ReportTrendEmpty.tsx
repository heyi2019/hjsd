import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5PeriodTrendEmpty } from "@h5/shared/ui/H5PeriodTrendEmpty";

export function ReportTrendEmpty({ children, label }: { children: string; label?: string }) {
  const mobile = useH5Viewport();
  if (mobile) return <H5PeriodTrendEmpty label={label}>{children}</H5PeriodTrendEmpty>;
  return <p className="muted">{children}</p>;
}
