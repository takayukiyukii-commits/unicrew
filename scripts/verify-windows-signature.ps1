# 既に署名された本体とインストーラーの両方を、同じ発行元・時刻の条件で確かめる。
param([Parameter(Mandatory)][string]$FilePath)
$ErrorActionPreference = 'Stop'
$signature = Get-AuthenticodeSignature -LiteralPath $FilePath
if ($signature.Status -ne 'Valid' -or $null -eq $signature.SignerCertificate) {
    throw "有効な署名がありません $FilePath"
}
$name = $signature.SignerCertificate.GetNameInfo(
    [System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false
)
if ($name -cne 'ZUBOLAND株式会社' -or $null -eq $signature.TimeStamperCertificate) {
    throw "署名の発行先またはタイムスタンプを確認できません $FilePath"
}
Write-Output "署名とタイムスタンプを確認しました $FilePath"
