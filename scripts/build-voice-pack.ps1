param([string]$Output = 'dist')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$cache = Join-Path $root '.local-tts'
New-Item -ItemType Directory -Force $cache | Out-Null
function Expand-Release($Name, $Uri, $Directory) {
    if (Test-Path $Directory) { return }
    $file = Join-Path $cache $Name
    if (!(Test-Path $file)) {
        curl.exe -fLsS --retry 2 -o "$file.part" $Uri
        if ($LASTEXITCODE) { throw "下载失败 $Name" }
        Move-Item -LiteralPath "$file.part" -Destination $file
    }
    if ($Name.EndsWith('.zip')) { Expand-Archive $file $Directory -Force }
    else {
        tar.exe -xf $file -C $cache
        if ($LASTEXITCODE) { throw "解压失败 $Name" }
    }
}
$model = Join-Path $cache 'kokoro-int8-multi-lang-v1_1'
$engine = Join-Path $cache 'sherpa-onnx-v2.0.3-win-x64-shared-MD-Release'
$python = Join-Path $cache 'python'
$deps = Join-Path $cache 'ocr-deps'
$ttsDeps = Join-Path $cache 'tts-deps'
Expand-Release 'model.tar.bz2' 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-multi-lang-v1_1.tar.bz2' $model
Expand-Release 'engine.tar.bz2' 'https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.3/sherpa-onnx-v2.0.3-win-x64-shared-MD-Release.tar.bz2' $engine
Expand-Release 'python.zip' 'https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip' $python
if (!(Test-Path (Join-Path $deps 'rapidocr'))) {
    py -3.11 -m pip install --target $deps rapidocr==3.10.0 onnxruntime==1.32.0
    if ($LASTEXITCODE) { throw '安装 OCR 依赖失败，需要 Windows x64 Python 3.11。' }
}
if (!(Test-Path (Join-Path $ttsDeps 'sherpa_onnx/lib/_sherpa_onnx.cp311-win_amd64.pyd'))) {
    py -3.11 -m pip install --target $ttsDeps --no-deps sherpa-onnx==2.0.3
    if ($LASTEXITCODE) { throw '安装语音运行时失败，需要 Windows x64 Python 3.11。' }
}
$voice = Join-Path $Output 'voice-pack'
New-Item -ItemType Directory -Force "$voice/model","$voice/engine","$voice/ocr/deps","$voice/ocr/tts-deps" | Out-Null
Copy-Item -Path "$model/*" -Destination "$voice/model" -Recurse -Force
Copy-Item -Path "$engine/bin/sherpa-onnx-offline-tts.exe","$engine/bin/*.dll" -Destination "$voice/engine" -Force
Copy-Item -Path "$engine/LICENSE*" -Destination "$voice/engine" -Force -ErrorAction SilentlyContinue
Copy-Item -Path "$python/*" -Destination "$voice/ocr" -Recurse -Force
Copy-Item -Path "$deps/*" -Destination "$voice/ocr/deps" -Recurse -Force
Copy-Item -Path "$ttsDeps/sherpa_onnx*" -Destination "$voice/ocr/tts-deps" -Recurse -Force
Copy-Item scripts/recognize.py "$voice/ocr/recognize.py" -Force
Copy-Item scripts/tts-worker.py "$voice/ocr/tts-worker.py" -Force
@('python311.zip','.','deps','tts-deps') | Set-Content "$voice/ocr/python311._pth" -Encoding ascii
& "$voice/ocr/python.exe" "$voice/ocr/recognize.py" --install-models
if ($LASTEXITCODE) { throw '准备 OCR 模型失败。' }
