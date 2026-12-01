#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod codex;
mod desktop;
mod engine;
mod gaze;
mod graphics;
mod hotspot;
mod input_events;
mod jev;
mod local_model;
mod native;
mod simple_capture;
mod speech;
mod uia_events;
mod wgc;

use engine::{Engine, Phase};
use serde_json::{json, Value};
use std::{
    sync::{
        mpsc::{self, Sender},
        Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};

enum Signal {
    Demo(bool),
    Scenario(String, Instant),
    Arm,
    Wake(Instant),
    Window(native::WindowEvent),
    Hooks(Value),
    UiaEvent(Value, Instant),
    UiaHooks(Value),
    InputHooks(Value),
}

struct Shared {
    tx: Sender<Signal>,
    latest: Mutex<Value>,
    uia: Sender<bool>,
}

fn send(state: &Shared, signal: Signal) -> Result<(), String> {
    state.tx.send(signal).map_err(|error| error.to_string())
}

#[tauri::command]
fn mode(state: State<Shared>, demo: bool) -> Result<(), String> {
    send(&state, Signal::Demo(demo))
}

#[tauri::command]
fn scenario(state: State<Shared>, id: String) -> Result<(), String> {
    send(&state, Signal::Scenario(id, Instant::now()))
}

#[tauri::command]
fn replay(state: State<Shared>, line: String) -> Result<String, String> {
    let Some(signal) = engine::codex_signal(&line)? else {
        return Ok("事件未纳入调度".into());
    };
    send(&state, Signal::Scenario(signal.into(), Instant::now()))?;
    Ok(signal.into())
}

#[tauri::command]
fn wake(state: State<Shared>) -> Result<(), String> {
    send(&state, Signal::Wake(Instant::now()))
}

#[tauri::command]
fn windows_listen(enabled: bool) -> Result<(), String> {
    native::set_events(enabled)
}

#[tauri::command]
fn uia_listen(state: State<Shared>, enabled: bool) -> Result<(), String> {
    state.uia.send(enabled).map_err(|error| error.to_string())
}

#[tauri::command]
fn snapshot(state: State<Shared>) -> Value {
    state.latest.lock().unwrap().clone()
}

#[tauri::command]
fn pin_dashboard(window: tauri::WebviewWindow, pinned: bool) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("只能调整主面板的置顶状态".into());
    }
    window
        .set_always_on_top(pinned)
        .map_err(|error| error.to_string())?;
    window.is_always_on_top().map_err(|error| error.to_string())
}

#[tauri::command]
async fn probe(app: AppHandle, api: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let start = Instant::now();
        let data = match api.as_str() {
            "foreground" => native::foreground()?,
            "windows" => desktop::windows()?,
            "semantics" => desktop::semantics()?,
            "self_uia" => desktop::self_controls()?,
            "self_input" => input_events::self_input()?,
            "key_state" => input_events::key_state(),
            "bitblt" => native::gdi_probe(false)?,
            "printwindow" => native::gdi_probe(true)?,
            "affinity" => {
                let overlay = app.get_webview_window("overlay").ok_or("缺少悬浮窗口")?;
                let hwnd = overlay.hwnd().map_err(|error| error.to_string())?;
                native::affinity(hwnd.0 as isize)?
            }
            "wgc_window" | "wgc_monitor" => {
                let capture = wgc::capture(api == "wgc_monitor")?;
                if capture["frameArrived"] == true {
                    let _ = app.state::<Shared>().tx.send(Signal::UiaEvent(json!({
                        "event":"WGC_FRAME","source":"WGC","description":"WGC 新帧到达",
                        "title":capture["name"],"details":capture
                    }), Instant::now()));
                }
                capture
            }
            "d3d12" => wgc::d3d12()?,
            "focus" => native::focus()?,
            "input" => {
                let sample = native::sample().ok_or("Win32 采样不可用")?;
                json!({"idleMs": sample.idle_ms, "cursor": sample.cursor, "inputStamp": sample.input_stamp})
            }
            "sound" => native::tone()?,
            "clock" => native::clock()?,
            "dxgi" => graphics::duplication()?,
            "wasapi" => native::audio_endpoint()?,
            "codex" => codex::handshake()?,
            "monitors" => {
                let monitors = app.available_monitors().map_err(|error| error.to_string())?;
                json!(monitors.iter().map(|monitor| json!({
                    "name": monitor.name(), "x": monitor.position().x, "y": monitor.position().y,
                    "width": monitor.size().width, "height": monitor.size().height,
                    "scaleFactor": monitor.scale_factor()
                })).collect::<Vec<_>>())
            }
            "frame" => {
                let before = native::frame()?;
                std::thread::sleep(Duration::from_millis(90));
                vision_data(before, native::frame()?)
            }
            "fixture" => fixture(),
            "hotspot" => hotspot::probe()?,
            "hotspot_fixture" => hotspot::fixture()?,
            "bench" => benchmark(),
            _ => return Err("未知接口".into()),
        };
        Ok(json!({"api": api, "ms": ms(start.elapsed()), "data": data}))
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn ocr_run(
    source: String,
    settings: hotspot::Settings,
    image: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || hotspot::run(&source, settings, image.as_deref()))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn ocr_status() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(hotspot::status)
        .await
        .map_err(|error| error.to_string())?
}

