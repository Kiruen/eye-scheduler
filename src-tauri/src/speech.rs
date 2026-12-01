use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc, Mutex,
    },
    time::{Duration, UNIX_EPOCH},
};
use tauri::Manager;

#[derive(Clone, Copy, Default, PartialEq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SystemVoice {
    #[default]
    Yaoyao,
    Huihui,
}

impl SystemVoice {
    unsafe fn select(
        self,
        voice: &windows::Win32::Media::Speech::ISpeechVoice,
    ) -> windows::core::Result<()> {
        use windows::{
            core::BSTR,
            Win32::{
                Media::Speech::{ISpeechObjectToken, SpObjectToken},
                System::Com::*,
            },
        };
        let suffix = match self {
            Self::Yaoyao => "Yaoyao",
            Self::Huihui => "Huihui",
        };
        let token: ISpeechObjectToken =
            CoCreateInstance(&SpObjectToken, None, CLSCTX_INPROC_SERVER)?;
        let path = format!(
            r"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Speech_OneCore\Voices\Tokens\MSTTS_V110_zhCN_{suffix}M"
        );
        token.SetId(&BSTR::from(path), &BSTR::default(), false.into())?;
        voice.putref_Voice(&token)
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechProgress {
    finished: bool,
    position: usize,
}

enum CueRequest {
    Eye(bool, u8, i32, SystemVoice, u64),
    Screen(
        String,
        u8,
        i32,
        SystemVoice,
        u64,
        mpsc::Sender<Result<SpeechProgress, String>>,
    ),
}
static SYSTEM_SPEECH_GENERATION: AtomicU64 = AtomicU64::new(0);

#[tauri::command]
pub fn stop_system_speech() {
    SYSTEM_SPEECH_GENERATION.fetch_add(1, Ordering::AcqRel);
}

fn system_rate(speed: Option<f64>) -> i32 {
    (speed.unwrap_or(1.0).clamp(0.5, 4.0).log2() * 5.0)
        .round()
        .clamp(-10.0, 10.0) as i32
}

fn queue_system_speech(
    text: String,
    volume: u8,
    speed: Option<f64>,
    system_voice: Option<SystemVoice>,
) -> Result<mpsc::Receiver<Result<SpeechProgress, String>>, String> {
    eye_cue_prepare();
    let (done, completion) = mpsc::channel();
    let text = text.chars().take(100).collect::<String>();
    let generation = SYSTEM_SPEECH_GENERATION.load(Ordering::Acquire);
    EYE_CUE_WORKER
        .get()
        .ok_or("Windows SAPI unavailable")?
        .send(CueRequest::Screen(
            text,
            volume,
            system_rate(speed),
            system_voice.unwrap_or_default(),
            generation,
            done,
        ))
        .map_err(|_| "Windows SAPI unavailable".to_string())?;
    Ok(completion)
}

#[tauri::command]
pub async fn speak_system(
    text: String,
    volume: u8,
    speed: Option<f64>,
    system_voice: Option<SystemVoice>,
) -> Result<SpeechProgress, String> {
    if text.trim().is_empty() || volume == 0 {
        return Ok(SpeechProgress {
            finished: true,
            position: text.chars().count(),
        });
    }
    let completion = queue_system_speech(text, volume, speed, system_voice)?;
    tauri::async_runtime::spawn_blocking(move || {
        completion
            .recv()
            .map_err(|_| "Windows SAPI unavailable".to_string())?
    })
    .await
    .map_err(|error| error.to_string())?
}

static EYE_CUE_WORKER: std::sync::OnceLock<mpsc::Sender<CueRequest>> = std::sync::OnceLock::new();
static EYE_CUE_READY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub fn eye_cue_prepare() {
    EYE_CUE_WORKER.get_or_init(|| {
        let (sender, receiver) = mpsc::channel();
        std::thread::spawn(move || system_cue_worker(receiver));
        sender
    });
}

#[tauri::command]
pub fn eye_cue(
    closed: bool,
    mode: String,
    volume: u8,
    speed: Option<f64>,
    system_voice: Option<SystemVoice>,
) -> Result<String, String> {
    if volume == 0 {
        return Ok("已静音".into());
    }
    if !matches!(mode.as_str(), "system" | "native") {
        return Err("未知状态提示方式".into());
    }
    if mode == "system" {
        eye_cue_prepare();
        if EYE_CUE_READY.load(Ordering::Acquire)
            && EYE_CUE_WORKER.get().is_some_and(|worker| {
                worker
                    .send(CueRequest::Eye(
                        closed,
                        volume,
                        system_rate(speed),
                        system_voice.unwrap_or_default(),
                        SYSTEM_SPEECH_GENERATION.load(Ordering::Acquire),
                    ))
                    .is_ok()
            })
        {
            return Ok("Windows 系统 TTS 已提交".into());
        }
    }
    native_eye_tone(closed)?;
    Ok(if mode == "system" {
        "系统中文语音未就绪，已触发原生提示音"
    } else {
        "已触发原生提示音"
    }
    .into())
}

fn system_cue_worker(receiver: mpsc::Receiver<CueRequest>) {
    use windows::{
        core::BSTR,
        Win32::{
            Media::Speech::{
                ISpeechVoice, SVSFDefault, SVSFPurgeBeforeSpeak, SVSFlagsAsync, SpVoice,
            },
            System::Com::*,
        },
    };
    struct Com;
    impl Drop for Com {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }
    unsafe {
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
            return;
        }
        let _com = Com;
        let Ok(voice): windows::core::Result<ISpeechVoice> =
            CoCreateInstance(&SpVoice, None, CLSCTX_INPROC_SERVER)
        else {
            return;
        };
        let token = ["804", "404", "1004"].iter().find_map(|language| {
            voice
                .GetVoices(
                    &BSTR::from(format!("Language={language}")),
                    &BSTR::default(),
                )
                .ok()?
                .Item(0)
                .ok()
        });
        if let Some(token) = &token {
            let _ = voice.putref_Voice(token);
        }
        let default_voice = SystemVoice::default();
        let mut selected = default_voice
            .select(&voice)
            .is_ok()
            .then_some(default_voice);
        if voice.SetVolume(0).is_ok() {
            let _ = voice.Speak(&BSTR::from("就绪"), SVSFDefault);
        }
        EYE_CUE_READY.store(true, Ordering::Release);
        while let Ok(request) = receiver.recv() {
            let (text, volume, rate, requested, cue, generation, completion) = match request {
                CueRequest::Eye(closed, volume, rate, requested, generation) => (
                    if closed { "闭眼了" } else { "睁眼了" }.to_string(),
                    volume,
                    rate,
                    requested,
                    Some(closed),
                    generation,
                    None,
                ),
                CueRequest::Screen(text, volume, rate, requested, generation, done) => {
                    (text, volume, rate, requested, None, generation, Some(done))
                }
            };
            let result: Result<SpeechProgress, String> = (|| {
                let canceled = || SYSTEM_SPEECH_GENERATION.load(Ordering::Acquire) != generation;
                if canceled() {
                    return Ok(SpeechProgress {
                        finished: false,
                        position: 0,
                    });
                }
                if selected != Some(requested) {
                    match requested.select(&voice) {
                        Ok(()) => selected = Some(requested),
                        Err(_) if requested == default_voice => {
                            if let Some(token) = &token {
                                voice
                                    .putref_Voice(token)
                                    .map_err(|error| error.to_string())?;
                            }
                            selected = Some(requested);
                        }
                        Err(error) => return Err(format!("Windows voice unavailable: {error}")),
                    }
                }
                voice
                    .SetVolume(i32::from(volume.min(100)))
                    .map_err(|error| error.to_string())?;
                voice.SetRate(rate).map_err(|error| error.to_string())?;
                voice
                    .Speak(&BSTR::from(text.as_str()), SVSFlagsAsync)
                    .map_err(|error| error.to_string())?;
                while voice
                    .WaitUntilDone(25)
                    .map_err(|error| error.to_string())?
                    .0
                    == 0
                {
                    if canceled() {
                        let position = voice
                            .Status()
                            .ok()
                            .and_then(|status| status.InputWordPosition().ok())
                            .unwrap_or(0)
                            .max(0) as usize;
                        let utf16: Vec<u16> = text.encode_utf16().collect();
                        let end = position.min(utf16.len());
                        let position = String::from_utf16_lossy(&utf16[..end]).chars().count();
                        let _ = voice.Speak(&BSTR::default(), SVSFPurgeBeforeSpeak);
                        return Ok(SpeechProgress {
                            finished: false,
                            position,
                        });
                    }
                }
                Ok(SpeechProgress {
                    finished: true,
                    position: text.chars().count(),
                })
            })();
            if let Some(done) = completion {
                let _ = done.send(result);
            } else if let (Err(_), Some(closed)) = (result, cue) {
                let _ = native_eye_tone(closed);
            }
        }
        EYE_CUE_READY.store(false, Ordering::Release);
    }
}

fn native_eye_tone(closed: bool) -> Result<(), String> {
    use windows::{
        core::PCWSTR,
        Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_MEMORY, SND_NODEFAULT},
    };
    let cue: &[u8] = if closed {
        include_bytes!("eye-closed.wav")
    } else {
        include_bytes!("eye-open.wav")
    };
    if unsafe {
        PlaySoundW(
            PCWSTR(cue.as_ptr().cast()),
            None,
            SND_MEMORY | SND_ASYNC | SND_NODEFAULT,
        )
    }
    .as_bool()
    {
        Ok(())
    } else {
        Err("Windows 原生音频播放失败".into())
    }
}

