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
