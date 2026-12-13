Unicode true
Name "宜游轩 ERP · 微信助手（测试版）"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\宜游轩\微信采集助手"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ShowInstDetails nevershow
Page instfiles
UninstPage instfiles

Section
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File /r "${SOURCE}\*"
  WriteUninstaller "$INSTDIR\卸载微信采集助手.exe"
  StrCmp $INSTDIR "$LOCALAPPDATA\宜游轩\微信采集助手" 0 done
  CreateDirectory "$SMPROGRAMS\宜游轩"
  CreateShortcut "$SMPROGRAMS\宜游轩\微信采集助手.lnk" "$INSTDIR\宜游轩微信采集助手.exe"
  IfSilent done
  ExecShell "open" "$INSTDIR\宜游轩微信采集助手.exe"
  done:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$SMPROGRAMS\宜游轩\微信采集助手.lnk"
  RMDir "$SMPROGRAMS\宜游轩"
  ReadRegStr $0 HKCU "Software\Classes\yiyouxuan-wechat\shell\open\command" ""
  StrCmp $0 '$\"$INSTDIR\宜游轩微信采集助手.exe$\" $\"%1$\"' 0 keep_protocol
  DeleteRegKey HKCU "Software\Classes\yiyouxuan-wechat"
  keep_protocol:
  Delete "$INSTDIR\宜游轩微信采集助手.exe"
  Delete "$INSTDIR\员工使用说明.md"
  Delete "$INSTDIR\注册网页打开助手.ps1"
  Delete "$INSTDIR\卸载微信采集助手.exe"
  RMDir /r "$INSTDIR\_internal"
  RMDir "$INSTDIR"
SectionEnd
