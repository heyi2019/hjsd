param(
    [Parameter(Mandatory=$true)][string]$Source,
    [Parameter(Mandatory=$true)][string]$Output
)
$ErrorActionPreference = 'Stop'
$Expected = 'ec760f98637835348804d7e13097c86dd74d2718'
$Source = (Resolve-Path $Source).Path
$Output = [System.IO.Path]::GetFullPath($Output)
if (Test-Path -LiteralPath $Output) { throw '输出文件已存在，请选择新的输出路径' }
$Commit = (& git -C $Source rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $Commit -ne $Expected) { throw 'wxkit 源码版本不匹配' }
$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ('heijin-wxkit-' + [guid]::NewGuid().ToString('N'))
$Archive = Join-Path $TempDir 'source.tar'
$Pushed = $false
$PreviousTarget = $env:CARGO_TARGET_DIR
New-Item -ItemType Directory -Path $TempDir | Out-Null
try {
    & git -C $Source archive --format=tar "--output=$Archive" $Expected
    if ($LASTEXITCODE -ne 0) { throw '导出 wxkit 源码失败' }
    & tar -xf $Archive -C $TempDir
    if ($LASTEXITCODE -ne 0) { throw '解压 wxkit 源码失败' }
    $Patch = Join-Path $PSScriptRoot 'stable-snapshot.patch'
    & git -C $TempDir apply --check $Patch
    if ($LASTEXITCODE -ne 0) { throw 'wxkit 补丁检查失败' }
    & git -C $TempDir apply $Patch
    if ($LASTEXITCODE -ne 0) { throw 'wxkit 补丁应用失败' }
    $OfficialPatch = Join-Path $PSScriptRoot 'official-account.patch'
    & git -C $TempDir apply --check $OfficialPatch
    if ($LASTEXITCODE -ne 0) { throw 'wxkit 公众号补丁检查失败' }
    & git -C $TempDir apply $OfficialPatch
    if ($LASTEXITCODE -ne 0) { throw 'wxkit 公众号补丁应用失败' }
    $env:CARGO_TARGET_DIR = Join-Path $TempDir 'target'
    Push-Location $TempDir
    $Pushed = $true
    & cargo test --locked
    if ($LASTEXITCODE -ne 0) { throw 'wxkit 测试失败' }
    & cargo build --release --locked
    if ($LASTEXITCODE -ne 0) { throw 'wxkit 构建失败' }
    $Parent = Split-Path -Parent $Output
    if (-not (Test-Path -LiteralPath $Parent)) { New-Item -ItemType Directory -Path $Parent -Force | Out-Null }
    Copy-Item -LiteralPath (Join-Path $env:CARGO_TARGET_DIR 'release/wxkit.exe') -Destination $Output
} finally {
    if ($Pushed) { Pop-Location }
    $env:CARGO_TARGET_DIR = $PreviousTarget
    Remove-Item -LiteralPath $TempDir -Recurse -Force
}
