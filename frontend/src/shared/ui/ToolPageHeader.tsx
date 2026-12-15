import { ArrowLeftOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5PageHeader } from "@h5/shared/ui/H5Navigation";
import { Link } from "react-router-dom";
import "./ToolPageHeader.css";

type Props = { title: string; parent: string; parentLabel: string };

export function ToolPageHeader({ title, parent, parentLabel }: Props) {
  if (useH5Viewport()) return <H5PageHeader title={title} parent={parent} parentLabel={parentLabel} />;
  return <Link className="ui-tool-page-back" to={parent}><ArrowLeftOutlined aria-hidden />返回{parentLabel}</Link>;
}
