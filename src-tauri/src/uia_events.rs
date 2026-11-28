#![allow(non_snake_case)]
use crate::Signal;
use serde_json::{json, Value};
use std::sync::{
    mpsc::{Receiver, Sender},
    Mutex,
};
use std::time::Instant;
use windows::{
    core::{implement, Interface, Ref},
    Win32::{
        System::{Com::*, Variant::VARIANT},
        UI::Accessibility::*,
    },
};

const KINDS: [(&str, &str); 6] = [
    ("UIA_AUTOMATION", "UIA 窗口打开"),
    ("UIA_FOCUS", "UIA 焦点变化"),
    ("UIA_PROPERTY", "UIA 控件属性变化"),
    ("UIA_STRUCTURE", "UIA 界面结构变化"),
    ("UIA_TEXTEDIT", "UIA 文本编辑事件"),
    ("UIA_CHANGES", "UIA 批量变化"),
];

#[implement(
    IUIAutomationEventHandler,
    IUIAutomationFocusChangedEventHandler,
    IUIAutomationPropertyChangedEventHandler,
    IUIAutomationStructureChangedEventHandler,
    IUIAutomationTextEditTextChangedEventHandler,
    IUIAutomationChangesEventHandler
)]
struct Handler {
    tx: Sender<Signal>,
    last: Mutex<[Option<Instant>; 6]>,
}

impl Handler_Impl {
    fn send(&self, index: usize, element: Ref<'_, IUIAutomationElement>, details: Value) {
        let now = Instant::now();
        if let Ok(mut last) = self.last.try_lock() {
            if last[index].is_some_and(|at| now.duration_since(at).as_millis() < 75) {
                return;
            }
            last[index] = Some(now);
        } else {
            return;
        }
        let (kind, description) = KINDS[index];
        let element = element.as_ref();
        let pid = element
            .and_then(|item| unsafe { item.CachedProcessId().ok() })
            .unwrap_or_default();
        if pid == std::process::id() as i32 {
            return;
        }
        let name = element
            .and_then(|item| unsafe { item.CachedName().ok() })
            .map(|text| text.to_string());
        let _ = self.tx.send(Signal::UiaEvent(
            json!({"event": kind, "source": "UIA",
            "description": description, "title": name, "pid": pid, "details": details}),
            now,
        ));
    }
}

impl IUIAutomationEventHandler_Impl for Handler_Impl {
    fn HandleAutomationEvent(
        &self,
        sender: Ref<'_, IUIAutomationElement>,
        id: UIA_EVENT_ID,
    ) -> windows::core::Result<()> {
        self.send(0, sender, json!({"eventId": id.0}));
        Ok(())
    }
}
impl IUIAutomationFocusChangedEventHandler_Impl for Handler_Impl {
    fn HandleFocusChangedEvent(
        &self,
        sender: Ref<'_, IUIAutomationElement>,
    ) -> windows::core::Result<()> {
        self.send(1, sender, Value::Null);
        Ok(())
    }
}
impl IUIAutomationPropertyChangedEventHandler_Impl for Handler_Impl {
    fn HandlePropertyChangedEvent(
        &self,
        sender: Ref<'_, IUIAutomationElement>,
        property: UIA_PROPERTY_ID,
        _: &VARIANT,
    ) -> windows::core::Result<()> {
        self.send(2, sender, json!({"propertyId": property.0}));
        Ok(())
    }
}
impl IUIAutomationStructureChangedEventHandler_Impl for Handler_Impl {
    fn HandleStructureChangedEvent(
        &self,
        sender: Ref<'_, IUIAutomationElement>,
        change: StructureChangeType,
        _: *const SAFEARRAY,
    ) -> windows::core::Result<()> {
        self.send(3, sender, json!({"changeType": change.0}));
        Ok(())
    }
}
impl IUIAutomationTextEditTextChangedEventHandler_Impl for Handler_Impl {
    fn HandleTextEditTextChangedEvent(
        &self,
        sender: Ref<'_, IUIAutomationElement>,
        change: TextEditChangeType,
        _: *const SAFEARRAY,
    ) -> windows::core::Result<()> {
        self.send(4, sender, json!({"changeType": change.0}));
        Ok(())
    }
}
impl IUIAutomationChangesEventHandler_Impl for Handler_Impl {
    fn HandleChangesEvent(
        &self,
        sender: Ref<'_, IUIAutomationElement>,
        _: *const UiaChangeInfo,
        count: i32,
    ) -> windows::core::Result<()> {
        self.send(5, sender, json!({"count": count}));
        Ok(())
    }
}

