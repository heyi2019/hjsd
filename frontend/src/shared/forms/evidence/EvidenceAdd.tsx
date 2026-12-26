import { CloudUploadOutlined, PlusOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import "./EvidenceAdd.css";

export function EvidenceAdd() {
  const mobile = useH5Viewport();
  return <span className="fund-proof-add">{mobile ? <><PlusOutlined />添加凭证</> : <><CloudUploadOutlined />上传图片或视频</>}</span>;
}