fn ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

fn vision_data(before: Vec<u8>, after: Vec<u8>) -> Value {
    let delta: Vec<_> = before
        .iter()
        .zip(&after)
        .map(|(&left, &right)| left.abs_diff(right))
        .collect();
    let ratio =
        delta.iter().filter(|&&difference| difference >= 24).count() as f64 / delta.len() as f64;
    json!({"width": native::FRAME_W, "height": native::FRAME_H, "gray": after,
        "delta": delta, "changedRatio": ratio, "threshold": 24})
}

fn fixture() -> Value {
    let mut before = vec![26u8; native::FRAME_W * native::FRAME_H];
    for row in 7..47 {
        for col in 10..86 {
            before[row * native::FRAME_W + col] = if row < 12 { 86 } else { 49 };
        }
    }
    let mut after = before.clone();
    for row in 17..38 {
        for col in 29..67 {
            after[row * native::FRAME_W + col] = if row > 30 && col > 51 { 190 } else { 107 };
        }
    }
    vision_data(before, after)
}

fn benchmark() -> Value {
    use std::hint::black_box;
    let base = Instant::now() - engine::QUIET;
    let mut times = Vec::with_capacity(2000);
    for _ in 0..2000 {
        let mut engine = Engine::new(base);
        engine.wait(base, "benchmark", None);
        engine.tick(base + engine::QUIET, true);
        let trigger = Instant::now();
        black_box(engine.wake(trigger, "bench wake"));
        times.push(ms(trigger.elapsed()) * 1000.0);
    }
    times.sort_by(f64::total_cmp);
    json!({"count": times.len(), "unit": "µs", "p50": times[999], "p95": times[1899],
        "p99": times[1979], "scope": "Rust 状态转换，不含采集、IPC、声音"})
}

