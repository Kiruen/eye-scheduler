use serde_json::{json, Value};
use windows::{
    core::BOOL,
    core::{Interface, PWSTR},
    Win32::{
        Foundation::{CloseHandle, HWND, LPARAM, POINT},
        System::{Com::*, Threading::*},
        UI::{Accessibility::*, WindowsAndMessaging::*},
    },
};

unsafe fn details(hwnd: HWND) -> Value {
    let mut title = [0; 256];
    let mut class = [0; 128];
    let title_len = GetWindowTextW(hwnd, &mut title).max(0) as usize;
    let class_len = GetClassNameW(hwnd, &mut class).max(0) as usize;
    let mut pid = 0;
    let thread = GetWindowThreadProcessId(hwnd, Some(&mut pid));
    json!({"hwnd":format!("{:#x}", hwnd.0 as usize), "pid":pid, "threadId":thread,
        "title":String::from_utf16_lossy(&title[..title_len]), "class":String::from_utf16_lossy(&class[..class_len]),
        "visible":IsWindowVisible(hwnd).as_bool()})
}

unsafe extern "system" fn collect(hwnd: HWND, param: LPARAM) -> BOOL {
    let list = &mut *(param.0 as *mut Vec<Value>);
    if list.len() < 32 {
        list.push(details(hwnd));
    }
    true.into()
}

pub fn windows() -> Result<Value, String> {
    unsafe {
        let hwnd = GetForegroundWindow();
        let mut top = Vec::<Value>::new();
        let mut child = Vec::<Value>::new();
        EnumWindows(
            Some(collect),
            LPARAM((&mut top as *mut Vec<Value>) as isize),
        )
        .map_err(|error| error.to_string())?;
        let _ = EnumChildWindows(
            Some(hwnd),
            Some(collect),
            LPARAM((&mut child as *mut Vec<Value>) as isize),
        );
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let path = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
            .ok()
            .and_then(|handle| {
                let mut data = [0u16; 1024];
                let mut count = data.len() as u32;
                let result = QueryFullProcessImageNameW(
                    handle,
                    PROCESS_NAME_WIN32,
                    PWSTR(data.as_mut_ptr()),
                    &mut count,
                );
                let _ = CloseHandle(handle);
                result
                    .ok()
                    .map(|_| String::from_utf16_lossy(&data[..count as usize]))
            });
        Ok(
            json!({"foreground":details(hwnd), "imagePath":path, "topLevel":top, "children":child, "limit":32}),
        )
    }
}

struct Com;
impl Drop for Com {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}
fn with_uia(
    job: impl FnOnce(IUIAutomation) -> windows::core::Result<Value>,
) -> Result<Value, String> {
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED)
            .ok()
            .map_err(|error| error.to_string())?;
        let _guard = Com;
        let automation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
            .map_err(|error| error.to_string())?;
        job(automation).map_err(|error| error.to_string())
    }
}

unsafe fn element(value: &IUIAutomationElement) -> Value {
    json!({"name":value.CurrentName().ok().map(|text| text.to_string()),
        "type":value.CurrentControlType().ok().map(|item| item.0),
        "pid":value.CurrentProcessId().ok()})
}

