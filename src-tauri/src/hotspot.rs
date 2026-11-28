use crate::{native, vision_data};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::{Cursor, Write},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Command, Stdio},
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
    let result = runtime().and_then(|path| execute(&path, &["--status"], &[]));
    Ok(result.unwrap_or_else(|error| json!({"ready":false, "error":error})))
}

fn recognize(image: &[u8], settings: &Settings) -> Result<Value, String> {
    let threshold = settings.confidence.to_string();
    let rotation = if settings.detect_rotation {
        "yes"
    } else {
        "no"
    };
    execute(
        &runtime()?,
        &["--confidence", &threshold, "--rotate", rotation],
        image,
    )
}

fn execute(path: &PathBuf, args: &[&str], image: &[u8]) -> Result<Value, String> {
    let mut child = Command::new(path.join("python.exe"))
        .arg(path.join("recognize.py"))
        .args(args)
        .current_dir(path)
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| err.to_string())?;
    let write = child
        .stdin
        .take()
        .ok_or("无法连接 OCR 输入")?
        .write_all(image);
    if let Err(err) = write {
        let _ = child.kill();
        let _ = child.wait();
        return Err(err.to_string());
    }
    let output = child.wait_with_output().map_err(|err| err.to_string())?;
    if !output.status.success() {
        return Err(format!(
            "OCR 执行失败：{}",
            String::from_utf8_lossy(&output.stderr)
                .chars()
                .take(400)
                .collect::<String>()
        ));
    }
    serde_json::from_slice::<Value>(&output.stdout).map_err(|err| err.to_string())
}
