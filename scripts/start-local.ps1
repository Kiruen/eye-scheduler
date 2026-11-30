param([string]$Distribution)

$ErrorActionPreference = 'Stop'
if (!$Distribution) {
    $Distribution = if ((Test-Path (Join-Path $PSScriptRoot 'EyeScheduler-simple.exe')) -or
        (Test-Path (Join-Path $PSScriptRoot 'EyeScheduler-camera.exe')) -or
        (Test-Path (Join-Path $PSScriptRoot 'EyeScheduler-modules.exe')) -or
        (Test-Path (Join-Path $PSScriptRoot 'EyeScheduler-preview.exe'))) {
        $PSScriptRoot
    } else {
        Join-Path (Split-Path -Parent $PSScriptRoot) 'dist'
    }
}
$root = (Resolve-Path -LiteralPath $Distribution).Path
$build = @('EyeScheduler-simple.exe', 'EyeScheduler-camera.exe', 'EyeScheduler-modules.exe', 'EyeScheduler-preview.exe', 'eye-scheduler.exe') |
    ForEach-Object { Get-Item -LiteralPath (Join-Path $root $_) -ErrorAction SilentlyContinue } |
    Sort-Object LastWriteTimeUtc -Descending |
    Select-Object -First 1
if (!$build) { throw '发布目录中缺少 EyeScheduler 可执行文件。' }
$app = $build.FullName

function Read-LocalModels {
    try {
        Invoke-RestMethod 'http://127.0.0.1:11434/api/tags' -TimeoutSec 2
    } catch {
        $null
    }
}

$tags = Read-LocalModels
if (!$tags) {
    $runtime = Join-Path $root 'model-runtime'
    $ollama = Join-Path $runtime 'ollama.exe'
    $models = Join-Path $runtime 'models'
    if (!(Test-Path -LiteralPath $ollama) -or !(Test-Path -LiteralPath $models)) {
        throw '请启动本机 Ollama 并安装 qwen3.5:2b，或将 model-runtime 放到发布目录。'
    }
    $env:OLLAMA_HOST = '127.0.0.1:11434'
    $env:OLLAMA_MODELS = $models
    $server = Start-Process -FilePath $ollama -ArgumentList 'serve' -WorkingDirectory $runtime -WindowStyle Hidden -PassThru
    for ($attempt = 0; $attempt -lt 20 -and !$tags; $attempt++) {
        Start-Sleep -Milliseconds 500
        $tags = Read-LocalModels
        if (!$tags -and $server.HasExited) { break }
    }
}
if (!$tags) { throw '本机 Ollama 启动失败。' }
if ('qwen3.5:2b' -notin $tags.models.name) { throw '本机 Ollama 缺少 qwen3.5:2b。' }

$launch = @{
    FilePath = $app
    WorkingDirectory = $root
    PassThru = $true
    RedirectStandardOutput = (Join-Path $root 'eyescheduler-out.log')
    RedirectStandardError = (Join-Path $root 'eyescheduler-error.log')
}
$process = Start-Process @launch
if ($process.WaitForExit(4000)) {
    throw "EyeScheduler exited with code $($process.ExitCode). See eyescheduler-error.log."
}
