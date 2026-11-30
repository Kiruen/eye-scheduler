use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{mpsc, Mutex},
    time::Duration,
};
use windows::{
    core::{factory, Interface, BOOL},
    Graphics::{
        Capture::*,
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
    },
    Win32::{
        Foundation::{HWND, LPARAM, RECT},
        Graphics::{Direct3D::*, Direct3D11::*, Dxgi::*},
        System::WinRT::{
            Direct3D11::*, Graphics::Capture::IGraphicsCaptureItemInterop, RoInitialize,
            RoUninitialize, RO_INIT_MULTITHREADED,
        },
        UI::WindowsAndMessaging::*,
    },
};

type Request = (Vec<isize>, mpsc::Sender<Result<Value, String>>);
static WORKER: Mutex<Option<mpsc::Sender<Request>>> = Mutex::new(None);
struct Stream(
    Direct3D11CaptureFramePool,
    GraphicsCaptureSession,
    windows::Graphics::SizeInt32,
);
impl Drop for Stream {
    fn drop(&mut self) {
        let _ = self.1.Close();
        let _ = self.0.Close();
    }
}

#[tauri::command]
pub fn simple_windows() -> Value {
    unsafe extern "system" fn collect(hwnd: HWND, arg: LPARAM) -> BOOL {
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == std::process::id() || !IsWindowVisible(hwnd).as_bool() {
            return true.into();
        }
        let style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        if style & (WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0) != 0 {
            return true.into();
        }
        let mut cloaked = 0u32;
        use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
        if DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&mut cloaked as *mut u32).cast(), 4).is_ok()
            && cloaked != 0
        {
            return true.into();
        }
        let mut title = [0; 256];
        let len = GetWindowTextW(hwnd, &mut title);
        let mut rect = RECT::default();
        if len > 0 && GetWindowRect(hwnd, &mut rect).is_ok() {
            let list = &mut *(arg.0 as *mut Vec<Value>);
            list.push(json!({"id":hwnd.0 as isize,"pid":pid,"title":String::from_utf16_lossy(&title[..len as usize]),
                "rect":[rect.left,rect.top,rect.right,rect.bottom],"minimized":IsIconic(hwnd).as_bool()}));
        }
        true.into()
    }
    let mut list = Vec::<Value>::new();
    unsafe {
        let _ = EnumWindows(Some(collect), LPARAM(&mut list as *mut _ as isize));
    }
    let click = crate::input_events::latest_click().map(|(sequence, x, y)| {
        let hwnd = unsafe {
            GetAncestor(
                WindowFromPoint(windows::Win32::Foundation::POINT { x, y }),
                GA_ROOT,
            )
        };
        json!({"sequence":sequence,"window":hwnd.0 as isize,"point":[x,y]})
    });
    json!({"windows":list,"click":click,"input":crate::native::sample().map(|s| {
        use windows::Win32::Foundation::POINT;
        let pointer = unsafe { GetAncestor(WindowFromPoint(POINT { x: s.cursor.0, y: s.cursor.1 }), GA_ROOT) };
        json!({"window":s.window,"pointerWindow":pointer.0 as isize,"cursor":s.cursor,"stamp":s.input_stamp})
    })})
}

#[tauri::command]
pub async fn simple_frames(windows: Vec<isize>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let sender = {
            let mut worker = WORKER.lock().map_err(|e| e.to_string())?;
            worker
                .get_or_insert_with(|| {
                    let (tx, rx) = mpsc::channel::<Request>();
                    std::thread::spawn(move || {
                        let initialized = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
                        if let Err(error) = initialized {
                            for (_, reply) in rx {
                                let _ = reply.send(Err(error.to_string()));
                            }
                            return;
                        }
                        run(rx);
                        unsafe {
                            RoUninitialize();
                        }
                    });
                    tx
                })
                .clone()
        };
        let (tx, rx) = mpsc::channel();
        sender.send((windows, tx)).map_err(|e| e.to_string())?;
        rx.recv_timeout(Duration::from_secs(3))
            .map_err(|e| e.to_string())?
    })
    .await
    .map_err(|e| e.to_string())?
}

fn run(rx: mpsc::Receiver<Request>) {
    let mut state: Option<(ID3D11Device, IDirect3DDevice)> = None;
    let mut streams = HashMap::<isize, Stream>::new();
    for (ids, reply) in rx {
        let result = (|| -> Result<Value, String> {
            streams.retain(|id, _| ids.contains(id));
            if ids.is_empty() {
                state = None;
                return Ok(json!([]));
            }
            if state.is_none() {
                state = Some(device().map_err(|e| e.to_string())?);
            }
            let (device, winrt) = state.as_ref().unwrap();
            let mut output = Vec::new();
            for id in ids {
                let result = (|| {
                    let hwnd = HWND(id as *mut _);
                    if !unsafe { IsWindow(Some(hwnd)).as_bool() && !IsIconic(hwnd).as_bool() } {
                        streams.remove(&id);
                        return Err("窗口已关闭或最小化".into());
                    }
                    if let std::collections::hash_map::Entry::Vacant(entry) = streams.entry(id) {
                        entry.insert(open(hwnd, winrt).map_err(|e| e.to_string())?);
                    }
                    let Some(stream) = streams.get_mut(&id) else {
                        return Ok(None);
                    };
                    let mut latest = None;
                    for _ in 0..2 {
                        if let Ok(frame) = stream.0.TryGetNextFrame() {
                            latest = Some(frame);
                        } else {
                            break;
                        }
                    }
                    let Some(frame) = latest else {
                        return Ok(None);
                    };
                    let size = frame.ContentSize().map_err(|e| e.to_string())?;
                    if size.Width > 0 && size.Height > 0 && size != stream.2 {
                        let _ = frame.Close();
                        stream
                            .0
                            .Recreate(winrt, DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, size)
                            .map_err(|e| e.to_string())?;
                        stream.2 = size;
                        return Ok(None);
                    }
                    let result = pixels(device, &frame, size.Width, size.Height);
                    let _ = frame.Close();
                    result.map(Some)
                })();
                match result {
                    Ok(Some((image, w, h))) => {
                        output.push(json!({"id":id,"image":image,"width":w,"height":h}))
                    }
                    Ok(None) => {}
                    Err(error) => {
                        streams.remove(&id);
                        output.push(json!({"id":id,"error":error}));
                    }
                }
            }
            Ok(json!(output))
        })();
        let _ = reply.send(result);
    }
}

