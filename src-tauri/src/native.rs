use crate::Signal;
use serde_json::{json, Value};
use std::{cell::RefCell, sync::mpsc::Sender, time::Instant};
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::{
        Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS},
        Gdi::*,
    },
    Media::Audio::{
        eConsole, eRender, IAudioClient, IMMDeviceEnumerator, MMDeviceEnumerator, PlaySoundW,
        SND_ASYNC, SND_MEMORY, SND_NODEFAULT,
    },
    System::{
        Com::*,
        Performance::{QueryPerformanceCounter, QueryPerformanceFrequency},
        SystemInformation::GetTickCount,
    },
    UI::{Accessibility::*, Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

pub struct Sample {
    pub window: isize,
    pub input_stamp: u32,
    pub idle_ms: u32,
    pub cursor: (i32, i32),
}

pub fn sample() -> Option<Sample> {
    unsafe {
        let mut input = LASTINPUTINFO {
            cbSize: size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        let mut cursor = POINT::default();
        if !GetLastInputInfo(&mut input).as_bool() || GetCursorPos(&mut cursor).is_err() {
            return None;
        }
        let hwnd = GetForegroundWindow();
        Some(Sample {
            window: hwnd.0 as isize,
            input_stamp: input.dwTime,
            idle_ms: GetTickCount().wrapping_sub(input.dwTime),
            cursor: (cursor.x, cursor.y),
        })
    }
}

pub fn foreground() -> Result<Value, String> {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return Err("没有可读取的前台窗口".into());
        }
        let mut name = [0u16; 512];
        let mut class = [0u16; 256];
        let title_len = GetWindowTextW(hwnd, &mut name).max(0) as usize;
        let class_len = GetClassNameW(hwnd, &mut class).max(0) as usize;
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let mut bounds = RECT::default();
        let dwm = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&mut bounds as *mut RECT).cast(),
            size_of::<RECT>() as u32,
        )
        .is_ok();
        if !dwm {
            GetWindowRect(hwnd, &mut bounds).map_err(|error| error.to_string())?;
        }
        Ok(json!({
            "title": String::from_utf16_lossy(&name[..title_len]),
            "class": String::from_utf16_lossy(&class[..class_len]),
            "pid": pid, "hwnd": format!("{:#x}", hwnd.0 as usize),
            "bounds": [bounds.left, bounds.top, bounds.right, bounds.bottom],
            "dwm": dwm, "visible": IsWindowVisible(hwnd).as_bool(),
            "minimized": IsIconic(hwnd).as_bool()
        }))
    }
}

struct ComGuard;

impl ComGuard {
    fn mta() -> Result<Self, String> {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }
            .ok()
            .map_err(|error| error.to_string())?;
        Ok(Self)
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

pub fn focus() -> Result<Value, String> {
    let _guard = ComGuard::mta()?;
    unsafe {
        let automation: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
                .map_err(|error| error.to_string())?;
        let element = automation
            .GetFocusedElement()
            .map_err(|error| error.to_string())?;
        let bounds = element.CurrentBoundingRectangle().ok();
        Ok(json!({
            "name": element.CurrentName().ok().map(|value| value.to_string()),
            "controlTypeId": element.CurrentControlType().ok().map(|value| value.0),
            "framework": element.CurrentFrameworkId().ok().map(|value| value.to_string()),
            "pid": element.CurrentProcessId().ok(),
            "bounds": bounds.map(|rect| [rect.left, rect.top, rect.right, rect.bottom])
        }))
    }
}

pub fn audio_endpoint() -> Result<Value, String> {
    let _guard = ComGuard::mta()?;
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                .map_err(|error| error.to_string())?;
        let endpoint = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|error| format!("默认音频输出端点不可用（{error}）"))?;
        let client: IAudioClient = endpoint
            .Activate(CLSCTX_ALL, None)
            .map_err(|error| error.to_string())?;
        let mut default_period = 0;
        let mut minimum_period = 0;
        client
            .GetDevicePeriod(Some(&mut default_period), Some(&mut minimum_period))
            .map_err(|error| error.to_string())?;
        Ok(
            json!({"endpoint": "default render / console", "defaultPeriodMs": default_period as f64 / 10000.0,
            "minimumPeriodMs": minimum_period as f64 / 10000.0}),
        )
    }
}

pub fn tone() -> Result<Value, String> {
    static CUE: &[u8] = include_bytes!("cue.wav");
    // SND_MEMORY interprets this as PCM data and keeps using it asynchronously.
    // The embedded wave remains alive for the lifetime of the process.
    unsafe {
        PlaySoundW(
            windows::core::PCWSTR(CUE.as_ptr().cast()),
            None,
            SND_MEMORY | SND_ASYNC | SND_NODEFAULT,
        )
        .as_bool()
        .then_some(json!({"accepted": true, "source": "embedded PCM"}))
        .ok_or_else(|| "PlaySoundW 未接受请求。请检查 Windows 输出设备。".into())
    }
}

