# EyeScheduler

Windows 视觉调度实验台。任务有明确的等待信号时显示闭眼提示。任务结束、有人机确认、操作键鼠或达到超时条件时，调度器根据当前模式撤下提示并请求播放声音。

[技术方案、Windows API 清单、应用协议与轻量模型选型](docs/technical-design.md)

## 从源码运行

需要 Windows 10/11、WebView2、MSVC C++ Build Tools、Rust stable 和 Node.js。可按 Tauri 的 Windows 开发环境说明安装依赖。[Tauri 前置依赖](https://v2.tauri.app/start/prerequisites/)

~~~powershell
npm.cmd ci
npm.cmd run dev
~~~

构建独立原型程序。

~~~powershell
npm.cmd run build
~~~

## 界面操作

右上角的 **置顶** 开关控制主面板，启动时默认为关闭。

1. 选 **Codex 思考** 或 **编译中**。约 2 秒后，桌面会出现可穿透的闭眼提示。
2. 在提示出现后点 **请求确认** 或 **任务完成**。查看悬浮提示、状态时间线和音频请求测量。也可以点 **立即接管**，或等待 12 秒超时。
3. 切换到 **实时桌面**。到另一个窗口，按 **Ctrl + Alt + F9** 主动确认当前窗口可等待，松开按键并保持空闲。出现悬浮提示后，移动键鼠、切换窗口或按 **Ctrl + Alt + F10**。
4. 在 **Windows 接口实测** 中调用本机接口。看焦点控件时，面板会在点击后的短倒计时内允许切回目标应用。**本机协议握手** 可用本机 Codex CLI，只进行初始化。若找不到它，可在启动原型前把 **EYESCHEDULER_CODEX_EXE** 设为可信安装中的 codex.exe 绝对路径。
5. **画面变化实验** 默认显示合成画面。可以手动采集主屏的两张灰度缩略图，调整滑块查看变化区域。画面与探针数据只在内存中展示。

统计以提示显示状态计时。音频延迟显示从软件触发到 Windows 音频请求返回的时间。

## 自动验证

从本目录运行以下命令。原生冒烟测试需要交互式 Windows 桌面、默认音频设备和本机 Codex CLI，会播放一次短提示音。

~~~powershell
cargo test --manifest-path src-tauri/Cargo.toml --locked --features tauri/custom-protocol
cargo test --manifest-path src-tauri/Cargo.toml --locked --features tauri/custom-protocol native_api_smoke -- --ignored --nocapture
~~~

[Windows 第 2–5 节接口与事件接入台账](docs/windows-api-tracker.md)

## 本地语音与快速模型

左侧「语音设置」可选择默认的 Windows 系统 TTS 或本地 Kokoro，调整语速、音量和逐状态播报。系统 TTS 可选择离线的瑶瑶和慧慧。使用 Kokoro 时也可选择普通话角色。系统事件页也能逐类开启播报。Kokoro 82M INT8 在本地 CPU 运行，角色主要靠音色、语速和文案表情区分。语音模型没有显式情绪参数。右侧接口和视觉面板共用可取消倒计时，默认 3 秒。

相同文本、音色、语速和语音包版本复用本地 WAV，音量在播放时应用。语音包中的常驻合成进程按需加载模型，后续新文案可复用已加载的模型。已有的旧版语音包可继续通过离线命令行合成。

「闭眼中」可试听短播报，并选择每次进入休息时自动读一次当前等待状态。启用时会准备音频缓存。语速可在「语音设置」中调整到 0.75×–4×。

带模型的 Windows x64 发布目录应同时包含 eye-scheduler.exe 和 voice-pack。构建机准备模型时需要 Python 3.11 和网络，生成后的发布目录供本机离线使用。

~~~powershell
./scripts/build-voice-pack.ps1
npm.cmd run build
Copy-Item src-tauri/target/release/eye-scheduler.exe dist/eye-scheduler.exe
~~~

「画面与模型」包含无桌面依赖的 OCR 样例，以及实际主屏热点试验。PP-OCRv6 small 检测和识别模型只分析热点裁剪区域；合成与 OCR 均在后台按需启动，不进入快速唤醒通路。LightGBM 和 MobileNetV3 的桌面状态分类仍需要采集并标注工作样本，选型保留在技术文档中。

[Kokoro 模型说明](https://k2-fsa.github.io/sherpa/onnx/tts/pretrained_models/kokoro.html) · [RapidOCR](https://github.com/RapidAI/RapidOCR)

「LLM 模型」用本机 Qwen3.5 2B 做摘要和视觉调度建议。「OCR 识别」支持实机热点、样例以及本地图片，可查看原图、定位框和逐行置信度。[本地模型安装与操作](docs/local-model.md) · [OCR 使用说明](docs/ocr.md)

「YOLO 视线」提供摄像头预览、模型自检和追踪设置。校准后，面板显示估算的连续与累计看屏时间。[摄像头视线安装与校准](docs/gaze-tracking.md)

## Jev 调度建议

启动 EyeScheduler 前在进程环境中设置 `TYPESAFE_API_KEY`。「Jev 决策」可预览请求 JSON、试跑样例并调整回看时长、请求超时和复核阈值。「系统事件」里的实时建议使用这套配置。测试结果显示三项概率、置信度和往返耗时。调度、唤醒和音频提示由本地状态机独立执行。

[TypeSafe System One API](https://api.typesafe.ai/docs)

## 168 主机运行

在 168 的交互式 Windows 桌面中，从 `C:\Projects\Capable\eye-scheduler\dist` 运行 `start-local.ps1`。脚本复用已运行并加载 Qwen3.5 2B 的本机 Ollama，或启动发布目录中的便携运行时，再打开 EyeScheduler。

## 简化模式

在左侧打开 **简化模式**，即可自动启动摄像头并发现可捕获的普通窗口。摄像头优先使用上次选中的设备，也可在简化模式内切换。摄像头进程独立推送眼睛状态。闭眼确认默认 250 ms，确认后开始采集和识别。读屏默认在首次观察到闭眼 500 ms 后开始。确认睁眼后会急停当前读屏、清空待播，再播报睁眼状态。主界面的「急停朗读」也可以手动取消当前语音。

- 每 500 ms 尝试轮询自动发现的窗口的独立 WGC 会话。窗口可在后台或被其他窗口遮挡，最小化及受保护窗口可能没有可读帧。初始帧只作本轮基准。
- 每个窗口各自寻找变化热区。近期鼠标活动密集区域优先，画面面板可查看热力和 OCR 框。Windows UI Automation、PP-OCR 和精简局部图像的本地视觉模型并行处理。UIA 文字优先，OCR 兜底先播，视觉模型晚到时可按 SAPI 当前词位或音频进度急停，并跳过已读文字接续。鼠标停留区域持续加入队列，点击区域立即插队，当前语音会在点击内容之后续读。队列按窗口聚合，长段保留后续内容并持续加入新变化。
- 两项本机 Qwen 选项默认关闭。文字摘要等待预算 750 ms，超时回退到原文字。显著的无文字变化可用视觉模型描述，等待预算 900 ms，超时播报简短的变化提醒。模型、窗口文字和图像均走本机运行路径。
- 日志显示采样间隔、识别耗时、待处理窗口数、检测到播放开始的耗时。500 ms 是调度间隔，实际节奏取决于设备、窗口数量、模型预热和已有播报。

验证命令：

```powershell
node --test scripts/simple.test.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml --release --features tauri/custom-protocol background_capture_smoke -- --ignored --nocapture
```

168 本机样例测量中，6 个后台窗口一次 WGC 取帧约 16 ms。常驻 PP-OCR 热态样例约 0.38–0.39 秒，Kokoro 短句热态约 1.54–1.63 秒。两套工作进程均在模式启动后尝试预热，避免磁盘语音缓存掩盖实际的模型冷启动。上述数字是独立阶段耗时，实际闭眼至可听语音仍以现场测量为准。

简化模式的「检测参数」可调整 YOLO 置信度、闭眼比例上限、睁眼比例下限、闭眼确认时长和闭眼后开始朗读的延迟（0–5000 ms）。YOLO 证据不足时使用双眼眼睑关键点，比例指上下睑间距与眼宽之比。两眼均清楚落入同一范围才判定，中间区间仍返回未知。更改 YOLO 或眼睑阈值时会重启当前检测。朗读延迟和确认时长即时应用。

状态提示默认使用 Windows 中文 TTS，也可在「检测参数」选择不同音高的原生提示音并试听。系统语音在独立线程预热，状态变化时异步提交。可选 LLM 在后台生成结果，朗读队列可直接使用原文或无文字变化提示。检测面板显示双眼比例和按本人睁眼基线计算的闭眼阈值。

闭眼确认后的首帧会主动读取鼠标所在窗口的周边文字，读不到时尝试前台或其他可读窗口。后续同一窗口的分离热点分别进入识别队列，再按窗口合并与去重。短暂的双眼证据不足不会立即中断已确认的闭眼状态。清楚睁眼或人脸消失时仍会停止监控。
