# 本地视觉模型

EyeScheduler 使用支持中文和图像输入的 Qwen3.5 2B。Qwen 公布的视觉评测中，2B 的 MMMU 为 64.2，OCRBench 为 84.5。Ollama 模型目录列出的量化包大小约为 2.7–3.1 GB。 [Qwen 模型卡](https://huggingface.co/Qwen/Qwen3.5-2B) · [Ollama 模型目录](https://ollama.com/library/qwen3.5:2b)

## 安装

安装并启动支持 Qwen3.5 的 [Windows 版 Ollama](https://docs.ollama.com/windows)，按需拉取模型。

```powershell
ollama pull qwen3.5:2b
```

打开 **模型** 页面。页面会检查本机 Ollama 是否运行以及 Qwen3.5 2B 是否已安装，也可以手动重新检查。

- **文字摘要** 支持手工输入、载入热点 OCR 和构建样例。发送前可编辑文本。
- **画面判断** 支持采集主屏或载入内置进度画面。主屏采集使用页面设置的执行前延迟，倒计时内可以切到目标应用。默认将长边限制在 960 像素，保留宽高比。画面文字较小时可在生成参数中改为 1280 像素。**分析预览** 使用当前显示的 PNG。结果包含画面摘要、继续关注／可能正在等待／证据不足三类建议，以及可见依据。

## 推理与生成参数

默认关闭推理。打开 **启用推理** 后，Ollama 会先生成推理 token，然后生成同样格式的摘要或调度建议。参数保存在当前客户端，点击 **恢复默认** 可还原。

| 参数 | 默认值 | 范围 |
| --- | ---: | --- |
| 温度 | 0，启用推理后为 0.6 | 0–2。0 使用贪心解码 |
| Top-p | 0.9 | 0.01–1。启用采样时控制候选 token 范围 |
| 上下文长度 | 4096 | 4096–32768 |
| 生成上限 | 320，启用推理后为 384 | 64–8192，须小于上下文长度 |
| 截图长边 | 960 px | 960 或 1280 px |

温度和生成上限留空时随推理模式选择自动值。推理消耗与最终回答共享生成上限。推理模式耗尽 token 预算时，应用会尝试直接生成一次，并在结果下方标明。直接生成请求最多等待 120 秒，启用推理时为 300 秒。

```js
const { summary, advice, reason } = await invoke('analyze_screen', {
  settings: { think: true, topP: 0.9, contextTokens: 4096, imageEdge: 960 }
});
```

`summarize_ocr` 也接受相同的可选 `settings`，并另外传入 OCR 的 `text`。

其他界面可调用 `createLocalModelClient(core)`，通过同一套已保存参数进行 `status()`、`captureScreen()`、`summarize(text)` 或 `analyzeScreen(imagePng)`。省略 `imagePng` 时，后端直接采集当前主屏。

## 本机 CPU 样例

使用 Ollama 0.40.19 和 Q8_0 权重进行单次测试。默认直接模式保留了「12 项测试通过，请查看报告」的完整信息，用时约 7.3 秒。纯黑图返回「证据不足」，用时约 11.6 秒。显示「正在处理 3 / 8 项」的构建画面在 960 px 和 1280 px 下都判为「可能正在等待」，分别用时约 26.4 和 37.3 秒。启用推理时，纯黑图仍返回「证据不足」，用时约 35.0 秒。构建画面用了约 68.5 秒，并被误判为「建议继续关注」。同一条 OCR 文本的推理请求用完 384 token 预算。这组样例支持将直接模式和 960 px 设为默认。

Rust 通过 `http://127.0.0.1:11434/api/chat` 向本机 Ollama 发起请求。图片在内存中编码为 PNG，摘要和建议由 JSON Schema 约束并通过 Rust 类型校验。应用在后台线程中等待推理，每次只处理一项请求，模型首次推理后由 Ollama 保持载入。 [Ollama 聊天接口](https://docs.ollama.com/api/chat) · [结构化输出](https://docs.ollama.com/capabilities/structured-outputs)