pub fn listen(tx: Sender<Signal>, controls: Receiver<bool>) {
    std::thread::spawn(move || {
        if unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_err() {
            return;
        }
        if let Err(error) = unsafe { run(&tx, controls) } {
            let _ = tx.send(Signal::UiaHooks(status(
                [false; 6],
                Some(error.to_string()),
            )));
        }
        unsafe { CoUninitialize() };
    });
}

fn status(flags: [bool; 6], error: Option<String>) -> Value {
    json!(KINDS.iter().zip(flags).map(|(&(event, description), registered)| {
        json!({"event": event, "description": description, "registered": registered, "error": error})
    }).collect::<Vec<_>>())
}

unsafe fn run(tx: &Sender<Signal>, controls: Receiver<bool>) -> windows::core::Result<()> {
    let automation: IUIAutomation =
        CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)
            .or_else(|_| CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER))?;
    let root = automation.GetRootElement()?;
    let cache = automation.CreateCacheRequest()?;
    cache.AddProperty(UIA_NamePropertyId)?;
    cache.AddProperty(UIA_ProcessIdPropertyId)?;
    let mut enabled = false;
    for requested in controls {
        if enabled == requested {
            continue;
        }
        if !requested {
            let result = automation.RemoveAllEventHandlers();
            enabled = result.is_err();
            let _ = tx.send(Signal::UiaHooks(status(
                [false; 6],
                result.err().map(|e| e.to_string()),
            )));
            continue;
        }
        enabled = true;
        let h: IUIAutomationEventHandler = Handler {
            tx: tx.clone(),
            last: Mutex::new([None; 6]),
        }
        .into();
        let registrations = [
            automation.AddAutomationEventHandler(
                UIA_Window_WindowOpenedEventId,
                &root,
                TreeScope_Subtree,
                &cache,
                &h,
            ),
            h.cast::<IUIAutomationFocusChangedEventHandler>()
                .and_then(|handler| automation.AddFocusChangedEventHandler(&cache, &handler)),
            h.cast::<IUIAutomationPropertyChangedEventHandler>()
                .and_then(|handler| {
                    automation.AddPropertyChangedEventHandlerNativeArray(
                        &root,
                        TreeScope_Subtree,
                        &cache,
                        &handler,
                        &[UIA_NamePropertyId, UIA_IsEnabledPropertyId],
                    )
                }),
            h.cast::<IUIAutomationStructureChangedEventHandler>()
                .and_then(|handler| {
                    automation.AddStructureChangedEventHandler(
                        &root,
                        TreeScope_Subtree,
                        &cache,
                        &handler,
                    )
                }),
            automation.cast::<IUIAutomation3>().and_then(|api| {
                h.cast::<IUIAutomationTextEditTextChangedEventHandler>()
                    .and_then(|handler| {
                        let mut outcome = Ok(());
                        for change in [
                            TextEditChangeType_AutoCorrect,
                            TextEditChangeType_Composition,
                            TextEditChangeType_CompositionFinalized,
                            TextEditChangeType_AutoComplete,
                        ] {
                            if let Err(error) = api.AddTextEditTextChangedEventHandler(
                                &root,
                                TreeScope_Subtree,
                                change,
                                &cache,
                                &handler,
                            ) {
                                outcome = Err(error);
                            }
                        }
                        outcome
                    })
            }),
            automation.cast::<IUIAutomation4>().and_then(|api| {
                h.cast::<IUIAutomationChangesEventHandler>()
                    .and_then(|handler| {
                        api.AddChangesEventHandler(
                            &root,
                            TreeScope_Subtree,
                            &[UIA_SummaryChangeId.0],
                            &cache,
                            &handler,
                        )
                    })
            }),
        ];
        let entries = KINDS
            .iter()
            .zip(registrations)
            .map(|(&(event, description), result)| {
                json!({"event":event,"description":description,"registered":result.is_ok(),
                "error":result.err().map(|error| error.to_string())})
            })
            .collect::<Vec<_>>();
        let _ = tx.send(Signal::UiaHooks(json!(entries)));
    }
    automation.RemoveAllEventHandlers()
}