fn device() -> windows::core::Result<(ID3D11Device, IDirect3DDevice)> {
    unsafe {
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
        let device: ID3D11Device = device.ok_or_else(windows::core::Error::from_win32)?;
        let dxgi: IDXGIDevice = device.cast()?;
        let winrt = CreateDirect3D11DeviceFromDXGIDevice(&dxgi)?.cast()?;
        Ok((device, winrt))
    }
}

fn open(hwnd: HWND, device: &IDirect3DDevice) -> windows::core::Result<Stream> {
    let interop = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
    let item: GraphicsCaptureItem = unsafe { interop.CreateForWindow(hwnd)? };
    let size = item.Size()?;
    let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
        device,
        DirectXPixelFormat::B8G8R8A8UIntNormalized,
        2,
        size,
    )?;
    let session = pool.CreateCaptureSession(&item)?;
    let _ = session.SetIsCursorCaptureEnabled(false);
    session.StartCapture()?;
    Ok(Stream(pool, session, size))
}

fn pixels(
    device: &ID3D11Device,
    frame: &Direct3D11CaptureFrame,
    width: i32,
    height: i32,
) -> Result<(String, usize, usize), String> {
    let capture = || -> windows::core::Result<_> {
        unsafe {
            let surface: IDirect3DDxgiInterfaceAccess = frame.Surface()?.cast()?;
            let texture: ID3D11Texture2D = surface.GetInterface()?;
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            texture.GetDesc(&mut desc);
            let w = (width.max(1) as usize).min(desc.Width as usize);
            let h = (height.max(1) as usize).min(desc.Height as usize);
            if desc.Width == 0 || desc.Height == 0 {
                return Err(windows::core::Error::from_win32());
            }
            desc.Usage = D3D11_USAGE_STAGING;
            desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            desc.BindFlags = 0;
            desc.MiscFlags = 0;
            let mut staging = None;
            device.CreateTexture2D(&desc, None, Some(&mut staging))?;
            let staging = staging.ok_or_else(windows::core::Error::from_win32)?;
            let context = device.GetImmediateContext()?;
            context.CopyResource(&staging, &texture);
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            context.Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut map))?;
            let scale = (w.max(h) as f64 / 1440.0).max(1.0);
            let (ow, oh) = (
                ((w as f64 / scale).round() as usize).max(1),
                ((h as f64 / scale).round() as usize).max(1),
            );
            let mut rgb = Vec::with_capacity(ow * oh * 3);
            for y in 0..oh {
                let row = (map.pData as *const u8).add((y * h / oh) * map.RowPitch as usize);
                for x in 0..ow {
                    let px = row.add((x * w / ow) * 4);
                    rgb.extend_from_slice(&[*px.add(2), *px.add(1), *px]);
                }
            }
            context.Unmap(&staging, 0);
            Ok((rgb, ow, oh))
        }
    };
    let (rgb, w, h) = capture().map_err(|e| e.to_string())?;
    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, w as u32, h as u32);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_compression(png::Compression::Fast);
        encoder
            .write_header()
            .and_then(|mut out| out.write_image_data(&rgb))
            .map_err(|e| e.to_string())?;
    }
    Ok((STANDARD.encode(png), w, h))
}

#[cfg(test)]
#[test]
#[ignore = "requires an interactive desktop and an available background window"]
fn background_capture_smoke() {
    let foreground = unsafe { GetForegroundWindow().0 as isize };
    let info = simple_windows();
    let ids = info["windows"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|window| window["minimized"] == false)
        .filter_map(|window| window["id"].as_i64().map(|id| id as isize))
        .filter(|&id| id != foreground)
        .take(6)
        .collect::<Vec<_>>();
    assert!(!ids.is_empty());
    let (tx, rx) = mpsc::channel();
    let worker = std::thread::spawn(move || {
        unsafe {
            RoInitialize(RO_INIT_MULTITHREADED).unwrap();
        }
        run(rx);
        unsafe {
            RoUninitialize();
        }
    });
    let read = || {
        let (reply, result) = mpsc::channel();
        tx.send((ids.clone(), reply)).unwrap();
        result
            .recv_timeout(Duration::from_secs(8))
            .unwrap()
            .unwrap()
    };
    let _ = read();
    std::thread::sleep(Duration::from_millis(500));
    let start = std::time::Instant::now();
    let images = read();
    let count = images
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item["image"].is_string())
        .count();
    assert!(count > 0, "no background WGC frames returned");
    println!(
        "{} background frames from {} selected in {} ms",
        count,
        ids.len(),
        start.elapsed().as_millis()
    );
    drop(tx);
    worker.join().unwrap();
}
