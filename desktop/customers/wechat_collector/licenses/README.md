# 图片处理组件来源

- V2 图片分段和密钥推导参考 [wechat-exporter](https://github.com/TangGod991021/wechat-exporter)（MIT，检出 `65bfd69cc0754f1244ea97e3f2baf42503609727`）；其声明该推导思路参考 [ChatTrace](https://github.com/qiaodogbear/ChatTrace)（MIT）。两项目的许可文本分别见 `WECHAT_EXPORTER_MIT.txt` 和 `CHATTRACE_MIT.txt`。
- Python 依赖包括 PyAV 19.0.2、Pillow 11.3.0、cryptography 43.0.1，各自许可文本随本目录保存。
- 本次 Mac 测试使用的 PyAV wheel 包含 FFmpeg 及其他动态库。FFmpeg 自报 LGPL 3 or later，wheel 同时包含 x264、x265 等组件；正式向员工分发前，须核实各动态库的具体许可、源码及再分发义务。本开发包不作为许可审查或正式分发完成的证明。
