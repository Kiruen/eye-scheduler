# Windows 接口接入台账

以分享对话第 2–5 节及补充清单为范围。「已接入」代表代码有实际路径，验证结果以相应演示输出或测试记录为准。注册成功与应用实际发出特定事件分别验收。

| 分组 | 接口与事件 | 当前状态 | 演示或验证 |
|---|---|---|---|
| GDI | StretchBlt / GetDIBits | 已接入 | 灰度双帧、热图、OCR |
| GDI | BitBlt / PrintWindow | 待补 | 对比屏幕复制和窗口绘制 |
| DXGI | DuplicateOutput / AcquireNextFrame / ReleaseFrame / GetFrameDirtyRects / GetFrameMoveRects | 已接入 | 单帧、变化和移动矩形，已在本机调用 |
| DXGI | GetFramePointerShape | 待补 | 移动鼠标观察形状元数据 |
| WGC | GraphicsCaptureItem / Direct3D11CaptureFramePool / FrameArrived | 待补 | 窗口及显示器单帧、回调次数 |
| D3D | D3D11CreateDevice | 已接入 | DXGI 探针依赖 |
| D3D | D3D12CreateDevice / CopySubresourceRegion | 待补 | 设备能力和 GPU ROI 复制 |
| 捕获保护 | SetWindowDisplayAffinity | 间接接入 | Tauri 悬浮窗设置；待补原生 API 读回 |
| UIA | IUIAutomation / GetFocusedElement | 已接入 | 焦点控件探针，已在本机调用 |
| UIA | GetRootElement / IUIAutomationCacheRequest | 已接入 | UIA 监听的根节点作用域与缓存 |
| UIA | ElementFromHandle / ElementFromPoint / FindFirst / FindAll / IUIAutomationTreeWalker / GetCurrentPropertyValue / GetCachedPropertyValue | 待补 | 桌面语义查询实验 |
| UIA | IUIAutomationTextPattern / IUIAutomationValuePattern / IUIAutomationInvokePattern / MSAA IAccessible | 待补 | 使用本程序自有测试控件验证写入与执行 |
| UIA 事件 | AddAutomationEventHandler / AddFocusChangedEventHandler / AddPropertyChangedEventHandler / AddStructureChangedEventHandler / AddTextEditTextChangedEventHandler / AddChangesEventHandler / RemoveAllEventHandlers | 已接入，待逐类实测 | 系统事件页显示注册状态，支持注销和重新注册；文本事件受提供程序支持限制 |
| WinEvent | SetWinEventHook / UnhookWinEvent | 已接入 | 独立消息线程；事件详情与逐类播报 |
| WinEvent | EVENT_SYSTEM_FOREGROUND / EVENT_SYSTEM_DIALOGSTART / EVENT_SYSTEM_DIALOGEND | 已接入 | 系统事件页 |
| WinEvent | EVENT_OBJECT_SHOW / EVENT_OBJECT_HIDE / EVENT_OBJECT_FOCUS / EVENT_OBJECT_NAMECHANGE / EVENT_OBJECT_VALUECHANGE / EVENT_OBJECT_LOCATIONCHANGE | 已接入，待逐类实测 | 系统事件页；高频类型限频 |
| 窗口 | GetForegroundWindow / GetWindowTextW / GetClassNameW / GetWindowThreadProcessId / GetWindowRect / DwmGetWindowAttribute / IsWindowVisible / IsIconic | 已接入 | 前台窗口探针与事件详情 |
| 窗口 | QueryFullProcessImageNameW / EnumWindows / EnumChildWindows | 待补 | 进程路径及窗口层级 |
| 输入 | SetWindowsHookExW / WH_KEYBOARD_LL / WH_MOUSE_LL | 待补 | 只记录活动与事件类型 |
| 输入 | RegisterRawInputDevices / WM_INPUT / GetRawInputData / GetRawInputBuffer | 待补 | 单条和批量输入计数 |
| 输入 | GetLastInputInfo / GetCursorPos / RegisterHotKey | 已接入 | 输入探针、两枚全局热键 |
| 输入 | GetAsyncKeyState / SendInput / SetCursorPos | 待补 | 按键状态，自有测试区域中的可控动作 |