static SYNTHESIS: Mutex<Option<SpeechWorker>> = Mutex::new(None);
static FILE_SEQUENCE: AtomicU64 = AtomicU64::new(0);
const MAX_CACHED_AUDIO: usize = 256;
const ENGINE: &str = "engine/sherpa-onnx-offline-tts.exe";
const WORKER_SCRIPT: &str = "ocr/tts-worker.py";
const WORKER_EXTENSION: &str = "ocr/tts-deps/sherpa_onnx/lib/_sherpa_onnx.cp311-win_amd64.pyd";
const ENGINE_ARGS: &[&str] = &[
    "--debug=0",
    "--num-threads=2",
    "--kokoro-model=model.int8.onnx",
    "--kokoro-voices=voices.bin",
    "--kokoro-tokens=tokens.txt",
    "--kokoro-lexicon=lexicon-us-en.txt,lexicon-zh.txt",
    "--tts-rule-fsts=phone-zh.fst,date-zh.fst,number-zh.fst",
];
const SYNTHESIS_ASSETS: &[&str] = &[
    ENGINE,
    "engine/onnxruntime.dll",
    "engine/onnxruntime_providers_shared.dll",
    "model/model.int8.onnx",
    "model/voices.bin",
    "model/tokens.txt",
    "model/lexicon-us-en.txt",
    "model/lexicon-zh.txt",
    "model/phone-zh.fst",
    "model/date-zh.fst",
    "model/number-zh.fst",
];

