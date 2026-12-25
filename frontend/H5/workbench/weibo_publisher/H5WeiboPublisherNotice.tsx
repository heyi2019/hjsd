import { Alert } from "antd";
import { H5DrilldownPage } from "@h5/shared/ui/H5Navigation";

export function H5WeiboPublisherNotice() {
  return <H5DrilldownPage title="微博铺货" parent="/workbench" parentLabel="工作台">
    <Alert type="info" showIcon message="请在电脑端打开微博铺货" description="商品采集和微博发布需要在电脑端连接浏览器扩展。" />
  </H5DrilldownPage>;
}
