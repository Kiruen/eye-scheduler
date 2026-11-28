use std::{fs, os::windows::process::CommandExt, path::PathBuf, process::Command, sync::Mutex};

static SYNTHESIS: Mutex<()> = Mutex::new(());

#[tauri::command]
pub async fn synthesize(
    voice: u32,
    speed: f32,
    text: String,
) -> Result<tauri::ipc::Response, String> {
    if ![3, 4, 5].contains(&voice)
        || !(0.75..=1.25).contains(&speed)
        || text.trim().is_empty()
        || text.chars().count() > 100
        || text.starts_with('-')
    {
        return Err("请使用列表中的角色、有效语速和 1–100 字的试听内容。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = SYNTHESIS.try_lock().map_err(|_| "上一条语音仍在合成")?;
        let root = root()?;
        let model = root.join("model");
        let temp =
            std::env::temp_dir().join(format!("eyescheduler-voice-{}.wav", std::process::id()));
        let output = Command::new(root.join("engine/sherpa-onnx-offline-tts.exe"))
            .current_dir(&model)
            .creation_flags(0x08000000)
            .args([
                "--debug=0",
                "--num-threads=2",
                "--kokoro-model=model.int8.onnx",
                "--kokoro-voices=voices.bin",
                "--kokoro-tokens=tokens.txt",
                "--kokoro-data-dir=espeak-ng-data",
                "--kokoro-dict-dir=dict",
                "--kokoro-lexicon=lexicon-us-en.txt,lexicon-zh.txt",
                "--tts-rule-fsts=phone-zh.fst,date-zh.fst,number-zh.fst",
            ])
            .arg(format!("--sid={voice}"))
            .arg(format!("--kokoro-length-scale={}", speed.recip()))
            .arg(format!("--output-filename={}", temp.display()))
            .arg(text)
            .output()
            .map_err(|error| error.to_string())?;
        let result = if output.status.success() {
            fs::read(&temp)
                .map(tauri::ipc::Response::new)
                .map_err(|error| error.to_string())
        } else {
            Err(String::from_utf8_lossy(&output.stderr)
                .chars()
                .take(500)
                .collect())
        };
        let _ = fs::remove_file(temp);
        result
    })
    .await
    .map_err(|error| error.to_string())?
}

fn root() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    exe.parent()
        .map(|parent| parent.join("voice-pack"))
        .filter(|path| path.join("model/model.int8.onnx").is_file())
        .ok_or_else(|| "语音模型未安装，请将 voice-pack 放在可执行文件旁。".into())
}
