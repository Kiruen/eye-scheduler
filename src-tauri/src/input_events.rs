use crate::Signal;
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    sync::{mpsc::Sender, Mutex},
    time::Instant,
};
use windows::{
    core::w,
    Win32::{
        Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, WPARAM},
        System::LibraryLoader::GetModuleHandleW,
        UI::{Input::KeyboardAndMouse::*, Input::*, WindowsAndMessaging::*},
    },
};

static POINTER_CLICK: Mutex<Option<(u64, i32, i32)>> = Mutex::new(None);

pub fn latest_click() -> Option<(u64, i32, i32)> {
    POINTER_CLICK.lock().ok().and_then(|value| *value)
}

thread_local! {
    static SINK: RefCell<Option<(Sender<Signal>, [Option<Instant>; 3])>> = const { RefCell::new(None) };
}

fn event(index: usize, kind: &str, label: &str, details: Value) {
    SINK.with(|slot| {
        let mut slot = slot.borrow_mut();
        let Some((tx, times)) = slot.as_mut() else {
            return;
        };
        let at = Instant::now();
        if times[index].is_some_and(|previous| at.duration_since(previous).as_millis() < 160) {
            return;
        }
        times[index] = Some(at);
        let _ = tx.send(Signal::UiaEvent(
            json!({"event": kind, "source":"输入", "description": label, "details": details}),
            at,
        ));
    });
}

unsafe extern "system" fn keyboard(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if code >= 0 {
        event(0, "LOW_KEYBOARD", "低级键盘活动", json!({"message": wp.0}));
    }
    CallNextHookEx(None, code, wp, lp)
}
unsafe extern "system" fn mouse(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if code >= 0 {
        if matches!(wp.0 as u32, WM_LBUTTONUP | WM_RBUTTONUP | WM_MBUTTONUP) {
            let pointer = &*(lp.0 as *const MSLLHOOKSTRUCT);
            if let Ok(mut click) = POINTER_CLICK.try_lock() {
                let id = click.map_or(1, |item| item.0 + 1);
                *click = Some((id, pointer.pt.x, pointer.pt.y));
            }
        }
        event(1, "LOW_MOUSE", "低级鼠标活动", json!({"message": wp.0}));
    }
    CallNextHookEx(None, code, wp, lp)
}

unsafe extern "system" fn message(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if msg == WM_INPUT {
        let header_len = size_of::<RAWINPUTHEADER>() as u32;
        let mut bytes = header_len;
        let mut header = RAWINPUTHEADER::default();
        let read = GetRawInputData(
            HRAWINPUT(lp.0 as *mut _),
            RID_HEADER,
            Some((&mut header as *mut RAWINPUTHEADER).cast()),
            &mut bytes,
            header_len,
        );
        let mut buffer = [0u64; 512];
        let mut capacity = size_of_val(&buffer) as u32;
        let batch = GetRawInputBuffer(Some(buffer.as_mut_ptr().cast()), &mut capacity, header_len);
        event(
            2,
            "RAW_INPUT",
            "原始设备输入",
            json!({"deviceType": (read != u32::MAX).then_some(header.dwType), "batchCount": (batch != u32::MAX).then_some(batch)}),
        );
    }
    DefWindowProcW(hwnd, msg, wp, lp)
}

pub fn listen(tx: Sender<Signal>) {
    std::thread::spawn(move || unsafe {
        SINK.with(|slot| slot.replace(Some((tx.clone(), [None; 3]))));
        let module = GetModuleHandleW(None).ok().map(|value| HINSTANCE(value.0));
        let keyboard = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard), module, 0);
        let mouse = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), module, 0);
        let class_name = w!("EyeScheduler.RawInput");
        RegisterClassW(&WNDCLASSW {
            lpfnWndProc: Some(message),
            hInstance: module.unwrap_or_default(),
            lpszClassName: class_name,
            ..Default::default()
        });
        let window = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            class_name,
            w!(""),
            WINDOW_STYLE(0),
            0,
            0,
            0,
            0,
            Some(HWND_MESSAGE),
            None,
            module,
            None,
        );
        let raw = window.as_ref().is_ok_and(|&hwnd| {
            let devices = [2, 6].map(|usage| RAWINPUTDEVICE {
                usUsagePage: 1,
                usUsage: usage,
                dwFlags: RIDEV_INPUTSINK,
                hwndTarget: hwnd,
            });
            RegisterRawInputDevices(&devices, size_of::<RAWINPUTDEVICE>() as u32).is_ok()
        });
        let _ = tx.send(Signal::InputHooks(json!([
            {"event":"LOW_KEYBOARD","description":"低级键盘活动","registered":keyboard.is_ok()},
            {"event":"LOW_MOUSE","description":"低级鼠标活动","registered":mouse.is_ok()},
            {"event":"RAW_INPUT","description":"原始设备输入","registered":raw}
        ])));
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        if let Ok(hook) = keyboard {
            let _ = UnhookWindowsHookEx(hook);
        }
        if let Ok(hook) = mouse {
            let _ = UnhookWindowsHookEx(hook);
        }
        if let Ok(window) = window {
            let _ = DestroyWindow(window);
        }
    });
}

pub fn key_state() -> Value {
    unsafe {
        json!({
            "shift": GetAsyncKeyState(VK_SHIFT.0 as i32) < 0,
            "control": GetAsyncKeyState(VK_CONTROL.0 as i32) < 0,
            "alt": GetAsyncKeyState(VK_MENU.0 as i32) < 0,
        })
    }
}

pub fn self_input() -> Result<Value, String> {
    unsafe {
        let hwnd = GetForegroundWindow();
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid != std::process::id() {
            return Err("请在开始调用时保持 EyeScheduler 位于前台。".into());
        }
        let mut cursor = POINT::default();
        GetCursorPos(&mut cursor).map_err(|err| err.to_string())?;
        SetCursorPos(cursor.x, cursor.y).map_err(|err| err.to_string())?;
        let events = [KEYBD_EVENT_FLAGS(0), KEYEVENTF_KEYUP].map(|flags| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VK_F24,
                    dwFlags: flags,
                    ..Default::default()
                },
            },
        });
        let delivered = SendInput(&events, size_of::<INPUT>() as i32);
        if delivered != 2 {
            return Err(format!("SendInput 返回 {delivered}/2"));
        }
        Ok(json!({"key": "F24", "delivered": delivered, "cursorUnchanged": true}))
    }
}