pub fn clock() -> Result<Value, String> {
    unsafe {
        let mut frequency = 0;
        let mut counter = 0;
        QueryPerformanceFrequency(&mut frequency).map_err(|error| error.to_string())?;
        QueryPerformanceCounter(&mut counter).map_err(|error| error.to_string())?;
        Ok(json!({"ticks": counter.to_string(), "frequencyHz": frequency}))
    }
}

pub const EVENTS_LIST: &[(u32, &str, &str)] = &[
    (EVENT_SYSTEM_FOREGROUND, "FOREGROUND", "前台窗口切换"),
    (EVENT_SYSTEM_DIALOGSTART, "DIALOGSTART", "系统对话框出现"),
    (EVENT_SYSTEM_DIALOGEND, "DIALOGEND", "系统对话框关闭"),
    (EVENT_OBJECT_SHOW, "SHOW", "界面对象出现"),
    (EVENT_OBJECT_HIDE, "HIDE", "界面对象隐藏"),
    (EVENT_OBJECT_FOCUS, "FOCUS", "界面对象获得焦点"),
    (
        EVENT_OBJECT_NAMECHANGE,
        "NAMECHANGE",
        "界面对象名称发生变化",
    ),
    (
        EVENT_OBJECT_VALUECHANGE,
        "VALUECHANGE",
        "界面对象数值发生变化",
    ),
    (
        EVENT_OBJECT_LOCATIONCHANGE,
        "LOCATIONCHANGE",
        "界面对象位置发生变化",
    ),
];

pub struct WindowEvent {
    pub code: u32,
    pub hwnd: isize,
    pub object_id: i32,
    pub child_id: i32,
    pub thread_id: u32,
    pub os_time: u32,
    pub at: Instant,
}

impl WindowEvent {
    pub fn describe(&self, id: u64, elapsed_ms: u128, detailed: bool) -> Value {
        let (code, event, description) = EVENTS_LIST
            .iter()
            .find(|entry| entry.0 == self.code)
            .expect("only configured event handlers");
        let mut title = [0u16; 256];
        let mut class = [0u16; 128];
        let (pid, title_len, class_len) = if detailed {
            unsafe {
                let hwnd = HWND(self.hwnd as *mut _);
                let mut pid = 0;
                GetWindowThreadProcessId(hwnd, Some(&mut pid));
                let title_len = GetWindowTextW(hwnd, &mut title).max(0) as usize;
                let class_len = GetClassNameW(hwnd, &mut class).max(0) as usize;
                (pid, title_len, class_len)
            }
        } else {
            (0, 0, 0)
        };
        json!({"id": id, "code": code, "event": event, "description": description,
            "hwnd": format!("{:#x}", self.hwnd as usize), "pid": pid, "threadId": self.thread_id,
            "objectId": self.object_id, "childId": self.child_id, "osTimeMs": self.os_time,
            "sessionMs": elapsed_ms, "title": String::from_utf16_lossy(&title[..title_len]),
            "class": String::from_utf16_lossy(&class[..class_len])})
    }
}

thread_local! {
    static EVENT_SENDER: RefCell<Option<Sender<Signal>>> = const { RefCell::new(None) };
    static LAST_ACTIVITY: RefCell<std::collections::HashMap<u32, Instant>> = RefCell::new(std::collections::HashMap::new());
}

unsafe extern "system" fn on_window(
    _: HWINEVENTHOOK,
    event: u32,
    hwnd: HWND,
    object_id: i32,
    child_id: i32,
    thread_id: u32,
    os_time: u32,
) {
    if hwnd.0.is_null() {
        return;
    }
    let at = Instant::now();
    if matches!(
        event,
        EVENT_OBJECT_SHOW
            | EVENT_OBJECT_HIDE
            | EVENT_OBJECT_LOCATIONCHANGE
            | EVENT_OBJECT_NAMECHANGE
            | EVENT_OBJECT_VALUECHANGE
    ) {
        let skip = LAST_ACTIVITY.with(|slot| {
            let mut entries = slot.borrow_mut();
            if entries
                .get(&event)
                .is_some_and(|last| last.elapsed().as_millis() < 70)
            {
                return true;
            }
            entries.insert(event, at);
            false
        });
        if skip {
            return;
        }
    }
    EVENT_SENDER.with(|slot| {
        if let Some(tx) = slot.borrow().as_ref() {
            let _ = tx.send(Signal::Window(WindowEvent {
                code: event,
                hwnd: hwnd.0 as isize,
                object_id,
                child_id,
                thread_id,
                os_time,
                at,
            }));
        }
    });
}

