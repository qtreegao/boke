param(
    [string]$OutputName = 'Podcut.exe'
)
$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) {
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
}
if (-not (Test-Path -LiteralPath $compiler)) {
    throw '找不到 Windows .NET Framework C# 编译器。请启用 .NET Framework 4.x 开发工具。'
}
$OutputName = [System.IO.Path]::GetFileName($OutputName)
if ([string]::IsNullOrWhiteSpace($OutputName) -or -not $OutputName.EndsWith('.exe', [System.StringComparison]::OrdinalIgnoreCase)) {
    throw '输出文件名必须是 .exe 文件名。'
}
$output = Join-Path (Join-Path $PSScriptRoot 'dist') $OutputName
New-Item -ItemType Directory -Path (Split-Path -Parent $output) -Force | Out-Null
& $compiler /nologo /target:winexe "/out:$output" /r:System.Windows.Forms.dll /r:System.Drawing.dll `
    "/resource:$(Join-Path $PSScriptRoot 'src\index.html'),Podcut.index.html" `
    "/resource:$(Join-Path $PSScriptRoot 'src\styles.css'),Podcut.styles.css" `
    "/resource:$(Join-Path $PSScriptRoot 'src\app.js'),Podcut.app.js" `
    (Join-Path $PSScriptRoot 'src\Host.cs')
if ($LASTEXITCODE -ne 0) { throw "编译失败，退出码 $LASTEXITCODE" }
Write-Host "已生成：$output"