#[tauri::command]
pub async fn synthesize(
    app: tauri::AppHandle,
    voice: u32,
    speed: f32,
    text: String,
    warm_up: Option<bool>,
) -> Result<tauri::ipc::Response, String> {
    if ![3, 4, 5].contains(&voice)
        || !(0.75..=4.0).contains(&speed)
        || text.trim().is_empty()
        || text.chars().count() > 100
        || text.starts_with('-')
    {
        return Err("请使用列表中的角色、有效语速和 1–100 字的试听内容。".into());
    }
    let cache_dir = app.path().app_cache_dir().ok().map(|path| path.join("tts"));
    tauri::async_runtime::spawn_blocking(move || {
        let root = root()?;
        let args = [
            format!("--sid={voice}"),
            format!("--kokoro-length-scale={}", speed.recip()),
        ];
        let pack_revision = pack_revision(&root).ok();
        let cache = cache_dir
            .filter(|_| warm_up != Some(true))
            .zip(pack_revision.as_ref())
            .map(|(dir, revision)| cache_path(&dir, revision, &args, &text));
        if let Some(audio) = cache.as_deref().and_then(read_cached_audio) {
            return Ok(tauri::ipc::Response::new(audio));
        }

        // Requests for the same uncached clip can reuse the first synthesis.
        let mut worker = SYNTHESIS.lock().map_err(|_| "语音合成暂时不可用")?;
        if let Some(audio) = cache.as_deref().and_then(read_cached_audio) {
            return Ok(tauri::ipc::Response::new(audio));
        }

        let audio = pack_revision
            .as_ref()
            .and_then(|revision| worker_audio(&mut worker, &root, revision, voice, speed, &text))
            .map(Ok)
            .unwrap_or_else(|| run_engine(&root, &args, &text))?;
        if let Some(cache) = cache {
            store_audio(&cache, &audio);
        }
        Ok(tauri::ipc::Response::new(audio))
    })
    .await
    .map_err(|error| error.to_string())?
}

