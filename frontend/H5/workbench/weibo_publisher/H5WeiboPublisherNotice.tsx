import { Alert } from "antd";
import { H5DrilldownPage } from "@h5/shared/ui/H5Navigation";

export function H5WeiboPublisherNotice() {
  return <H5DrilldownPage title="微博铺货" parent="/workbench" parentLabel="工作台">
    <Alert type="info" showIcon message="请在电脑端打开微博铺货" description="请在电脑上启动微博助手，进入工作台的「微博铺货」，确认助手已连接后再设置采集计划或确认发布。" />
  </H5DrilldownPage>;
}