fn run(app: AppHandle, rx: mpsc::Receiver<Signal>, overlay_status: Value) {
    let mut engine = Engine::new(Instant::now());
    let started = Instant::now();
    let mut last_sample = native::sample();
    let mut last_status = Instant::now();
    let mut hooks = Value::Null;
    let mut uia_hooks = Value::Null;
    let mut input_hooks = Value::Null;
    let mut last_window = Value::Null;
    let mut window_id = 0u64;
    let mut window_events = std::collections::VecDeque::new();
    let mut last_wake = Value::Null;
    let mut timeline = std::collections::VecDeque::new();
    let mut overlay_error = None;
    let mut publish = true;

    loop {
        let signal = match rx.recv_timeout(Duration::from_millis(35)) {
            Ok(signal) => Some(signal),
            Err(mpsc::RecvTimeoutError::Timeout) => None,
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        };
        let now = Instant::now();
        let sample = native::sample();
        let input_changed = match (&last_sample, &sample) {
            (Some(previous), Some(current)) => {
                previous.input_stamp != current.input_stamp || previous.cursor != current.cursor
            }
            _ => true,
        };
        let mut wake_reason: Option<(&str, Instant)> = None;
        let mut changed = signal.is_some();
        let before = engine.phase;

        match signal {
            Some(Signal::Demo(demo)) => {
                if engine.demo != demo {
                    engine.demo = demo;
                    wake_reason = Some(("工作模式已切换", now));
                }
            }
            Some(Signal::Scenario(id, at)) if engine.demo => match id.as_str() {
                "thinking" => engine.wait(now, "Codex 正在思考 · 演示", None),
                "streaming" => engine.wait(now, "AI 正在生成 · 演示", None),
                "building" => engine.wait(now, "程序正在编译 · 演示", None),
                "approval" => wake_reason = Some(("应用请求人工确认 · 演示", at)),
                "done" => wake_reason = Some(("任务已完成 · 演示", at)),
                "reading" => wake_reason = Some(("需要阅读屏幕 · 演示", at)),
                "unknown" => wake_reason = Some(("状态未知 · 演示", at)),
                _ => {}
            },
            Some(Signal::Arm) if !engine.demo => {
                if let Some(current) = sample.as_ref().filter(|value| value.window != 0) {
                    engine.wait(now, "手动确认当前窗口处于等待", Some(current.window));
                }
            }
            Some(Signal::Wake(at)) => wake_reason = Some(("手动接管", at)),
            Some(Signal::Window(event)) => {
                let foreground = event.code == 3;
                let dialog = event.code == 16;
                if !engine.demo
                    && engine.target.is_some()
                    && (dialog || (foreground && Some(event.hwnd) != engine.target))
                {
                    wake_reason = Some((
                        if dialog {
                            "检测到系统对话框"
                        } else {
                            "前台窗口切换"
                        },
                        event.at,
                    ));
                }
                window_id += 1;
                last_window = event.describe(
                    window_id,
                    event.at.saturating_duration_since(started).as_millis(),
                    true,
                );
                window_events.push_front(last_window.clone());
                window_events.truncate(96);
                changed = false;
            }
            Some(Signal::UiaEvent(mut event, at)) => {
                window_id += 1;
                event["id"] = window_id.into();
                event["sessionMs"] =
                    (at.saturating_duration_since(started).as_millis() as u64).into();
                window_events.push_front(event);
                window_events.truncate(96);
                changed = false;
            }
            Some(Signal::UiaHooks(status)) => uia_hooks = status,
            Some(Signal::InputHooks(status)) => input_hooks = status,
            Some(Signal::Hooks(status)) => hooks = status,
            _ => {}
        }
        if !engine.demo && engine.target.is_some() && wake_reason.is_none() {
            if sample.as_ref().map(|value| value.window) != engine.target {
                wake_reason = Some(("前台窗口切换或采样丢失", now));
            } else if input_changed && engine.phase == Phase::Resting {
                wake_reason = Some(("检测到键鼠操作", now));
            }
        }

        let mut play = false;
        let mut trigger = now;
        if let Some((reason, at)) = wake_reason {
            trigger = at;
            play = engine.wake(now, reason);
            changed = true;
        } else if let Some(will_play) = engine.tick(
            now,
            engine.demo || sample.as_ref().is_some_and(|value| value.idle_ms >= 2000),
        ) {
            play = will_play;
            changed = true;
        }
        if play {
            let dispatch = native::tone();
            last_wake = json!({"id": now.duration_since(started).as_nanos().to_string(), "reason": engine.reason, "toAudioRequestMs": ms(trigger.elapsed()),
                "audioAccepted": dispatch.is_ok(), "error": dispatch.err()});
        }

        if engine.phase != before {
            if let Some(overlay) = app.get_webview_window("overlay") {
                let result = if engine.phase == Phase::Resting {
                    overlay.show()
                } else if before == Phase::Resting {
                    overlay.hide()
                } else {
                    Ok(())
                };
                overlay_error = result.err().map(|error| error.to_string());
            }
            timeline.push_front(json!({"state": engine.phase, "reason": engine.reason,
                "timeMs": now.duration_since(started).as_millis()}));
            timeline.truncate(32);
        }

        if publish || changed || last_status.elapsed() >= Duration::from_millis(250) {
            let current_rest = if engine.phase == Phase::Resting {
                now.duration_since(engine.since)
            } else {
                Duration::ZERO
            };
            let value = json!({
                "demo": engine.demo, "state": engine.phase, "reason": engine.reason,
                "phaseMs": ms(now.duration_since(engine.since)), "restCount": engine.rests,
                "sessionMs": now.duration_since(started).as_millis(),
                "restMs": ms(engine.rest_total + current_rest),
                "idleMs": sample.as_ref().map(|value| value.idle_ms),
                "cursor": sample.as_ref().map(|value| value.cursor),
                "hooks": hooks, "lastWindow": last_window, "windowEvents": window_events, "uiaHooks": uia_hooks, "inputHooks": input_hooks, "lastWake": last_wake,
                "overlay": overlay_status, "overlayError": overlay_error, "timeline": timeline
            });
            *app.state::<Shared>().latest.lock().unwrap() = value.clone();
            let _ = app.emit_to("main", "scheduler", value);
            last_status = Instant::now();
            publish = false;
        }
        last_sample = sample;
    }
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            simple_capture::simple_windows, desktop::simple_region_text,
            simple_capture::simple_frames,
            mode, scenario, replay, wake, snapshot, pin_dashboard, probe,
            speech::synthesize, speech::eye_cue, speech::eye_cue_prepare, speech::speak_system, speech::stop_system_speech, uia_listen, windows_listen,
            local_model::summarize_ocr, local_model::analyze_screen,
            local_model::local_model_status, local_model::capture_model_screen, local_model::describe_region,
            jev::jev_status, jev::jev_preview, jev::jev_advise,
            gaze::gaze_start, gaze::gaze_stop, gaze::gaze_snapshot, gaze::gaze_calibrate,
            gaze::gaze_check, gaze::gaze_test, gaze::gaze_devices, ocr_run, ocr_status,
        ])
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                gaze::shutdown();
                hotspot::shutdown();
                window.app_handle().exit(0);
            }
        })
        .setup(|app| {
            let overlay = app.get_webview_window("overlay").expect("overlay window configured");
            let click_through = overlay.set_ignore_cursor_events(true);
            let protected = overlay.set_content_protected(true);
            let overlay_status = json!({
                "clickThrough": click_through.is_ok(), "captureProtectionRequested": protected.is_ok(),
                "error": click_through.err().or(protected.err()).map(|error| error.to_string())
            });
            let (tx, rx) = mpsc::channel();
            let (uia_tx, uia_rx) = mpsc::channel();
            uia_events::listen(tx.clone(), uia_rx);
            let _ = uia_tx.send(true);
            app.manage(Shared { tx: tx.clone(), latest: Mutex::new(Value::Null), uia: uia_tx });
            gaze::attach_eye_events(app.handle().clone());
            input_events::listen(tx.clone());
            native::listen(tx);
            let handle = app.handle().clone();
            std::thread::spawn(move || run(handle, rx, overlay_status));
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("EyeScheduler failed to start");
}

#[cfg(test)]
#[test]
#[ignore = "requires an interactive Windows desktop and installed Codex CLI"]
fn native_api_smoke() {
    assert!(native::sample().is_some(), "input sampling failed");
    println!("GetLastInputInfo / GetCursorPos passed");
    let window = native::foreground().expect("Win32 / DWM foreground query failed");
    assert!(window["pid"].as_u64().is_some_and(|pid| pid > 0));
    println!("Win32 foreground passed (DWM bounds: {})", window["dwm"]);
    let focus = native::focus().expect("UI Automation focus query failed");
    assert!(focus["controlTypeId"].is_number());
    println!("UI Automation passed");
    let frame = native::frame().expect("GDI capture failed");
    assert_eq!(frame.len(), native::FRAME_W * native::FRAME_H);
    println!(
        "GDI {}x{} grayscale passed",
        native::FRAME_W,
        native::FRAME_H
    );
    let frame = graphics::duplication().expect("DXGI capture failed");
    println!("DXGI: {}", frame);
    let endpoint = native::audio_endpoint().expect("WASAPI endpoint failed");
    assert!(endpoint["defaultPeriodMs"]
        .as_f64()
        .is_some_and(|period| period > 0.0));
    println!("WASAPI: {}", endpoint);
    let audio = native::tone().expect("PlaySoundW rejected embedded PCM");
    assert_eq!(audio["accepted"], true);
    println!("PlaySoundW accepted the embedded cue");
    let clock = native::clock().expect("QPC query failed");
    assert!(clock["frequencyHz"]
        .as_u64()
        .is_some_and(|frequency| frequency > 0));
    println!("QPC frequency: {} Hz", clock["frequencyHz"]);
    let codex = codex::handshake().expect("Codex App Server initialization failed");
    assert_eq!(codex["initialized"], true);
    println!("Codex handshake passed: {}", codex);
}

#[cfg(test)]
#[test]
#[ignore = "requires an interactive Windows session and capture support"]
fn expanded_windows_smoke() {
    let (tx, rx) = mpsc::channel();
    let (control, rx_control) = mpsc::channel();
    uia_events::listen(tx.clone(), rx_control);
    native::listen(tx.clone());
    input_events::listen(tx);
    control.send(true).unwrap();
    let mut checks = [false; 3];
    let end = Instant::now() + Duration::from_secs(15);
    while !checks.iter().all(|ok| *ok) && Instant::now() < end {
        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(Signal::Hooks(data)) => {
                let events = data["events"].as_array().unwrap();
                assert_eq!(events.len(), 9);
                assert!(
                    events.iter().all(|item| item["registered"] == true),
                    "{events:?}"
                );
                println!("WinEvent registrations: {}", events.len());
                checks[0] = true;
            }
            Ok(Signal::InputHooks(data)) => {
                assert!(
                    data.as_array()
                        .unwrap()
                        .iter()
                        .all(|item| item["registered"] == true),
                    "{data}"
                );
                println!("Input registrations: {data}");
                checks[1] = true;
            }
            Ok(Signal::UiaHooks(data)) => {
                let events = data.as_array().unwrap();
                assert_eq!(events.len(), 6);
                println!("UIA registrations: {data}");
                assert!(
                    events.iter().all(|item| item["registered"] == true),
                    "{events:?}"
                );
                checks[2] = true;
            }
            _ => {}
        }
    }
    assert!(
        checks.iter().all(|ok| *ok),
        "register result missing: {checks:?}"
    );
    crate::native::set_events(false).expect("could not unregister WinEvent hooks");
    control.send(false).unwrap();
    let end = Instant::now() + Duration::from_secs(5);
    let mut disabled = [false; 2];
    while !disabled.iter().all(|ok| *ok) && Instant::now() < end {
        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(Signal::Hooks(data))
                if data["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|item| item["registered"] == false) =>
            {
                disabled[0] = true
            }
            Ok(Signal::UiaHooks(data))
                if data
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|item| item["registered"] == false) =>
            {
                disabled[1] = true
            }
            _ => {}
        }
    }
    assert_eq!(disabled, [true, true]);
    println!("WinEvent and UIA deregistration reported");
    println!(
        "Window enumeration: {} top level windows",
        desktop::windows().unwrap()["topLevel"]
            .as_array()
            .unwrap()
            .len()
    );
    println!(
        "GDI BitBlt: {}",
        native::gdi_probe(false).unwrap()["method"]
    );
    println!(
        "UIA cached name query accepted: {}",
        desktop::semantics().unwrap()["cachedProperty"]
    );
    println!("D3D12: {:?}", wgc::d3d12());
    println!("WGC monitor: {:?}", wgc::capture(true));
}
