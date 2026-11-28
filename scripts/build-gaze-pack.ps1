param([string]$Output = 'dist')
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

$pack = Join-Path $Output 'gaze-pack'
$python = Join-Path $pack 'python'
New-Item -ItemType Directory -Force $python | Out-Null

$model = Join-Path $pack 'eye-state.onnx'
$hash = '2F207282E996A6341F33E1471DE77ABC1D847D47C33CABE4E3A31490E7484D76'
if (!(Test-Path $model) -or (Get-FileHash $model -Algorithm SHA256).Hash -ne $hash) {
    curl.exe -fLsS --retry 2 -o "$model.part" 'https://huggingface.co/MichalMlodawski/open-closed-eye-detection/resolve/27b57f2/model.onnx'
    if ($LASTEXITCODE -ne 0) { throw '下载眼睛状态模型失败。' }
    if ((Get-FileHash "$model.part" -Algorithm SHA256).Hash -ne $hash) { throw '眼睛状态模型校验失败。' }
    Move-Item -LiteralPath "$model.part" -Destination $model -Force
}

if (!(Test-Path (Join-Path $python 'python.exe'))) {
    $archive = Join-Path $env:TEMP "eyescheduler-gaze-python-$PID.zip"
    try {
        curl.exe -fLsS --retry 2 -o $archive 'https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip'
        if ($LASTEXITCODE -ne 0) { throw '下载 Python 运行时失败。' }
        Expand-Archive -LiteralPath $archive -DestinationPath $python -Force
    } finally {
        if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive }
    }
}
@('python311.zip', '.', 'deps') | Set-Content (Join-Path $python 'python311._pth') -Encoding ascii

$runtime = Join-Path $python 'python.exe'
& $runtime -c 'import cv2, mediapipe, onnxruntime' 2>$null
if ($LASTEXITCODE -ne 0) {
    py -3.11 -m pip install --target (Join-Path $python 'deps') --upgrade numpy==1.26.4 opencv-contrib-python==4.11.0.86 mediapipe==0.10.21 jax==0.4.38 jaxlib==0.4.38 onnxruntime==1.32.0
    if ($LASTEXITCODE -ne 0) { throw '安装视线追踪依赖失败，需要 Windows x64 Python 3.11。' }
    & $runtime -c 'import cv2, mediapipe, onnxruntime'
    if ($LASTEXITCODE -ne 0) { throw '无法加载视线追踪依赖。' }
}
Copy-Item -LiteralPath 'scripts/gaze-worker.py' -Destination (Join-Path $pack 'gaze-worker.py') -Force
