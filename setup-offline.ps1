param(
    [string]$Destination = "$(Join-Path $PSScriptRoot 'dist\offline-payload')"
)
$ErrorActionPreference = 'Stop'
$runtimeUrl = 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip'
$modelUrls = @(
    'https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin',
    'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin?download=true'
)
$zip = Join-Path $Destination 'whisper-bin-x64.zip'
$model = Join-Path $Destination 'ggml-small-q5_1.bin'
$releaseDir = Join-Path $Destination 'whisper\Release'
New-Item -ItemType Directory -Path $Destination -Force | Out-Null
if (-not (Test-Path (Join-Path $releaseDir 'whisper-cli.exe'))) {
    Write-Host '正在下载 whisper.cpp Windows CPU 运行包…'
    & curl.exe -fL --retry 3 --connect-timeout 30 --max-time 1800 --silent --show-error --output $zip $runtimeUrl
    if ($LASTEXITCODE -ne 0) { throw 'whisper.cpp 运行包下载失败。' }
    Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $Destination 'whisper') -Force
}
if (-not (Test-Path $model)) {
    $downloaded = $false
    foreach ($url in $modelUrls) {
        try {
            Write-Host "正在下载 Whisper small 模型：$url"
            & curl.exe -fL --retry 3 --connect-timeout 30 --max-time 3600 --silent --show-error --output $model $url
            if ($LASTEXITCODE -eq 0 -and (Get-Item $model).Length -gt 150MB) { $downloaded = $true; break }
        } catch { }
    }
    if (-not $downloaded) { Remove-Item $model -Force -ErrorAction SilentlyContinue; throw 'Whisper small 模型下载失败。' }
}
Remove-Item $zip -Force -ErrorAction SilentlyContinue
Write-Host "离线 Whisper 已准备好：$Destination"
Write-Host '现在可以双击 dist\Podcut.exe 使用本地识别。'
