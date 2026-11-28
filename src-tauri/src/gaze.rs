use serde::{Deserialize, Serialize};
use std::{
    io::{BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

#[derive(Clone, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Snapshot {
    running: bool,
    eye_state: String,
    gaze_state: String,
    current_ms: u64,
    total_ms: u64,
    confidence: Option<f32>,
    calibrated: bool,
    calibrating: bool,
    error: Option<String>,
}

impl Default for Snapshot {
    fn default() -> Self {
        Self {
            running: false,
            eye_state: "unknown".into(),
            gaze_state: "unknown".into(),
            current_ms: 0,
            total_ms: 0,
            confidence: None,
            calibrated: false,
            calibrating: false,
            error: None,
        }
    }
}

impl Snapshot {
    fn clear_observation(&mut self) {
        self.eye_state = "unknown".into();
        self.gaze_state = "unknown".into();
        self.current_ms = 0;
        self.confidence = None;
    }
}

struct Report {
    snapshot: Snapshot,
    updated: Instant,
}

struct Camera {
    child: Child,
    input: ChildStdin,
    report: Arc<Mutex<Report>>,
}

impl Drop for Camera {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct Tracker {
    camera: Option<Camera>,
    stopped: Option<Snapshot>,
}

static TRACKER: Mutex<Tracker> = Mutex::new(Tracker {
    camera: None,
    stopped: None,
});

#[tauri::command]
pub fn gaze_start(camera_index: Option<u8>) -> Result<Snapshot, String> {
    let mut tracker = TRACKER.lock().map_err(|error| error.to_string())?;
    if let Some(camera) = &mut tracker.camera {
        if camera
            .child
            .try_wait()
            .map_err(|error| error.to_string())?
            .is_none()
        {
            return Ok(read_snapshot(camera));
        }
    }
    tracker.camera = None;

    let root = std::env::current_exe()
        .map_err(|error| error.to_string())?
        .with_file_name("gaze-pack");
    let python = root.join("python/python.exe");
    let script = root.join("gaze-worker.py");
    if !python.is_file() || !script.is_file() || !root.join("eye-state.onnx").is_file() {
        return Err("本地视线运行包缺失。请按 docs/gaze-tracking.md 安装 gaze-pack。".into());
    }

    let mut child = Command::new(python)
        .current_dir(root)
        .args(["-I", "-X", "utf8"])
        .arg(script)
        .arg(camera_index.unwrap_or_default().to_string())
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("视线进程启动失败：{error}"))?;
    let input = child.stdin.take().expect("piped camera input");
    let output = child.stdout.take().expect("piped camera output");
    let snapshot = Snapshot {
        running: true,
        ..Snapshot::default()
    };
    let report = Arc::new(Mutex::new(Report {
        snapshot: snapshot.clone(),
        updated: Instant::now(),
    }));
    let reader_report = Arc::clone(&report);
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else {
                continue;
            };
            let Ok(mut report) = reader_report.lock() else {
                return;
            };
            if let Some(error) = value.get("fatal").and_then(serde_json::Value::as_str) {
                report.snapshot.running = false;
                report.snapshot.error = Some(error.into());
                report.snapshot.clear_observation();
                return;
            }
            if let Ok(mut snapshot) = serde_json::from_value::<Snapshot>(value) {
                snapshot.running = true;
                report.snapshot = snapshot;
                report.updated = Instant::now();
            }
        }
        if let Ok(mut report) = reader_report.lock() {
            report.snapshot.running = false;
            report.snapshot.calibrating = false;
            report.snapshot.clear_observation();
            report.snapshot.error = Some("视线进程已退出。".into());
        }
    });
    tracker.camera = Some(Camera {
        child,
        input,
        report,
    });
    tracker.stopped = None;
    Ok(snapshot)
}

#[tauri::command]
pub fn gaze_snapshot() -> Result<Snapshot, String> {
    let tracker = TRACKER.lock().map_err(|error| error.to_string())?;
    Ok(tracker
        .camera
        .as_ref()
        .map(read_snapshot)
        .or_else(|| tracker.stopped.clone())
        .unwrap_or_default())
}

#[tauri::command]
pub fn gaze_calibrate() -> Result<Snapshot, String> {
    let mut tracker = TRACKER.lock().map_err(|error| error.to_string())?;
    let camera = tracker.camera.as_mut().ok_or("请先启动摄像头。")?;
    writeln!(camera.input, "calibrate").map_err(|error| error.to_string())?;
    let mut report = camera.report.lock().map_err(|error| error.to_string())?;
    report.snapshot.calibrating = true;
    report.snapshot.calibrated = false;
    report.snapshot.clear_observation();
    Ok(report.snapshot.clone())
}

#[tauri::command]
pub fn gaze_stop() -> Result<Snapshot, String> {
    let mut tracker = TRACKER.lock().map_err(|error| error.to_string())?;
    if let Some(camera) = tracker.camera.take() {
        let mut snapshot = read_snapshot(&camera);
        drop(camera);
        snapshot.running = false;
        snapshot.calibrating = false;
        snapshot.error = None;
        snapshot.clear_observation();
        tracker.stopped = Some(snapshot);
    }
    Ok(tracker.stopped.clone().unwrap_or_default())
}

fn read_snapshot(camera: &Camera) -> Snapshot {
    let Ok(report) = camera.report.lock() else {
        return Snapshot {
            error: Some("视线状态不可用。".into()),
            ..Snapshot::default()
        };
    };
    let mut snapshot = report.snapshot.clone();
    if report.updated.elapsed() > Duration::from_secs(2) {
        snapshot.clear_observation();
    }
    snapshot
}