pub fn listen(tx: Sender<Signal>) {
    std::thread::spawn(move || unsafe {
        EVENT_SENDER.with(|slot| slot.replace(Some(tx.clone())));
        let registered = EVENTS_LIST.iter().map(|&(code, name, description)| {
            let hook = SetWinEventHook(code, code, None, Some(on_window), 0, 0,
                WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS);
            (hook, json!({"event": name, "description": description, "registered": !hook.is_invalid()}))
        }).collect::<Vec<_>>();
        let arm = RegisterHotKey(
            None,
            1,
            MOD_CONTROL | MOD_ALT | MOD_NOREPEAT,
            VK_F9.0 as u32,
        )
        .is_ok();
        let wake = RegisterHotKey(
            None,
            2,
            MOD_CONTROL | MOD_ALT | MOD_NOREPEAT,
            VK_F10.0 as u32,
        )
        .is_ok();
        let _ = tx.send(Signal::Hooks(json!({
            "foreground": registered[0].1["registered"], "dialog": registered[1].1["registered"],
            "armHotkey": arm, "wakeHotkey": wake,
            "events": registered.iter().map(|entry| &entry.1).collect::<Vec<_>>()
        })));
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
            if message.message == WM_HOTKEY {
                let signal = if message.wParam.0 == 1 {
                    Signal::Arm
                } else {
                    Signal::Wake(Instant::now())
                };
                if tx.send(signal).is_err() {
                    break;
                }
            }
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        if arm {
            let _ = UnregisterHotKey(None, 1);
        }
        if wake {
            let _ = UnregisterHotKey(None, 2);
        }
        for (hook, _) in registered {
            if !hook.is_invalid() {
                let _ = UnhookWinEvent(hook);
            }
        }
    });
}

pub const FRAME_W: usize = 96;
pub const FRAME_H: usize = 54;

pub fn frame() -> Result<Vec<u8>, String> {
    capture(FRAME_W, FRAME_H, [0, 0, FRAME_W, FRAME_H])
}

pub fn capture(out_w: usize, out_h: usize, region: [usize; 4]) -> Result<Vec<u8>, String> {
    let mut rgba = vec![0u8; out_w * out_h * 4];
    unsafe {
        let screen = GetDC(None);
        if screen.is_invalid() {
            return Err("GetDC 返回空句柄".into());
        }
        let result = (|| -> Result<(), String> {
            let width = GetDeviceCaps(Some(screen), HORZRES);
            let height = GetDeviceCaps(Some(screen), VERTRES);
            let buffer = CreateCompatibleDC(Some(screen));
            if buffer.is_invalid() {
                return Err("CreateCompatibleDC 失败".into());
            }
            let result = (|| {
                let image = CreateCompatibleBitmap(screen, out_w as i32, out_h as i32);
                if image.is_invalid() {
                    return Err("CreateCompatibleBitmap 失败".into());
                }
                let previous = SelectObject(buffer, image.into());
                let copied = StretchBlt(
                    buffer,
                    0,
                    0,
                    out_w as i32,
                    out_h as i32,
                    Some(screen),
                    region[0] as i32 * width / FRAME_W as i32,
                    region[1] as i32 * height / FRAME_H as i32,
                    (region[2] - region[0]) as i32 * width / FRAME_W as i32,
                    (region[3] - region[1]) as i32 * height / FRAME_H as i32,
                    SRCCOPY,
                )
                .as_bool();
                SelectObject(buffer, previous);
                let mut info = BITMAPINFO::default();
                info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
                info.bmiHeader.biWidth = out_w as i32;
                info.bmiHeader.biHeight = -(out_h as i32);
                info.bmiHeader.biPlanes = 1;
                info.bmiHeader.biBitCount = 32;
                let lines = if copied {
                    GetDIBits(
                        screen,
                        image,
                        0,
                        out_h as u32,
                        Some(rgba.as_mut_ptr().cast()),
                        &mut info,
                        DIB_RGB_COLORS,
                    )
                } else {
                    0
                };
                let _ = DeleteObject(image.into());
                if lines == out_h as i32 {
                    Ok(())
                } else {
                    Err("StretchBlt / GetDIBits 读取失败".into())
                }
            })();
            let _ = DeleteDC(buffer);
            result
        })();
        ReleaseDC(None, screen);
        result?;
    }
    Ok(rgba
        .chunks_exact(4)
        .map(|pixel| {
            ((29 * pixel[0] as u16 + 150 * pixel[1] as u16 + 77 * pixel[2] as u16) >> 8) as u8
        })
        .collect())
}
