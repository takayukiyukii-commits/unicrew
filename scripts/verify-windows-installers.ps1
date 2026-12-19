# Windows の配布物2つと、その中に入っている本体の署名を確かめる。
# 先にインストーラー自身を確かめ、署名の無いものは開かない。本体は MSI と NSIS の両方から取り出す
# （Tauri は形式ごとに本体を書き換えて署名し直すので、片方だけでは両方を確かめたことにならない）。
param(
    [Parameter(Mandatory)][string]$Msi,
    [Parameter(Mandatory)][string]$Setup,
    [Parameter(Mandatory)][string]$WorkDir
)
$ErrorActionPreference = 'Stop'
$check = Join-Path $PSScriptRoot 'verify-windows-signature.ps1'
$msiPath = (Resolve-Path -LiteralPath $Msi).Path
$setupPath = (Resolve-Path -LiteralPath $Setup).Path
& $check -FilePath $msiPath
& $check -FilePath $setupPath

# 毎回新しい空の場所に取り出す（前の結果と混ざらない）。
$root = Join-Path $WorkDir ([guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
$msiOut = Join-Path $root 'msi'
$nsisOut = Join-Path $root 'nsis'

$extract = Start-Process msiexec -ArgumentList "/a `"$msiPath`" /qn /norestart TARGETDIR=`"$msiOut`"" -Wait -PassThru
if ($extract.ExitCode -ne 0) { throw "MSI を展開できません $($extract.ExitCode)" }

$sevenZip = Join-Path $env:ProgramFiles '7-Zip\7z.exe'
if (-not (Test-Path -LiteralPath $sevenZip)) { throw "7-Zip が見つかりません $sevenZip" }
# 展開すると同じ名前の項目が上書きされて1つに見えるので、展開する前に中の一覧で本体を数える。
$listing = & $sevenZip l -slt -tNsis $setupPath
if ($LASTEXITCODE -ne 0) { throw "NSIS のインストーラーの中を読めません $LASTEXITCODE" }
$entries = @($listing | Where-Object { $_ -like 'Path = *' } | ForEach-Object { $_.Substring(7) } |
    Where-Object { (Split-Path -Leaf $_) -ieq 'unicrew.exe' })
if ($entries.Count -ne 1) { throw "NSIS の中の本体が1つに決まりません $($entries.Count)" }
& $sevenZip x -y -tNsis "-o$nsisOut" $setupPath | Out-Null
if ($LASTEXITCODE -ne 0) { throw "NSIS のインストーラーを展開できません $LASTEXITCODE" }

foreach ($dir in @($msiOut, $nsisOut)) {
    $app = @(Get-ChildItem -LiteralPath $dir -Recurse -File -Force -Filter 'unicrew.exe')
    if ($app.Count -ne 1) { throw "中の本体が1つに決まりません $dir $($app.Count)" }
    & $check -FilePath $app[0].FullName
}
Write-Output "インストーラー2つと、その中の本体2つの署名を確認しました"
