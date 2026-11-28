use serde_json::{json, Value};
use std::{sync::mpsc, time::Duration};
use windows::{
    core::{factory, IInspectable, Interface},
    Foundation::TypedEventHandler,
    Graphics::{
        Capture::*,
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
    },
    Win32::{
        Graphics::{
            Direct3D::*,
            Direct3D11::*,
            Direct3D12::*,
            Dxgi::*,
            Gdi::{MonitorFromWindow, MONITOR_DEFAULTTONEAREST},
        },
        System::WinRT::{
            Direct3D11::CreateDirect3D11DeviceFromDXGIDevice,
            Graphics::Capture::IGraphicsCaptureItemInterop, RoInitialize, RoUninitialize,
            RO_INIT_MULTITHREADED,
        },
        UI::WindowsAndMessaging::GetForegroundWindow,
    },
};

struct Runtime;
impl Drop for Runtime {
    fn drop(&mut self) {
        unsafe { RoUninitialize() }
    }
}

pub fn capture(monitor: bool) -> Result<Value, String> {
    capture_once(monitor).map_err(|error| error.to_string())
}

fn capture_once(monitor: bool) -> windows::core::Result<Value> {
    unsafe {
        RoInitialize(RO_INIT_MULTITHREADED)?;
        let _runtime = Runtime;
        let interop = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
        let hwnd = GetForegroundWindow();
        let item: GraphicsCaptureItem = if monitor {
            interop.CreateForMonitor(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST))?
        } else {
            interop.CreateForWindow(hwnd)?
        };
        let mut device = None;
        D3D11CreateDevice(
            None::<&IDXGIAdapter>,
            D3D_DRIVER_TYPE_HARDWARE,
            Default::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            None,
        )?;
        let native: IDXGIDevice = device
            .ok_or_else(windows::core::Error::from_win32)?
            .cast()?;
        let winrt: IDirect3DDevice = CreateDirect3D11DeviceFromDXGIDevice(&native)?.cast()?;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
            &winrt,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            2,
            item.Size()?,
        )?;
        let session = pool.CreateCaptureSession(&item)?;
        let (tx, rx) = mpsc::sync_channel(1);
        let handler =
            TypedEventHandler::<Direct3D11CaptureFramePool, IInspectable>::new(move |_, _| {
                let _ = tx.try_send(());
                Ok(())
            });
        let token = pool.FrameArrived(&handler)?;
        let result = (|| {
            session.StartCapture()?;
            if rx.recv_timeout(Duration::from_secs(2)).is_err() {
                return Ok(json!({"status":"timeout", "monitor":monitor}));
            }
            let frame = pool.TryGetNextFrame()?;
            let size = frame.ContentSize()?;
            frame.Close()?;
            Ok(
                json!({"status":"frame","width":size.Width,"height":size.Height,
                "monitor":monitor,"frameArrived":true,"name":item.DisplayName()?.to_string()}),
            )
        })();
        let _ = pool.RemoveFrameArrived(token);
        let _ = session.Close();
        let _ = pool.Close();
        result
    }
}

pub fn d3d12() -> Result<Value, String> {
    unsafe {
        let mut device: Option<ID3D12Device> = None;
        D3D12CreateDevice(
            None::<&windows::core::IUnknown>,
            D3D_FEATURE_LEVEL_11_0,
            &mut device,
        )
        .map_err(|error| error.to_string())?;
        Ok(
            json!({"deviceCreated": device.is_some(), "minFeatureLevel": "11_0",
            "nodeCount":device.map(|device| device.GetNodeCount())}),
        )
    }
}
