import { Typography } from "antd";

export function CustomerWechatUids({ uids }: { uids?: readonly string[] }) {
  if (!uids?.length) return <Typography.Text type="secondary">暂无可见 UID</Typography.Text>;
  return (
    <div>
      {uids.map((uid) => <div key={uid}><Typography.Text>{uid}</Typography.Text></div>)}
    </div>
  );
}
