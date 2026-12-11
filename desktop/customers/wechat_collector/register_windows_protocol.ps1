# 当前 Windows 用户注册网页唤起协议；无需管理员权限。
$ErrorActionPreference = 'Stop'
$exe = Join-Path $PSScriptRoot '宜游轩微信采集助手.exe'
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw '请把此脚本放在采集助手程序旁边运行' }
$key = 'HKCU:\Software\Classes\yiyouxuan-wechat'
New-Item -Path $key -Force | Out-Null
Set-Item -Path $key -Value 'URL:宜游轩微信采集助手'
New-ItemProperty -Path $key -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
$command = Join-Path $key 'shell\open\command'
New-Item -Path $command -Force | Out-Null
Set-Item -Path $command -Value ('"' + $exe + '" "%1"')
Write-Output '已为当前 Windows 用户注册微信采集助手。'
