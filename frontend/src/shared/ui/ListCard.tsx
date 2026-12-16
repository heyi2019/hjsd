import { Card, type CardProps } from "antd";
import type { ReactNode } from "react";

type ListCardProps = CardProps & {
  headingLevel?: 2 | 3;
  headingLabel?: string;
  titleExtra?: ReactNode;
  h5List?: boolean;
  glass?: boolean;
};

/** 列表卡片共用标题和间距。复合标题可直接传入完整节点。 */
export function ListCard({
  title, headingLevel, headingLabel, titleExtra, className, h5List = false, glass = true, ...props
}: ListCardProps) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  const heading = headingLevel && title != null
    ? <Heading className="ui-card-heading" aria-label={headingLabel}>{title}</Heading>
    : title;
  const classes = [glass && "glass", className, h5List ? "ui-list-card--h5" : "ui-list-card--summary"];
  return <Card {...props} className={classes.filter(Boolean).join(" ")}
    title={titleExtra == null ? heading : <>{heading}{titleExtra}</>} />;
}
