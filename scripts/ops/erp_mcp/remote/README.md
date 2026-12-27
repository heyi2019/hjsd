# 宜游轩远程 MCP

在支持 Streamable HTTP 和自定义请求头的 MCP 客户端中填写 `https://jr1y.work/mcp`。
选择 Bearer 认证时只粘贴密钥本身。使用自定义请求头时只选下列一种，替换占位符。

```text
Authorization: Bearer <密钥>
X-API-Key: <密钥>
```

服务不接受 URL 参数，不提供 OAuth、传统 SSE 或网页 Cookie 登录。使用无 Origin 的服务端客户端或同源客户端。初始密钥位于部署者 Mac 的 `~/.config/yiyouxuan/remote-mcp/key.txt`，权限 0600。切勿把密钥放在提示词、仓库、日志或链接中。

## 查询

1. 用 `erp_health` 确认 read_only 为 true。
2. 用 `erp_teams` 查团队编号，用 `erp_catalog` 列出数据集，传入 dataset 查看可筛选字段。
3. 用 `erp_query` 查询。例如按实际团队编号替换下例中的 1。

```json
{"dataset":"cashflow","filters":{"team_id":1,"direction":"IN"},"date_field":"occurred_on","start":"2026-12-01","end":"2026-12-31","limit":10,"offset":0}
```

所有客户端共用一把全团队只读密钥。该权限独立于网页登录和员工角色，包含工资、资金与客户名称。只交给可信软件。默认不限定团队。字段以 fields.json 为准，排除密码、令牌、联系方式、私聊正文、文件内容和未筛选的表单快照等。日期范围含首尾，按北京时间。每页最多 50 条，按主键倒序。默认排除 deleted_at 或 voided_at 非空的记录，include_history 可包含这些记录。返回原始记录，库存主档包含已出库记录，流水包含内部划转等业务类型。经营指标须按项目数据字典核算。远程版与上级目录的本机 stdio 版分别运行。

## 部署和恢复

生产基线 1.7.18，数据库 0023。独立目录 /opt/yiyouxuan-mcp，网络 deploy_default。未更改业务表结构或数据。首次安装才运行 provision_reader.py。禁止将 private 目录打包。数据库恢复时须核对 erp_mcp_reader 账号与列授权。新增列不会自动公开，迁移前检查已授权列的依赖。

在本目录用 uv export --frozen --no-emit-project 导出依赖，使用 uv pip install --require-hashes --python-version 3.12 --python-platform x86_64-manylinux_2_28 --only-binary :all: --target lib -r 导出的文件。在生产独立目录使用 docker build --network none --build-arg RUNTIME=heijin-backend:1.7.18 -t yiyouxuan-mcp:1.0.0 . 构建。仅传入私有目录中的数据库口令文件 password 和密钥的 SHA-256 摘要文件 key.sha256。容器用户 65532 需可读。使用 docker compose up -d --no-build --pull never 启动。独立容器不发布主机端口。应用发布须保留 frontend/nginx.conf 的 HTTPS 路由，重建网络后复查服务解析。

紧急停用时在生产独立目录执行 docker compose stop gateway。轮换时在可信本机生成新的随机密钥，仅将其 SHA-256 十六进制摘要传到服务器，权限 0400、属主 65532，原子替换 private/key.sha256，逐一更新客户端。每次请求重新读取摘要，验证旧密钥返回 401。

首次网关备份在 /opt/yiyouxuan-mcp/nginx.before。回滚前比较 nginx.candidate 和当前 /opt/heijin/frontend/nginx.conf。相同时可原位写回备份，否则仅撤销 MCP 路由和限流区。先 docker exec deploy-frontend-1 nginx -t 再 docker exec deploy-frontend-1 nginx -s reload，复查 ERP 健康接口。永久下线另行撤销数据库角色授权。
