# wxkit 本地适配

基于 [wxkit](https://github.com/liusheng22/wxkit) MIT 许可源码提交 `ec760f98637835348804d7e13097c86dd74d2718`，许可见上级目录 `WXKIT_LICENSE.txt`。`stable-snapshot.patch` 将稳定性检查限定在源库及 WAL 的实际读取期间；仅在两者读取前后均未变化时解密已捕获的副本。缓存标记仍使用读取时的状态，后续源文件变化会使缓存失效。补丁还将 `messages list` 本地读取上限从 500 提高到 2000，搜索接口上限不变；助手对旧版 500 条上限继续分页，上传 ERP 仍每批最多 500 条。补丁包含合成数据一致性测试。

在安装 Rust 和 Cargo 后，运行 `sh desktop/customers/wechat_collector/wxkit/build.sh /path/to/wxkit-source /path/to/output/wxkit`。脚本核对源码提交，从该提交创建临时副本，应用补丁，执行 `cargo test --locked` 并构建，不修改传入的源码工作区。构建后的 `wxkit` 再传给上级目录的 `build_macos.sh`。若本机代理无效，需先修正测试环境的代理配置。

`official-account.patch` 在存在 `verify_flag` 字段时，结合认证标记识别使用自定义标识的公众号；`wxid_` 普通好友和群聊保留原分类，旧库缺少该字段时保留原行为。该规则依据本机微信 4.2 数据验证，并非所有公众号都能保证识别。

Windows 预备脚本为 `powershell -File desktop/customers/wechat_collector/wxkit/build_windows.ps1 -Source C:\path\wxkit-source -Output C:\path\wxkit.exe`，同样先核对提交并在临时副本测试和构建。脚本和产物尚未在 Windows 设备上验证。

2026-12-11 在隔离构建环境中，61 项单元测试和 44 项 CLI 测试通过，1 项上游测试按其标记跳过；在指定 Mac 微信 4.2.0 环境中，修复版能够取得并校验资源数据库快照，并定位一组授权图片。不能据此保证所有设备、微信构建或持续写入情况下都能成功读取。
