use crate::{native, vision_data};
use serde_json::Value;
use std::{
    io::Write,
    os::windows::process::CommandExt,
    process::{Command, Stdio},
    time::Duration,
};

pub fn probe() -> Result<Value, String> {
    let first = native::frame()?;
    std::thread::sleep(Duration::from_secs(2));
    let second = native::frame()?;
    let mut result = vision_data(first.clone(), second.clone());
    let w = native::FRAME_W;
    let h = native::FRAME_H;
    let changed: Vec<_> = first
        .iter()
        .zip(&second)
        .map(|(a, b)| a.abs_diff(*b) >= 24)
        .collect();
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
    attach_text(&mut result, &pgm);
    Ok(result)
}

pub fn fixture() -> Result<Value, String> {
    let mut result = crate::fixture();
    result["roi"] = serde_json::json!([29, 17, 67, 38]);
    attach_text(&mut result, &[]);
    Ok(result)
}

fn attach_text(result: &mut Value, pgm: &[u8]) {
    match recognize(pgm) {
        Ok(ocr) => {
            result["text"] = ocr["text"].clone();
            result["ocr"] = ocr;
        }
        Err(error) => result["note"] = error.into(),
    }
}

fn recognize(pgm: &[u8]) -> Result<Value, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let path = exe
        .parent()
        .ok_or("无法定位 OCR 目录")?
        .join("voice-pack/ocr");
    let python = path.join("python.exe");
    if !python.is_file() {
        return Err("OCR 组件未安装，请使用带 voice-pack 的发布目录。".into());
    }
    let mut child = Command::new(python)
        .arg(path.join("recognize.py"))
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
        .write_all(pgm);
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