fn cache_path(dir: &Path, revision: &str, args: &[String], text: &str) -> PathBuf {
    let mut hash = Sha256::new();
    for part in ENGINE_ARGS
        .iter()
        .copied()
        .chain(args.iter().map(String::as_str))
        .chain([revision, text])
    {
        hash.update((part.len() as u64).to_le_bytes());
        hash.update(part);
    }
    dir.join(format!("{:x}.wav", hash.finalize()))
}

fn pack_revision(root: &Path) -> std::io::Result<String> {
    let mut hash = Sha256::new();
    // Metadata invalidates clips and the resident model after a voice pack update.
    let assets = SYNTHESIS_ASSETS.iter().copied().chain(
        [WORKER_SCRIPT, WORKER_EXTENSION]
            .into_iter()
            .filter(|asset| root.join(asset).is_file()),
    );
    for asset in assets {
        let metadata = fs::metadata(root.join(asset))?;
        hash.update(asset);
        hash.update(metadata.len().to_le_bytes());
        let modified = metadata
            .modified()?
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        hash.update(modified.as_nanos().to_le_bytes());
    }
    Ok(format!("{:x}", hash.finalize()))
}

struct SpeechWorker {
    revision: String,
    child: Child,
    input: ChildStdin,
    responses: mpsc::Receiver<String>,
}

impl SpeechWorker {
    fn start(root: &Path, revision: &str) -> Option<Self> {
        if !root.join(WORKER_SCRIPT).is_file() || !root.join(WORKER_EXTENSION).is_file() {
            return None;
        }
        let mut child = Command::new(root.join("ocr/python.exe"))
            .current_dir(root.join("model"))
            .creation_flags(0x08000000)
            .args(["-X", "utf8"])
            .arg(root.join(WORKER_SCRIPT))
            .args(ENGINE_ARGS)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let input = child.stdin.take().expect("piped worker input");
        let output = child.stdout.take().expect("piped worker output");
        let (sender, responses) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                if sender.send(line).is_err() {
                    break;
                }
            }
        });
        Some(Self {
            revision: revision.into(),
            child,
            input,
            responses,
        })
    }
}

impl Drop for SpeechWorker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn worker_audio(
    worker: &mut Option<SpeechWorker>,
    root: &Path,
    revision: &str,
    voice: u32,
    speed: f32,
    text: &str,
) -> Option<Vec<u8>> {
    let needs_model_load =
        worker.as_ref().map(|process| process.revision.as_str()) != Some(revision);
    if needs_model_load {
        *worker = SpeechWorker::start(root, revision);
    }
    let process = worker.as_mut()?;
    let temp = unique_path(&std::env::temp_dir(), "wav");
    let request = serde_json::json!({ "voice": voice, "speed": speed, "text": text, "file": temp });
    let timeout = Duration::from_secs(if needs_model_load { 120 } else { 60 });
    let reply = writeln!(process.input, "{request}")
        .ok()
        .and_then(|_| process.responses.recv_timeout(timeout).ok());
    let audio = match reply.as_deref() {
        Some("saved") => read_cached_audio(&temp),
        Some("failed") => None,
        _ => {
            *worker = None;
            None
        }
    };
    let _ = fs::remove_file(temp);
    audio
}

fn read_cached_audio(path: &Path) -> Option<Vec<u8>> {
    fs::read(path).ok().filter(|audio| is_wave(audio))
}

