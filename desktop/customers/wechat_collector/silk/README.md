# SILK 解码器构建

开发验证使用 [silk-v3-decoder](https://github.com/kn007/silk-v3-decoder) 的 `507be6bca8ce1fb977a061481f1d79e8c610e309`。在 Mac 上准备该版本的 Git 检出、C 编译器和 make 后，运行：

```sh
sh desktop/customers/wechat_collector/silk/build_macos.sh /path/to/silk-v3-decoder /path/to/decoder
```

脚本校验提交并在临时目录构建，不使用检出目录中未提交的修改，也不修改该目录。输出可传给 `build_macos.sh`。已用该输出重新构建 `outputs/wechat_collector/macos-repro-decoder` 测试包，并使用包内解码器将合成 SILK 转为 24 kHz WAV；旧测试包内解码器与新构建产物尚未做可重复位级核对。

Windows x64 在 MSYS2 MinGW 64 位环境中准备 Git、make、tar 和 x64 GCC/G++，检出相同固定版本后运行：

```sh
sh desktop/customers/wechat_collector/silk/build_windows.sh /path/to/silk-v3-decoder /path/to/decoder.exe
```

脚本要求原生 Windows x64 MinGW 编译器，在临时目录使用固定提交编译，并拒绝覆盖已有输出。生成的 `decoder.exe` 传给上级 `build_windows.ps1`。该流程尚未在 Windows 上构建或验证，不代表可交付。

仓库 MIT 许可及其内含的 Skype SILK SDK 许可分别保存在上级目录。SDK 文本要求二进制分发时保留许可声明，并明确不授予专利许可；本构建记录不构成专利许可或分发许可结论。Windows 构建与运行尚未验证。
