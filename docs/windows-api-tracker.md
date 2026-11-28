# Windows 接口接入台账

以分享对话第 2–5 节及补充清单为范围。「已接入」代表代码有实际路径，验证结果以相应演示输出或测试记录为准。注册成功与应用实际发出特定事件分别验收。

| 分组 | 接口与事件 | 当前状态 | 演示或验证 |
|---|---|---|---|
| GDI | StretchBlt / GetDIBits | 已接入 | 灰度双帧、热图、OCR |
| GDI | BitBlt / PrintWindow | 已接入 | 「屏幕块复制」「窗口绘制」探针，显示尺寸和像素样本 |
| DXGI | DuplicateOutput / AcquireNextFrame / ReleaseFrame / GetFrameDirtyRects / GetFrameMoveRects | 已接入 | 单帧、变化和移动矩形，已在本机调用 |
| DXGI | GetFramePointerShape | 已接入 | DXGI 探针。仅当该帧携带形状变更才有数据 |
| WGC | GraphicsCaptureItem / Direct3D11CaptureFramePool / FrameArrived | 已接入 | 窗口与显示器探针，收到 FrameArrived 后进入事件页 |
| D3D | D3D11CreateDevice | 已接入 | DXGI 探针依赖 |
| D3D | D3D12CreateDevice / CopySubresourceRegion | 已接入 | D3D12 设备查询，DXGI 探针中的 D3D11 局部复制及读回 |
| 捕获保护 | SetWindowDisplayAffinity | 已接入 | 悬浮窗捕获保护探针直接调用并读回原生设置 |
| UIA | IUIAutomation / GetFocusedElement | 已接入 | 焦点控件探针，已在本机调用 |
| UIA | GetRootElement / IUIAutomationCacheRequest | 已接入 | UIA 监听的根节点作用域与缓存 |
| UIA | ElementFromHandle / ElementFromPoint / FindFirst / FindAll / IUIAutomationTreeWalker / GetCurrentPropertyValue / GetCachedPropertyValue | 已接入 | 「语义树与模式」显示前台、光标、焦点、父子和缓存读回 |
| UIA | IUIAutomationTextPattern / IUIAutomationValuePattern / IUIAutomationInvokePattern / MSAA IAccessible | 已接入 | 只读探针显示 Text/Value/Invoke/MSAA 可用性；写入和 Invoke 使用本程序测试控件 |
| UIA 事件 | AddAutomationEventHandler / AddFocusChangedEventHandler / AddPropertyChangedEventHandler / AddStructureChangedEventHandler / AddTextEditTextChangedEventHandler / AddChangesEventHandler / RemoveAllEventHandlers | 已接入，待逐类实测 | 系统事件页显示注册状态，支持注销和重新注册；文本事件受提供程序支持限制 |
| WinEvent | SetWinEventHook / UnhookWinEvent | 已接入 | 独立消息线程；事件详情与逐类播报 |
| WinEvent | EVENT_SYSTEM_FOREGROUND / EVENT_SYSTEM_DIALOGSTART / EVENT_SYSTEM_DIALOGEND | 已接入 | 系统事件页 |
| WinEvent | EVENT_OBJECT_SHOW / EVENT_OBJECT_HIDE / EVENT_OBJECT_FOCUS / EVENT_OBJECT_NAMECHANGE / EVENT_OBJECT_VALUECHANGE / EVENT_OBJECT_LOCATIONCHANGE | 已接入，待逐类实测 | 系统事件页；高频类型限频 |
| 窗口 | GetForegroundWindow / GetWindowTextW / GetClassNameW / GetWindowThreadProcessId / GetWindowRect / DwmGetWindowAttribute / IsWindowVisible / IsIconic | 已接入 | 前台窗口探针与事件详情 |
| 窗口 | QueryFullProcessImageNameW / EnumWindows / EnumChildWindows | 已接入 | 「窗口层级与路径」查询，顶层与子窗口最多各显示 32 个 |
| 输入 | SetWindowsHookExW / WH_KEYBOARD_LL / WH_MOUSE_LL | 已接入 | 系统事件页，只记录活动类型 |
| 输入 | RegisterRawInputDevices / WM_INPUT / GetRawInputData / GetRawInputBuffer | 已接入 | 隐藏窗口接收 WM_INPUT，展示单条输入的设备类别和批量条数 |
| 输入 | GetLastInputInfo / GetCursorPos / RegisterHotKey | 已接入 | 输入探针、两枚全局热键 |
| 输入 | GetAsyncKeyState / SendInput / SetCursorPos | 已接入 | 修饰键状态和本程序前台的 F24 测试，恢复同一光标位置 |

### 推荐验收顺序

1. **接口实测**设置 0–60 秒延迟，点击接口，倒计时内把目标窗口切到前台。切换面板或点取消可撤销待执行调用。输入模拟和 UIA 执行仅允许本程序处于前台。
2. **系统事件**切换外部窗口、打开及关闭原生对话框、切换焦点、改变窗口位置。展开事件查看 HWND、对象与子对象 ID、进程与线程、系统时间和可获得的属性。按「注销」及「注册」验证 WinEvent 和 UIA 生命周期。
3. UIA TextEdit 报告自动更正、组合、组合提交与自动补全类变更，Changes 订阅摘要变更。普通键入及对方提供程序未实现时没有对应回调。是否触发以事件页观察为准。
4. **画面与模型**先跑 OCR 样例，再用热点文字采集主屏。倒计时结束后在两秒内切换文字区域。帧差选择热点，黄框表示复采样区域。可查看识别行、置信度、模型加载与推理耗时，也可播报。
5. **语音设置**用短中文文本逐个试听角色，分别打开所需的业务状态播报或系统事件播报。实时提示音继续走原有 Rust 路径。

高频事件做采样限流，回放页显示最近事件。UIA 语义依赖目标应用在当前权限级别提供的辅助功能信息。屏幕捕获结果还受系统版本、GPU、保护窗口和会话条件影响。

### 本机验证记录

- Windows 本机完成 9 类 WinEvent、6 类 UIA、低级键鼠及 Raw Input 的注册检查，并验证了 WinEvent 和 UIA 的注销状态。UIA 先用 CUIAutomation8，旧版 COM 类仅作兼容回退。
- 捕获探针收到 2560×1440 WGC 显示器帧。DXGI 返回 28×28 指针形状和 64×64 GPU ROI，D3D12 设备创建成功。
- 中文 OCR 样例使用发布目录内的 PP-OCRv6 small 检测与识别模型。Kokoro 使用发布目录内的 INT8 权重合成中文 WAV。
- 这些记录验证了注册和代表性实际调用。依赖目标提供程序的 UIA 事件，尤其文本编辑和摘要变化，还要在相应应用产生真实内容变化时观察交付。

### 发布版界面验收

已在发布版打开语音设置、画面与模型和系统事件页。Kokoro 试听返回「离线合成已播放」。OCR 样例按界面设置延迟 3 秒执行，识别出「构建完成，请查看测试结果」，单次 CPU 首轮测量约 1.27 秒，含模型会话的惰性初始化。系统事件页显示各类注册状态和现场事件。