fn is_wave(audio: &[u8]) -> bool {
    if audio.len() <= 44 || &audio[..4] != b"RIFF" || &audio[8..12] != b"WAVE" {
        return false;
    }
    let declared_len = u32::from_le_bytes([audio[4], audio[5], audio[6], audio[7]]);
    u64::from(declared_len) + 8 == audio.len() as u64
}

fn run_engine(root: &Path, args: &[String], text: &str) -> Result<Vec<u8>, String> {
    let temp = unique_path(&std::env::temp_dir(), "wav");
    let result = (|| {
        let output = Command::new(root.join(ENGINE))
            .current_dir(root.join("model"))
            .creation_flags(0x08000000)
            .args(ENGINE_ARGS)
            .args(args)
            .arg(format!("--output-filename={}", temp.display()))
            .arg(text)
            .output()
            .map_err(|error| error.to_string())?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr)
                .chars()
                .take(500)
                .collect());
        }
        read_cached_audio(&temp).ok_or_else(|| "语音引擎未生成有效的 WAV 音频。".into())
    })();
    let _ = fs::remove_file(temp);
    result
}

fn unique_path(dir: &Path, extension: &str) -> PathBuf {
    let sequence = FILE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let now = UNIX_EPOCH.elapsed().unwrap_or_default().as_nanos();
    dir.join(format!(
        "eyescheduler-voice-{}-{now}-{sequence}.{extension}",
        std::process::id()
    ))
}

fn store_audio(path: &Path, audio: &[u8]) {
    let Some(dir) = path.parent() else { return };
    if fs::create_dir_all(dir).is_err() {
        return;
    }
    let staging = unique_path(dir, "part");
    let saved = fs::write(&staging, audio).and_then(|_| fs::rename(&staging, path));
    if saved.is_err() {
        let _ = fs::remove_file(staging);
        return;
    }

    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut clips: Vec<_> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension()?.to_str()? != "wav" {
                return None;
            }
            Some((entry.metadata().ok()?.modified().ok()?, path))
        })
        .collect();
    let overflow = clips.len().saturating_sub(MAX_CACHED_AUDIO);
    if overflow > 0 {
        clips.sort_unstable();
        for (_, clip) in clips.into_iter().take(overflow) {
            let _ = fs::remove_file(clip);
        }
    }
}

fn root() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    exe.parent()
        .map(|parent| parent.join("voice-pack"))
        .filter(|path| path.join("model/model.int8.onnx").is_file())
        .ok_or_else(|| "语音模型未安装，请将 voice-pack 放在可执行文件旁。".into())
}

#[cfg(test)]
#[test]
#[ignore = "uses the real Windows audio endpoint and installed Mandarin SAPI voice"]
fn system_screen_audio_interrupts_and_accepts_new_speech() {
    let until = std::time::Instant::now() + Duration::from_secs(8);
    eye_cue_prepare();
    while !EYE_CUE_READY.load(Ordering::Acquire) && std::time::Instant::now() < until {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(EYE_CUE_READY.load(Ordering::Acquire));
    let reading = queue_system_speech(
        "这是一段用于验证急停的测试文字。".repeat(6),
        65,
        Some(1.0),
        Some(SystemVoice::Yaoyao),
    )
    .unwrap();
    std::thread::sleep(Duration::from_millis(500));
    assert!(matches!(reading.try_recv(), Err(mpsc::TryRecvError::Empty)));
    let interrupted = std::time::Instant::now();
    stop_system_speech();
    assert!(
        !reading
            .recv_timeout(Duration::from_millis(500))
            .unwrap()
            .unwrap()
            .finished
    );
    println!(
        "SAPI cancellation acknowledged after {:?}",
        interrupted.elapsed()
    );
    assert!(eye_cue(
        false,
        "system".into(),
        65,
        Some(1.1),
        Some(SystemVoice::Yaoyao)
    )
    .unwrap()
    .contains("已提交"));
    let next = queue_system_speech(
        "后续语音可以正常播放。".into(),
        65,
        Some(1.1),
        Some(SystemVoice::Huihui),
    )
    .unwrap();
    assert!(
        next.recv_timeout(Duration::from_secs(12))
            .unwrap()
            .unwrap()
            .finished
    );
}
