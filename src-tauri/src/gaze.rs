use serde::{Deserialize, Serialize};
use std::{
    io::{BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    path::PathBuf,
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
    preview_jpeg: Option<String>,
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
            preview_jpeg: None,
        }
    }
}

impl Snapshot {
    fn clear_observation(&mut self) {
        self.eye_state = "unknown".into();
        self.gaze_state = "unknown".into();
        self.current_ms = 0;
        self.confidence = None;
        self.preview_jpeg = None;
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

#[derive(Serialize)]
pub struct CameraDevice {
    index: u8,
    id: String,
    name: String,
}

fn camera_devices() -> windows::core::Result<Vec<CameraDevice>> {
    use windows::{
        core::{w, GUID},
        Win32::{
            Media::DirectShow::ICreateDevEnum,
            System::{
                Com::{
                    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CreateBindCtx,
                    StructuredStorage::IPropertyBag, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
                },
                Variant::{VariantClear, VariantToStringAlloc, VARIANT},
            },
        },
    };
    const DEVICE_ENUM: GUID = GUID::from_u128(0x62be5d10_60eb_11d0_bd3b_00a0c911ce86);
    const VIDEO_INPUT: GUID = GUID::from_u128(0x860bb310_5d01_11d0_bd3b_00a0c911ce86);
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        let result = (|| {
            let device_enum: ICreateDevEnum =
                CoCreateInstance(&DEVICE_ENUM, None, CLSCTX_INPROC_SERVER)?;
            let mut enumerator = None;
            device_enum.CreateClassEnumerator(&VIDEO_INPUT, &mut enumerator, 0)?;
            let Some(enumerator) = enumerator else {
                return Ok(Vec::new());
            };
            let context = CreateBindCtx(0)?;
            let mut devices = Vec::new();
            for index in 0..=u8::MAX {
                let mut item = [None];
                let status = enumerator.Next(&mut item, None);
                status.ok()?;
                let Some(device) = item[0].take() else { break };
                let id = device
                    .GetDisplayName(&context, None)
                    .ok()
                    .and_then(|value| {
                        let id = value.to_string().ok();
                        CoTaskMemFree(Some(value.0.cast()));
                        id
                    })
                    .unwrap_or_else(|| format!("camera-{index}"));
                let name = device
                    .BindToStorage::<_, _, IPropertyBag>(&context, None)
                    .ok()
                    .and_then(|bag| {
                        let mut value = VARIANT::default();
                        let name = bag
                            .Read(w!("FriendlyName"), &mut value, None)
                            .ok()
                            .and_then(|_| VariantToStringAlloc(&value).ok())
                            .and_then(|text| {
                                let name = text.to_string().ok();
                                CoTaskMemFree(Some(text.0.cast()));
                                name
                            });
                        let _ = VariantClear(&mut value);
                        name
                    })
                    .unwrap_or_else(|| format!("摄像头 {}", u16::from(index) + 1));
                devices.push(CameraDevice { index, id, name });
            }
            Ok(devices)
        })();
        CoUninitialize();
        result
    }
}

#[tauri::command]
pub async fn gaze_devices() -> Result<Vec<CameraDevice>, String> {
    tauri::async_runtime::spawn_blocking(|| camera_devices().map_err(|error| error.to_string()))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn gaze_start(
    camera_index: Option<u8>,
    confidence: Option<f32>,
    sample_hz: Option<u8>,
    preview: Option<bool>,
    camera_id: Option<String>,
) -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        start_camera(camera_index, confidence, sample_hz, preview, camera_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn start_camera(
    camera_index: Option<u8>,
    confidence: Option<f32>,
    sample_hz: Option<u8>,
    preview: Option<bool>,
    camera_id: Option<String>,
) -> Result<Snapshot, String> {
    let confidence = confidence.unwrap_or(0.50);
    let sample_hz = sample_hz.unwrap_or(6);
    if !(0.25..=0.95).contains(&confidence) || !(2..=10).contains(&sample_hz) {
        return Err("请输入 0.25–0.95 的置信度阈值和 2–10 Hz 的采样频率。".into());
    }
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

    let mut command = worker_command()?;
    let index = if let Some(id) = camera_id {
        let index = camera_devices()
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|device| device.id == id)
            .ok_or("所选摄像头已断开，请刷新设备列表。")?
            .index;
        command.arg("--directshow-only");
        index
    } else {
        camera_index.unwrap_or_default()
    };
    command
        .arg(index.to_string())
        .arg("--confidence")
        .arg(confidence.to_string())
        .arg("--sample-hz")
        .arg(sample_hz.to_string());
    if preview.unwrap_or(false) {
        command.arg("--preview");
    }
    let mut child = command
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
                if snapshot.preview_jpeg.is_none() {
                    snapshot.preview_jpeg = report.snapshot.preview_jpeg.take();
                }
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

fn pack_path() -> Result<PathBuf, String> {
    std::env::current_exe()
        .map(|exe| exe.with_file_name("gaze-pack"))
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn gaze_check() -> Result<serde_json::Value, String> {
    let root = pack_path()?;
    let missing: Vec<&str> = [
        "python/python.exe",
        "python/deps/cv2/__init__.py",
        "python/deps/mediapipe/__init__.py",
        "python/deps/onnxruntime/__init__.py",
        "gaze-worker.py",
        "eye-state.onnx",
    ]
    .into_iter()
    .filter(|path| !root.join(path).is_file())
    .collect();
    Ok(serde_json::json!({ "installed": missing.is_empty(), "missing": missing }))
}

fn worker_command() -> Result<Command, String> {
    if gaze_check()?["installed"] != true {
        return Err("本地视线运行包缺失。请按 docs/gaze-tracking.md 安装 gaze-pack。".into());
    }
    let root = pack_path()?;
    let mut command = Command::new(root.join("python/python.exe"));
    command
        .current_dir(&root)
        .args(["-I", "-X", "utf8"])
        .arg(root.join("gaze-worker.py"))
        .creation_flags(0x08000000);
    Ok(command)
}

#[tauri::command]
pub async fn gaze_test() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut worker = worker_command()?
            .arg("--test")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| error.to_string())?;
        let started = Instant::now();
        while worker
            .try_wait()
            .map_err(|error| error.to_string())?
            .is_none()
        {
            if started.elapsed() > Duration::from_secs(90) {
                let _ = worker.kill();
                let _ = worker.wait();
                return Err("YOLO 本机测试超时。".into());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let output = worker
            .wait_with_output()
            .map_err(|error| error.to_string())?;
        let result: serde_json::Value = serde_json::from_slice(&output.stdout)
            .map_err(|_| "视线运行包无法加载，请重新安装 gaze-pack。")?;
        if !output.status.success() || result["eyeState"] != "unknown" {
            return Err(result["fatal"]
                .as_str()
                .unwrap_or("YOLO 本机测试失败。")
                .into());
        }
        Ok(result)
    })
    .await
    .map_err(|error| error.to_string())?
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
