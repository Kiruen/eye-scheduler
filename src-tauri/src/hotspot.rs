use crate::{native, vision_data};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Cursor, Write},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{mpsc, Mutex},
    time::Duration,
};

const MAX_IMAGE_BYTES: usize = 16 * 1024 * 1024;
const MAX_IMAGE_EDGE: u32 = 2048;

#[derive(Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    confidence: f64,
    detect_rotation: bool,
    change_threshold: u8,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            confidence: 0.55,
            detect_rotation: false,
            change_threshold: 24,
        }
    }
}

pub fn probe() -> Result<Value, String> {
    run("hotspot", Settings::default(), None)
}

pub fn fixture() -> Result<Value, String> {
    run("fixture", Settings::default(), None)
}

pub fn run(source: &str, settings: Settings, image: Option<&str>) -> Result<Value, String> {
    if !settings.confidence.is_finite() || !(0.0..=1.0).contains(&settings.confidence) {
        return Err("最低置信度须在 0–1 之间。".into());
    }
    if settings.change_threshold == 0 {
        return Err("帧差阈值须在 1–255 之间。".into());
    }
    match (source, image) {
        ("hotspot", None) => hotspot(&settings),
        ("fixture", None) => {
            let mut result = crate::fixture();
            result["roi"] = json!([29, 17, 67, 38]);
            attach_text(&mut result, &[], &settings);
            Ok(result)
        }
        ("image", Some(encoded)) => {
            let bytes = decode_image(encoded)?;
            let ocr = recognize(&bytes, &settings)?;
            Ok(json!({"text":ocr["text"], "ocr":ocr}))
        }
        _ => Err("OCR 输入不符合所选来源。".into()),
    }
}

fn decode_image(encoded: &str) -> Result<Vec<u8>, String> {
    if encoded.len() > MAX_IMAGE_BYTES.div_ceil(3) * 4 {
        return Err("图像超过 16 MB。".into());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| "图像编码无效。")?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err("图像超过 16 MB。".into());
    }
    let mut decoder = png::Decoder::new(Cursor::new(&bytes));
    let info = decoder
        .read_header_info()
        .map_err(|_| "图像必须使用 PNG 编码。")?;
    if info.width > MAX_IMAGE_EDGE || info.height > MAX_IMAGE_EDGE {
        return Err("OCR 输入的最长边不得超过 2048 像素。".into());
    }
    Ok(bytes)
}

fn hotspot(settings: &Settings) -> Result<Value, String> {
    let first = native::frame()?;
    std::thread::sleep(Duration::from_secs(2));
    let second = native::frame()?;
    let mut result = vision_data(first.clone(), second.clone());
    let w = native::FRAME_W;
    let h = native::FRAME_H;
    let changed: Vec<_> = first
        .iter()
        .zip(&second)
        .map(|(a, b)| a.abs_diff(*b) >= settings.change_threshold)
        .collect();
    result["threshold"] = settings.change_threshold.into();
    result["changedRatio"] =
        (changed.iter().filter(|&&pixel| pixel).count() as f64 / changed.len() as f64).into();
    let mut best = (0, 0, 0);
    for y in (0..=h - 8).step_by(2) {
        for x in (0..=w - 12).step_by(2) {
            let count = (y..y + 8)
                .map(|row| {
                    changed[row * w + x..row * w + x + 12]
                        .iter()
                        .filter(|&&pixel| pixel)
                        .count()
                })
                .sum::<usize>();
            if count > best.0 {
                best = (count, x, y);
            }
        }
    }
    if best.0 < 4 {
        result["note"] =
            "没有足够明显的局部变化。倒计时结束后，请在两秒采样窗口内切换文字内容。".into();
        return Ok(result);
    }
    let region = [
        best.1.saturating_sub(8),
        best.2.saturating_sub(4),
        (best.1 + 28).min(w),
        (best.2 + 15).min(h),
    ];
    result["roi"] = serde_json::json!(region);
    let width = (region[2] - region[0]) * 24;
    let height = (region[3] - region[1]) * 24;
    let gray = native::capture(width, height, region)?;
    let mut pgm = format!("P5\n{width} {height}\n255\n").into_bytes();
    pgm.extend(gray);
    attach_text(&mut result, &pgm, settings);
    Ok(result)
}

fn attach_text(result: &mut Value, image: &[u8], settings: &Settings) {
    match recognize(image, settings) {
        Ok(ocr) => {
            result["text"] = ocr["text"].clone();
            result["ocr"] = ocr;
        }
        Err(error) => result["note"] = error.into(),
    }
}

fn runtime() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let path = exe
        .parent()
        .ok_or("无法定位 OCR 目录")?
        .join("voice-pack/ocr");
    if !path.join("python.exe").is_file() || !path.join("recognize.py").is_file() {
        return Err("OCR 组件未安装，请使用带 voice-pack 的发布目录。".into());
    }
    Ok(path)
}

pub fn status() -> Result<Value, String> {
    Ok(request(json!({"status":true}))
        .unwrap_or_else(|error| json!({"ready":false, "error":error})))
}

fn recognize(image: &[u8], settings: &Settings) -> Result<Value, String> {
    request(json!({
        "confidence": settings.confidence,
        "rotate": settings.detect_rotation,
        "image": STANDARD.encode(image),
    }))
}

static WORKER: Mutex<Option<Worker>> = Mutex::new(None);

struct Worker {
    child: Child,
    input: ChildStdin,
    output: mpsc::Receiver<String>,
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Worker {
    fn start() -> Result<Self, String> {
        let path = runtime()?;
        let mut child = Command::new(path.join("python.exe"))
            .arg(path.join("recognize.py"))
            .arg("--serve")
            .current_dir(path)
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let input = child.stdin.take().expect("piped OCR stdin");
        let stdout = child.stdout.take().expect("piped OCR stdout");
        let (sender, output) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if sender.send(line).is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            child,
            input,
            output,
        })
    }
}

pub fn shutdown() {
    if let Ok(mut worker) = WORKER.try_lock() {
        *worker = None;
    }
}

fn request(body: Value) -> Result<Value, String> {
    let mut slot = WORKER.lock().map_err(|e| e.to_string())?;
    for _ in 0..2 {
        if slot.is_none() {
            *slot = Some(Worker::start()?);
        }
        let worker = slot.as_mut().expect("active OCR worker");
        let reply = writeln!(worker.input, "{body}")
            .ok()
            .and_then(|_| worker.output.recv_timeout(Duration::from_secs(45)).ok())
            .and_then(|line| serde_json::from_str::<Value>(&line).ok());
        if let Some(mut reply) = reply {
            if let Some(error) = reply["error"].as_str() {
                return Err(error.to_owned());
            }
            if let Some(result) = reply.get_mut("result") {
                return Ok(result.take());
            }
        }
        *slot = None;
    }
    Err("OCR 工作进程未返回有效响应。".into())
}
