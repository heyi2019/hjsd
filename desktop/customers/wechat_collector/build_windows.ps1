param([Parameter(Mandatory=$true)][string]$WxkitBinary, [Parameter(Mandatory=$true)][string]$DecoderBinary, [switch]$StageWebDownload)
$ErrorActionPreference = 'Stop'
$env:PYTHONUTF8 = '1'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$WxkitBinary = (Resolve-Path $WxkitBinary).Path
$DecoderBinary = (Resolve-Path $DecoderBinary).Path
if ([System.IO.Path]::GetFileName($DecoderBinary) -ne 'decoder.exe') { throw '解码器文件名必须为 decoder.exe' }
if ([System.IO.Path]::GetFileName($WxkitBinary) -ne 'wxkit.exe') { throw 'wxkit 文件名必须为 wxkit.exe' }
python -c "import platform, struct, sys; sys.exit(0 if platform.system() == 'Windows' and platform.machine().lower() in ('amd64', 'x86_64') and struct.calcsize('P') == 8 else 1)"
if ($LASTEXITCODE -ne 0) { throw '需要 Windows x64 和 64 位 Python 才能生成此版本' }
python (Join-Path $PSScriptRoot 'distribution/check_windows_binaries.py') $WxkitBinary $DecoderBinary
if ($LASTEXITCODE -ne 0) { throw 'Windows 组件架构检查失败' }
python (Join-Path $PSScriptRoot 'distribution/check_build_dependencies.py')
if ($LASTEXITCODE -ne 0) { throw '构建依赖检查失败' }
$DistDir = Join-Path $Root 'outputs/wechat_collector/windows'
$Guide = Join-Path $PSScriptRoot '员工使用说明.md'
python -m PyInstaller --noconfirm --clean --onedir --windowed --name '宜游轩微信采集助手' --paths $Root --add-binary "${WxkitBinary};." --add-binary "${DecoderBinary};." --add-data "$(Join-Path $PSScriptRoot 'SILK_SDK_LICENSE.txt');." --add-data "$(Join-Path $PSScriptRoot 'SILK_DECODER_LICENSE.txt');." --add-data "$(Join-Path $PSScriptRoot 'WXKIT_LICENSE.txt');." --add-data "$(Join-Path $PSScriptRoot 'licenses');licenses" --add-data "${Guide};." --distpath $DistDir --workpath (Join-Path $env:TEMP 'heijin-wechat-build') --specpath $env:TEMP (Join-Path $PSScriptRoot 'app.py')
if ($LASTEXITCODE -ne 0) { throw '构建失败' }
Copy-Item -LiteralPath $Guide -Destination (Join-Path $DistDir '员工使用说明.md')
$CollectorDir = Join-Path $DistDir '宜游轩微信采集助手'
Copy-Item -LiteralPath $Guide -Destination (Join-Path $CollectorDir '员工使用说明.md')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'register_windows_protocol.ps1') -Destination (Join-Path $CollectorDir '注册网页打开助手.ps1')
$MakeNsis = Join-Path ${env:ProgramFiles(x86)} 'NSIS/makensis.exe'
if (-not (Test-Path -LiteralPath $MakeNsis)) { throw '需要安装 NSIS 才能生成压缩安装程序' }
$Installer = Join-Path $DistDir '宜游轩微信采集助手-安装程序.exe'
& $MakeNsis /INPUTCHARSET UTF8 "/DSOURCE=$CollectorDir" "/DOUTPUT=$Installer" (Join-Path $PSScriptRoot 'windows_installer.nsi')
if ($LASTEXITCODE -ne 0) { throw '安装程序构建失败' }

# 将程序、协议注册脚本和员工说明作为同一交付包；不引用构建机上的私有数据。
$PackageName = '宜游轩微信采集助手-Windows测试包'
$Archive = Join-Path $DistDir ($PackageName + '.zip')
$Staging = Join-Path $env:TEMP ('heijin-wechat-delivery-' + [guid]::NewGuid().ToString('N'))
try {
    $PackageDir = Join-Path $Staging $PackageName
    New-Item -ItemType Directory -Path $PackageDir -Force | Out-Null
    Copy-Item -LiteralPath $Installer -Destination $PackageDir
    Copy-Item -LiteralPath (Join-Path $DistDir '员工使用说明.md') -Destination $PackageDir
    $CollectorVersion = python -c "import runpy, sys; print(runpy.run_path(sys.argv[1])['COLLECTOR_VERSION'])" (Join-Path $PSScriptRoot 'version.py')
    if ($LASTEXITCODE -ne 0) { throw '读取采集助手版本失败' }
    Set-Content -LiteralPath (Join-Path $PackageDir '版本号.txt') -Value $CollectorVersion -Encoding ascii
    Compress-Archive -LiteralPath $PackageDir -DestinationPath $Archive -Force
    $Hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $Archive).Hash.ToLowerInvariant()
    Set-Content -LiteralPath ($Archive + '.sha256') -Value ($Hash + '  ' + [System.IO.Path]::GetFileName($Archive)) -Encoding ascii
    if ($StageWebDownload) {
        $Downloads = Join-Path $Root 'frontend/public/downloads'
        New-Item -ItemType Directory -Path $Downloads -Force | Out-Null
        Copy-Item -LiteralPath $Archive -Destination (Join-Path $Downloads 'yiyouxuan-wechat-collector-windows-x64.zip') -Force
        $ManifestPath = Join-Path $Downloads 'manifest.json'
        $Existing = if (Test-Path -LiteralPath $ManifestPath) { Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json } else { $null }
        $Manifest = [ordered]@{ macos_arm64 = (Test-Path -LiteralPath (Join-Path $Downloads 'yiyouxuan-wechat-collector-macos-arm64.tar.xz')); windows_x64 = $true }
        if ($Existing -and $Existing.macos_arm64_version) { $Manifest.macos_arm64_version = $Existing.macos_arm64_version }
        $Manifest.windows_x64_version = $CollectorVersion
        $ManifestJson = $Manifest | ConvertTo-Json
        [System.IO.File]::WriteAllText((Join-Path $Downloads 'manifest.json'), $ManifestJson, (New-Object System.Text.UTF8Encoding $false))
    }
} finally {
    if (Test-Path -LiteralPath $Staging) { Remove-Item -LiteralPath $Staging -Recurse -Force }
}
Write-Host "Windows 测试包：$Archive"
