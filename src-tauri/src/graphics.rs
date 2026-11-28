use serde_json::{json, Value};
use windows::{
    core::Interface,
    Win32::{
        Foundation::RECT,
        Graphics::{Direct3D::D3D_DRIVER_TYPE_HARDWARE, Direct3D11::*, Dxgi::*},
    },
};

pub fn duplication() -> Result<Value, String> {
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
        )
        .map_err(|error| format!("D3D11CreateDevice: {error}"))?;
        let device = device.ok_or("D3D11 未返回设备")?;
        let dxgi: IDXGIDevice = device.cast().map_err(|error| error.to_string())?;
        let output = dxgi
            .GetAdapter()
            .and_then(|adapter| adapter.EnumOutputs(0))
            .map_err(|error| format!("EnumOutputs(0): {error}"))?;
        let output: IDXGIOutput1 = output.cast().map_err(|error| error.to_string())?;
        let stream = output
            .DuplicateOutput(&device)
            .map_err(|error| format!("DuplicateOutput: {error}"))?;
        let description = stream.GetDesc();
        let mut frame = DXGI_OUTDUPL_FRAME_INFO::default();
        let mut texture = None;
        match stream.AcquireNextFrame(300, &mut frame, &mut texture) {
            Ok(()) => {}
            Err(error) if error.code() == DXGI_ERROR_WAIT_TIMEOUT => {
                return Ok(json!({"status": "timeout", "timeoutMs": 300, "output": 0}));
            }
            Err(error) => return Err(format!("AcquireNextFrame: {error}")),
        }

        let result = metadata(&stream, &frame, &description).map(|mut metadata| {
            metadata["pointerShape"] = pointer(&stream, frame.PointerShapeBufferSize);
            if let Some(resource) = texture.as_ref() {
                metadata["gpuRoi"] = gpu_roi(&device, resource)
                    .unwrap_or_else(|error| json!({"error":error.to_string()}));
            }
            metadata
        });
        drop(texture);
        stream
            .ReleaseFrame()
            .map_err(|error| format!("ReleaseFrame: {error}"))?;
        result
    }
}

fn rectangle(rect: RECT) -> [i32; 4] {
    [rect.left, rect.top, rect.right, rect.bottom]
}

unsafe fn gpu_roi(device: &ID3D11Device, resource: &IDXGIResource) -> windows::core::Result<Value> {
    let texture: ID3D11Texture2D = resource.cast()?;
    let mut desc = D3D11_TEXTURE2D_DESC::default();
    texture.GetDesc(&mut desc);
    desc.Width = desc.Width.min(64);
    desc.Height = desc.Height.min(64);
    desc.MipLevels = 1;
    desc.ArraySize = 1;
    desc.Usage = D3D11_USAGE_STAGING;
    desc.BindFlags = 0;
    desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
    desc.MiscFlags = 0;
    let mut staging = None;
    device.CreateTexture2D(&desc, None, Some(&mut staging))?;
    let staging = staging.ok_or_else(windows::core::Error::from_win32)?;
    let context = device.GetImmediateContext()?;
    let region = D3D11_BOX {
        left: 0,
        top: 0,
        front: 0,
        right: desc.Width,
        bottom: desc.Height,
        back: 1,
    };
    context.CopySubresourceRegion(&staging, 0, 0, 0, 0, &texture, 0, Some(&region));
    let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
    context.Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
    let stride = mapped.RowPitch;
    context.Unmap(&staging, 0);
    Ok(json!({"width":desc.Width,"height":desc.Height,"rowPitch":stride}))
}

unsafe fn pointer(stream: &IDXGIOutputDuplication, bytes: u32) -> Value {
    if bytes == 0 || bytes > 1_000_000 {
        return Value::Null;
    }
    let mut data = vec![0u8; bytes as usize];
    let mut needed = 0;
    let mut shape = DXGI_OUTDUPL_POINTER_SHAPE_INFO::default();
    match stream.GetFramePointerShape(bytes, data.as_mut_ptr().cast(), &mut needed, &mut shape) {
        Ok(()) => {
            json!({"bytes":needed,"width":shape.Width,"height":shape.Height,"type":shape.Type})
        }
        Err(error) => json!({"error":error.to_string()}),
    }
}

fn metadata(
    stream: &IDXGIOutputDuplication,
    frame: &DXGI_OUTDUPL_FRAME_INFO,
    description: &DXGI_OUTDUPL_DESC,
) -> Result<Value, String> {
    let bytes = frame.TotalMetadataBufferSize;
    if bytes > 4_000_000 {
        return Err("DXGI 元数据超过此探针的内存上限".into());
    }
    let mut dirty = Vec::new();
    let mut moved = Vec::new();
    if bytes > 0 {
        let mut move_bytes = 0;
        let mut dirty_bytes = 0;
        moved.resize(
            (bytes as usize).div_ceil(size_of::<DXGI_OUTDUPL_MOVE_RECT>()),
            DXGI_OUTDUPL_MOVE_RECT::default(),
        );
        dirty.resize(
            (bytes as usize).div_ceil(size_of::<RECT>()),
            RECT::default(),
        );
        unsafe {
            stream
                .GetFrameMoveRects(bytes, moved.as_mut_ptr(), &mut move_bytes)
                .map_err(|error| format!("GetFrameMoveRects: {error}"))?;
            stream
                .GetFrameDirtyRects(bytes, dirty.as_mut_ptr(), &mut dirty_bytes)
                .map_err(|error| format!("GetFrameDirtyRects: {error}"))?;
        }
        moved.truncate(move_bytes as usize / size_of::<DXGI_OUTDUPL_MOVE_RECT>());
        dirty.truncate(dirty_bytes as usize / size_of::<RECT>());
    }
    Ok(json!({
        "status": "frame", "output": 0,
        "width": description.ModeDesc.Width, "height": description.ModeDesc.Height,
        "rotation": description.Rotation.0, "accumulatedFrames": frame.AccumulatedFrames,
        "protectedContentMasked": frame.ProtectedContentMaskedOut.as_bool(),
        "dirtyCount": dirty.len(), "moveCount": moved.len(),
        "dirtyRects": dirty.into_iter().take(12).map(rectangle).collect::<Vec<_>>(),
        "moveRects": moved.into_iter().take(12).map(|item| json!({
            "from": [item.SourcePoint.x, item.SourcePoint.y], "to": rectangle(item.DestinationRect)
        })).collect::<Vec<_>>()
    }))
}