pub fn semantics() -> Result<Value, String> {
    with_uia(|automation| unsafe {
        let root = automation.GetRootElement()?;
        let hwnd = GetForegroundWindow();
        let from_handle = automation.ElementFromHandle(hwnd)?;
        let mut cursor = POINT::default();
        let from_point = GetCursorPos(&mut cursor)
            .and_then(|_| automation.ElementFromPoint(cursor))
            .ok();
        let focused = automation.GetFocusedElement()?;
        let condition = automation.CreateTrueCondition()?;
        let first = from_handle.FindFirst(TreeScope_Children, &condition).ok();
        let all = from_handle.FindAll(TreeScope_Children, &condition)?;
        let mut children = Vec::new();
        for index in 0..all.Length()?.min(20) {
            if let Ok(item) = all.GetElement(index) {
                children.push(element(&item));
            }
        }
        let walker = automation.ControlViewWalker()?;
        let parent = walker.GetParentElement(&focused).ok();
        let cache = automation.CreateCacheRequest()?;
        cache.AddProperty(UIA_NamePropertyId)?;
        cache.AddProperty(UIA_ProcessIdPropertyId)?;
        let cached = automation.ElementFromHandleBuildCache(hwnd, &cache)?;
        let current_property = from_handle
            .GetCurrentPropertyValue(UIA_NamePropertyId)
            .is_ok();
        let cached_property = cached.GetCachedPropertyValue(UIA_NamePropertyId).is_ok();
        let text = focused
            .GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
            .ok()
            .and_then(|pattern| pattern.DocumentRange().ok())
            .and_then(|range| range.GetText(120).ok())
            .map(|s| s.to_string());
        let value = focused
            .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            .ok()
            .and_then(|pattern| pattern.CurrentValue().ok())
            .map(|s| s.to_string());
        let invoke = focused
            .GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
            .is_ok();
        let mut raw = std::ptr::null_mut();
        let legacy =
            if AccessibleObjectFromWindow(hwnd, OBJID_CLIENT.0 as u32, &IAccessible::IID, &mut raw)
                .is_ok()
                && !raw.is_null()
            {
                let _accessible = IAccessible::from_raw(raw);
                true
            } else {
                false
            };
        Ok(
            json!({"root":element(&root), "fromHandle":element(&from_handle),
            "fromPoint":from_point.as_ref().map(|item| element(item)), "focused":element(&focused),
            "first":first.as_ref().map(|item| element(item)), "children":children,
            "parent":parent.as_ref().map(|item| element(item)),
            "currentProperty":current_property,"cachedProperty":cached_property,
            "cachedName":cached.CachedName().ok().map(|s| s.to_string()),
            "textPreview":text, "valuePreview":value.map(|s| s.chars().take(120).collect::<String>()),
            "invokeSupported":invoke, "msaaAccessible":legacy}),
        )
    })
}

pub fn self_controls() -> Result<Value, String> {
    with_uia(|automation| unsafe {
        let hwnd = GetForegroundWindow();
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid != std::process::id() {
            return Err(windows::core::Error::new(
                windows::core::HRESULT(0x80070005u32 as i32),
                "请保持 EyeScheduler 在前台。",
            ));
        }
        let root = automation.ElementFromHandle(hwnd)?;
        let condition = automation.CreatePropertyCondition(
            UIA_AutomationIdPropertyId,
            &windows::Win32::System::Variant::VARIANT::from("uia-sample-field"),
        )?;
        let button_condition = automation.CreatePropertyCondition(
            UIA_AutomationIdPropertyId,
            &windows::Win32::System::Variant::VARIANT::from("uia-sample-button"),
        )?;
        let field = root.FindFirst(TreeScope_Descendants, &condition)?;
        let button = root.FindFirst(TreeScope_Descendants, &button_condition)?;
        let value = field.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)?;
        value.SetValue(&windows::core::BSTR::from("UIA 写入成功"))?;
        button
            .GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)?
            .Invoke()?;
        Ok(json!({"value":value.CurrentValue()?.to_string(),"invoked":true}))
    })
}

#[tauri::command]
pub async fn simple_pointer_text(x: i32, y: i32, window: isize) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let result = with_uia(|automation| unsafe {
            let hwnd = GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT);
            if hwnd.0 as isize != window {
                return Ok(Value::Null);
            }
            let item = automation.ElementFromPoint(POINT { x, y })?;
            if item.CurrentIsPassword().unwrap_or(true.into()).as_bool() {
                return Ok(Value::Null);
            }
            let kind = item.CurrentControlType()?.0;
            if ![
                UIA_TextControlTypeId.0,
                UIA_EditControlTypeId.0,
                UIA_HyperlinkControlTypeId.0,
            ]
            .contains(&kind)
            {
                return Ok(Value::Null);
            }
            let value = if kind == UIA_EditControlTypeId.0 {
                item.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                    .and_then(|pattern| pattern.CurrentValue())
                    .ok()
                    .map(|v| v.to_string())
            } else {
                None
            };
            let value = value
                .filter(|text| !text.trim().is_empty())
                .or_else(|| item.CurrentName().ok().map(|v| v.to_string()));
            Ok(json!(value.map(|text| text
                .trim()
                .chars()
                .take(120)
                .collect::<String>())))
        })?;
        Ok(result.as_str().unwrap_or_default().to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}
