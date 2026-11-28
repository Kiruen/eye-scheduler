# Windows 视觉调度器技术方案

来源为分享对话《水墨屏适用性分析》中关于拟盲办公、按需视觉参与、低延迟桌面感知及 Tauri 2 的几个问题。本文把其中的接口归入可运行的原型和后续集成项，并明确测量边界。[分享对话](https://chatgpt.com/share/6b0a7416-b318-83ee-a46e-474c2ed9e144)

## 1. 运行流程

~~~mermaid
flowchart LR
    App["场景回放或手动等待确认"] --> Engine["Rust 状态机"]
    Windows["窗口、对话框、输入、全局热键"] --> Engine
    Engine --> Overlay["Tauri 闭眼悬浮窗"]
    Engine --> Audio["Win32 异步提示音"]
    Engine --> UI["面板状态、时间线和延迟"]
    Probe["UIA、GDI、显示器、协议探针"] --> UI
~~~

| 状态 | 进入条件 | 离开条件 |
| --- | --- | --- |
| 保持睁眼 | 初始、未知、唤醒后 | 有明确等待信号，进入候选 |
| 确认等待 | 演示等待事件，或实时模式下用户用热键授权当前窗口 | 等待至少 2 秒。实时模式同时要求系统输入空闲至少 2 秒 |
| 可以闭眼 | 候选条件满足 | 硬信号触发接管，最长 12 秒后自动结束 |

演示模式由面板或 Codex JSON-RPC 样例驱动，允许点击演示按钮而不把点击本身解释为桌面唤醒。实时桌面以当前 HWND 为作用域，键鼠活动、前台变化、WinEvent 系统对话框、手动接管与超时可以撤回提示。按键时间戳和指针位置约每 35 ms 采样，窗口事件通过回调先行投递。对话框事件只覆盖会发出该 WinEvent 的窗口，应用内网页弹层要由应用适配或 UIA 补充。未知状态保持睁眼，空闲本身不会进入候选状态。

生产版可给每条应用证据绑定应用实例、窗口、线程、回合、接收时间与过期时间。仅接受当前作用域内且仍新鲜的等待证据。收到审批、错误、完成、连接丢失、序号跳变或用户接管时，立即使旧等待证据失效。后续的等待提示由新证据重新开启。全屏或桌面切换、多屏 DPI、锁屏恢复和进程退出也应纳入验收。原型的 2 秒及 12 秒是可观察的工程参数。

### 线程与数据

- Tauri UI 处理窗口与面板事件。Rust 调度线程接收 WinEvent 消息和热键、采样输入、请求声音及变更悬浮窗。用户发起的命令通过 invoke，面板接收 scheduler 事件。
- 独立的 Win32 消息循环注册窗口钩子与热键。UIA 单次查询在后台 COM MTA 执行。生产版宜把 UIA 监听注册、缓存及注销集中到独立、无窗口的 MTA 线程，并限制失去响应的提供程序对实时通路的影响。[Microsoft UIA 线程说明](https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-threading)
- 截图和应用协议探针独立执行。连续捕获扩展可采用有界队列，只保留最新帧。像素变化只作佐证，不触发闭眼。
- 悬浮窗不抢焦点、置顶、穿透鼠标，并请求捕获保护。生产采集侧仍应按悬浮窗物理坐标屏蔽 ROI，实际验证所选后端和 OS 版本对排除窗口的效果。[SetWindowDisplayAffinity](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwindowdisplayaffinity)
- 原型只保留内存状态、有限时间线与采样结果。显示控件名或窗口标题可能涉及当前桌面内容。后续若需要统计，SQLite 可只记录原因码、聚合时长和耗时分位数。实际闭眼时长需要独立观测来源。

## 2. Windows API 与 Tauri 2

Tauri 2 提供窗口层和命令桥接。Win32、COM、WinRT 或 DirectX 接口由 Rust 调用，原生库也可用 FFI 或本地 sidecar。下表的「已接」表示原型有实际调用路径。「候选」表示接口可通过相应集成方式调用，仍需按系统版本、驱动、程序权限和封装策略实测。[Tauri 调用 Rust](https://v2.tauri.app/develop/calling-rust/) · [Rust for Windows](https://microsoft.github.io/windows-docs-rs/)

### 窗口、输入与语义

| 状态 | API | 接入和边界 |
| --- | --- | --- |
| 已接 | GetForegroundWindow、GetWindowTextW、GetClassNameW、GetWindowThreadProcessId、GetWindowRect、DwmGetWindowAttribute、IsWindowVisible、IsIconic | Win32/DWM，返回标题、类、PID、边界。DWM 失败时回退 GetWindowRect，两者的 DPI 坐标语义需分别验证 |
| 已接 | SetWinEventHook、UnhookWinEvent、EVENT_SYSTEM_FOREGROUND、EVENT_SYSTEM_DIALOGSTART | Win32 消息线程，进程外回调，跳过自身窗口，面板显示注册与最后事件。[SetWinEventHook](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwineventhook) |
| 候选 | EVENT_SYSTEM_DIALOGEND、EVENT_OBJECT_SHOW/HIDE/FOCUS/NAMECHANGE/VALUECHANGE/LOCATIONCHANGE | 按窗口、对象 ID 和来源去重，先确认目标应用实际发送哪些事件 |
| 已接 | GetLastInputInfo、GetCursorPos、GetTickCount | 当前交互会话，比较最后输入时间戳和光标位置；原型不收集键值 |
| 已接 | RegisterHotKey、UnregisterHotKey、WM_HOTKEY | Win32 注册，面板反馈冲突；可替换为 Tauri Global Shortcut 插件。[全局快捷键插件](https://v2.tauri.app/plugin/global-shortcut/) |
| 候选 | RegisterRawInputDevices、WM_INPUT、GetRawInputData、GetRawInputBuffer | 比采样粒度更细，适合需要键鼠即时唤醒时接入；聚合活动即可。[Raw Input](https://learn.microsoft.com/en-us/windows/win32/inputdev/raw-input) |
| 候选 | SetWindowsHookExW、WH_KEYBOARD_LL、WH_MOUSE_LL、GetAsyncKeyState | 可获得低级事件或查询按键状态。需要考虑消息循环、回调超时和权限差异 |
| 候选 | EnumWindows、EnumChildWindows、QueryFullProcessImageNameW | 枚举窗口和查询进程路径；按进程使用适当访问权限 |
| 已接 | IUIAutomation、GetFocusedElement、CurrentName、CurrentControlType、CurrentFrameworkId、CurrentProcessId、CurrentBoundingRectangle | UIA 焦点接口探针，只读 |
| 候选 | GetRootElement、ElementFromHandle、ElementFromPoint、FindFirst、FindAll、IUIAutomationTreeWalker、IUIAutomationCacheRequest、GetCurrentPropertyValue、GetCachedPropertyValue | 优先聚焦指定窗口或控件，用 BuildCache 变体减少跨进程往返，限制全树遍历 |
| 候选 | IUIAutomationTextPattern、IUIAutomationValuePattern、IUIAutomationInvokePattern、MSAA / IAccessible | 文本、值与控件操作能力；本项目的感知路径只需读取，网页自绘控件的供给质量需验证 |
| 候选 | AddAutomationEventHandler、AddFocusChangedEventHandler、AddPropertyChangedEventHandler、AddStructureChangedEventHandler、AddTextEditTextChangedEventHandler、AddChangesEventHandler、RemoveAllEventHandlers | 按应用订阅并在注册线程注销。[IUIAutomation 接口](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nn-uiautomationclient-iuiautomation) |
| 可调用 | SendInput、SetCursorPos | 属于桌面动作执行能力，调度器只观察和提醒。跨完整性级别受 UIPI 约束。[SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput) |

### 屏幕、悬浮窗与多媒体

| 状态 | API | 接入和边界 |
| --- | --- | --- |
| 已接 | GetDC、StretchBlt、GetDIBits | GDI 主屏单次探针，取得 96×54 的灰度帧对，本地绘制热图 |
| 候选 | BitBlt、PrintWindow | 传统截图基线。PrintWindow 依赖应用处理绘制请求，可能阻塞，适合独立线程测试 |
| 已接单帧探针 | IDXGIOutput1::DuplicateOutput、AcquireNextFrame、ReleaseFrame、GetFrameDirtyRects、GetFrameMoveRects | 测试默认适配器的首个输出，最多等待 300 ms，仅展示元数据和矩形。连续版可增加 GetFramePointerShape，先处理 move rect 再处理 dirty rect，并遇到 DXGI_ERROR_ACCESS_LOST 时重建。[Desktop Duplication API](https://learn.microsoft.com/en-us/windows/win32/direct3ddxgi/desktop-dup-api) |
| 候选 | Windows.Graphics.Capture、GraphicsCaptureItem、Direct3D11CaptureFramePool、FrameArrived、IGraphicsCaptureItemInterop | WinRT + D3D11 抓窗口或显示器。验证系统选择器、窗口缩放与后端生命周期。[Windows Graphics Capture](https://learn.microsoft.com/en-us/windows/apps/develop/media-authoring-processing/screen-capture) |
| 候选 | Direct3D 11/12、CopySubresourceRegion | ROI 可先在 GPU 裁剪，再按需要读回，比较跨适配器与 CPU 拷贝成本 |
| 已接 | Tauri 窗口配置、set_ignore_cursor_events、set_content_protected、available_monitors、set_always_on_top、is_always_on_top | 闭眼提示窗口保持置顶、透明、无框和不可聚焦。主面板置顶由显式开关控制，切换后读取系统窗口状态。探针返回显示器位置与缩放。[Tauri WebviewWindow](https://v2.tauri.app/reference/javascript/api/namespacewebviewwindow/) |
| 候选 | WebviewWindowBuilder、set_focusable、set_skip_taskbar、hwnd、SetWindowLongPtrW、SetWindowDisplayAffinity、UpdateLayeredWindow、Direct2D、DirectComposition | 动态创建与定位、原生窗口样式及合成。原型用静态窗口配置与 Tauri 捕获保护接口 |
| 已接 | PlaySoundW | 异步播放内置 PCM 双音。返回值表示请求是否受理 |
| 已接端点探针 | WASAPI IMMDeviceEnumerator、IAudioClient::GetDevicePeriod | 展示默认输出端点的常规周期和最小周期。IAudioClient3、IAudioRenderClient、MMCSS 和设备切换属于后续预热与低延迟播放实现。[Windows 低延迟音频](https://learn.microsoft.com/en-us/windows-hardware/drivers/audio/low-latency-audio) |
| 候选 | SAPI / ISpVoice、Windows.Media.SpeechSynthesis | TTS 独立于紧急唤醒，语音队列可按优先级取消 |
| 候选 | Media Foundation、Windows.Media.Capture | 可选摄像头采集，按授权启用；原型无摄像头依赖 |
| 候选 | WM_SYSCOMMAND / SC_MONITORPOWER、SetThreadExecutionState | 显示器电源与系统执行状态接口，调用有桌面与设备副作用，原型仅显示提示 |
| 已接 | QueryPerformanceCounter / QueryPerformanceFrequency、Rust Instant | 独立时钟实测，延迟使用单调时钟，QPC ticks 用十进制字符串保留精度 |
| 候选 | ETW / TDH | 分析事件、采集或音频链路耗时。采集时选择已知 provider 并限制会话开销 |

按需启用的 windows-rs feature 包括 Win32_Foundation、Win32_UI_WindowsAndMessaging、Win32_UI_Accessibility、Win32_UI_Input、Win32_UI_Input_KeyboardAndMouse、Win32_Graphics_Gdi、Win32_Graphics_Dwm、Win32_Graphics_Dxgi / Dxgi_Common、Win32_Graphics_Direct3D / Direct3D11 / Direct3D12 / Direct2D / DirectComposition、Win32_System_Com / WinRT / Threading / SystemInformation / Performance / Power / Diagnostics_Etw、Win32_Media_Audio / Multimedia / MediaFoundation / Speech，以及 Graphics_Capture、Graphics_DirectX_Direct3D11、Media_Ocr、Media_Capture、Media_SpeechSynthesis。原型启用项以 Cargo.toml 为准。

## 3. 应用级协议与本机探针

| 接口 | 建议接入 | 原型状态 |
| --- | --- | --- |
| Codex App Server | stdio 传输 JSON Lines。initialize → initialized。跟踪 turn/started、turn/completed 和 item/commandExecution/requestApproval、item/fileChange/requestApproval、item/permissions/requestApproval、item/tool/requestUserInput，核对本机版本 schema，并只观察受支持的会话 | 面板启动独立本机进程完成握手。样例回放走同一 Rust 解析函数，独立于该握手会话。既有 Codex 桌面会话状态尚未接入。[Codex App Server](https://learn.chatgpt.com/docs/app-server) |
| VS Code Extension API | 监听 onDidStartTaskProcess、onDidEndTaskProcess、onDidStartDebugSession、onDidTerminateDebugSession；扩展用命名管道向 Rust 发送范围化事件 | 候选。[VS Code API](https://code.visualstudio.com/api/references/vscode-api) |
| DOM MutationObserver / CDP / AX Tree | 浏览器扩展观察受支持页面的业务 DOM；开发探针可用 CDP WebSocket 和 Accessibility.getFullAXTree，限定已授权目标配置 | 候选。[Chrome DevTools Protocol](https://chromedevtools.github.io/devtools-protocol/) |
| Playwright / MCP | 本地 sidecar 可获取指定页面状态。MCP 仅使用应用实际公开的工具和资源；协议可用性按应用验证 | 候选。[Playwright](https://playwright.dev/docs/intro) · [MCP 规范](https://modelcontextprotocol.io/specification/) |
| 本地 IPC | Windows Named Pipe，或只绑定 loopback 的 WebSocket，使用固定消息 schema 与连接授权 | 当前原型用 Tauri 命令与应用内 Rust 消息通道 |

后续扩展的最小事件字段可用 source、instanceId、windowId、taskId、sequence、kind。Rust 接收时写入单调时钟。应用原生状态映射需区分「后台进行中」「正在等待人」「完成」「失败」「连接丢失」，审批优先于任何模型评分。Codex 审批属于服务端请求，完整客户端必须处理对应请求生命周期。当前握手与回放探针没有执行回合或审批操作。

## 4. 轻量模型和传统视觉

| 优先级 | 候选 | 输入、产出和集成 |
| --- | --- | --- |
| 首选基线 | 帧差、模板匹配、进度条像素检测 | 用 OpenCV absdiff / matchTemplate，或 Rust 里计算绝对差。输入为 ROI 灰度图。原型已有帧差、阈值、热图和合成样例，模型权重需求为零 |
| 首选学习模型 | Logistic Regression、LightGBM 小树、XGBoost 小树 | 输入应用类型、键鼠空闲、任务状态、弹窗证据、变化面积、文本增长等表格特征。输出视觉需求分数与不确定度。LightGBM C API 提供加载和预测；从 CPU 单样本开始。[LightGBM](https://lightgbm.readthedocs.io/en/stable/C-API.html) · [XGBoost](https://xgboost.readthedocs.io/en/stable/c.html) |
| 局部画面 | MobileNetV3-Small、自训练小型 CNN | 在固定 ROI 上预测「生成中、审批、错误、完成、其它」。可从 Torchvision 骨干微调，导出 ONNX；原始 ImageNet 分类权重只能作迁移起点。[MobileNetV3](https://docs.pytorch.org/vision/stable/models/mobilenetv3.html) |
| 跨布局定位 | YOLO11n 或自训练轻量检测器 | 画面找按钮、进度条、对话框。训练需要桌面截图标注，多种主题、字号和 DPI；验证具体代码与权重的发布许可。[YOLO11](https://docs.ultralytics.com/models/yolo11/) |
| 时序分类 | 一维 TCN / 小 GRU | 输入数百毫秒至数秒的事件、滚动与帧差连续特征；应用事件与 UIA 基线不足时再验证收益 |
| OCR | PP-OCRv5 mobile / RapidOCR、Windows.Media.Ocr | 对小范围稳定 ROI OCR；OCR 是文字证据，不提供任务意图。WinRT OCR 需实际验证包身份、语言支持和分辨率约束。[PaddleOCR](https://www.paddleocr.ai/latest/en/version3.x/pipeline_usage/OCR.html) · [Windows OCR](https://learn.microsoft.com/en-us/uwp/api/windows.media.ocr.ocrengine) |
| 可选音频 | Whisper tiny/base 多语种、FunASR Paraformer、Piper 或 SAPI | 语音命令与播报用异步通路。CosyVoice 可作音质对照，先测冷启动和并发占用。[Whisper](https://github.com/openai/whisper) · [FunASR](https://github.com/modelscope/FunASR) · [Piper](https://github.com/OHF-Voice/piper1-gpl) · [CosyVoice](https://github.com/FunAudioLLM/CosyVoice) |
| 可选闭眼核对 | MediaPipe Face Landmarker | 用面部关键点或 blendshape 加校准、滞回与丢帧判断。可作为实验数据源，记录遮挡和光照下的缺失率。[Face Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker) |
| 离线语义与标注 | OmniParser V2、UI-TARS、GUI-Actor 或视觉语言模型 | 用于复盘难例、定位控件和辅助产出训练标签，与快速唤醒逻辑解耦。[OmniParser](https://github.com/microsoft/OmniParser) · [UI-TARS](https://github.com/bytedance/UI-TARS) · [GUI-Actor](https://github.com/microsoft/GUI-Actor) |

先测 ONNX Runtime CPU EP。以同一 ROI、batch=1 和同一测试组对比 FP32 与 INT8；再按目标硬件评估 DirectML、Windows ML、CUDA 或 TensorRT 接入。耗时包含变换、拷贝、推理和后处理，分别记录冷启动和热路径。DirectML/其他 EP 的设备或算子限制要按固定版本验证。[ORT 量化](https://onnxruntime.ai/docs/performance/model-optimizations/quantization.html) · [DirectML EP](https://onnxruntime.ai/docs/execution-providers/DirectML-ExecutionProvider.html)

评估数据按会话与应用切分，防止临近帧同时落入训练和测试。首要指标为需要睁眼时误提示休息的频率、关键事件漏报率及超时恢复。其次记录每小时提示次数、可用休息窗口及 P50/P95/P99。应用事件、窗口切换、人工确认和用户接管优先级高于模型。先以影子模式记录模型建议，再考虑影响提示。

## 5. 验证口径

| 测量 | 含义 | 试验设计 |
| --- | --- | --- |
| 状态机基准 | 2,000 次唤醒状态转换的 P50/P95/P99，单位 µs | 面板「状态机基准」；固定构建模式，区分 CPU 状态，适合比较代码版本 |
| 事件到音频请求返回 | 从 Rust 事件标记到 PlaySoundW 异步调用返回 | 面板记录接收时钟、调度与请求；轮询型输入从本进程首次观察时计起 |
| 系统事件到实际出声 | 用户感知的全链路时延 | 用可记录触发源时刻的测试程序，加 WASAPI loopback 或麦克风/外部回录；测至少 100 次，附设备、采样率、模式、P50/P95/P99 |
| 截图与模型 | 采样周期、冷/热延迟、变化可视化、漏检和误判 | 当前 GDI 探针有固定 90 ms 帧间间隔，结果耗时含该间隔。DXGI/WGC 候选需分别测静态、动画、遮挡、跨屏、远程桌面与设备重置 |
| 保持唤醒可靠 | 取消候选、只发一次声音、提示超时、输入丢失 | 分别测试审批、完成、对话框、键鼠、前台变更、长等待，以及热键被占和输出设备不可用的情况 |

适用设计目标为状态融合小于 5 ms、事件到实际出声 P95 小于 100 ms。其一是 CPU 计算预算，其二要在具体音频端点上用外部观测验证。常规 Windows 桌面调度时延受负载、设备及线程调度影响。

### 本机结果

在 Windows x64、Rust 1.100.1、Tauri 2.12.7 上完成发布构建。状态机与 JSON-RPC 回放共 4 个测试通过。原生冒烟测试确认 Win32/DWM、键鼠采样、UI Automation、GDI、DXGI、WASAPI、PlaySoundW、QPC 和 Codex App Server 的调用路径。DXGI 返回 2560×1440 的首帧及一个覆盖全屏的 dirty rect。WASAPI 报告默认周期 10 ms、最小周期 3 ms。PlaySoundW 接受了内置提示音的播放请求。默认合成画面差分为 15.4%。主面板置顶开关在发布版界面已观察到开启状态。

相关工程参考取结构设计对照。DXcam / windows-capture 可参考采集生命周期与缓冲，FlaUI 可参考 UIA 查询及缓存，UFO² 可参考多来源桌面语义，Rapidshot 可参考 GPU 数据通路，UI-TARS Desktop 可参考桌面应用的采集与感知边界。[DXcam](https://github.com/ra1nty/DXcam) · [windows-capture](https://github.com/NiiightmareXD/windows-capture) · [FlaUI](https://github.com/FlaUI/FlaUI) · [UFO](https://github.com/microsoft/UFO) · [Rapidshot](https://github.com/Zaatra/Rapidshot) · [UI-TARS Desktop](https://github.com/bytedance/UI-TARS-desktop)
