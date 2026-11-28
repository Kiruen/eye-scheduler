const documents = new Map();

export function registerInterfaceDocs(entries) {
  for (const [key, entry] of Object.entries(entries)) documents.set(key, entry);
}

const probes = {
  foreground: ['前台窗口', 'Win32 · DWM', '读取前台窗口的标题、类名、进程与屏幕边界。', '桌面|前台 HWND|窗口元数据', '设置延迟后切到目标窗口。bounds 使用屏幕坐标。', 'data.title, data.bounds'],
  input: ['键鼠采样', 'GetLastInputInfo · GetCursorPos', '读取键鼠输入时间戳、空闲时长及当前光标坐标。', '输入采样|空闲时长|光标坐标', '使用 idleMs 判断用户是否刚恢复操作。', 'data.idleMs, data.cursor'],
  focus: ['焦点控件', 'IUIAutomation::GetFocusedElement', '查询具有键盘焦点的控件及其可访问属性。', '桌面|UIA 焦点元素|控件属性', '切换到目标控件再执行。属性可用性由应用提供程序决定。', 'data.name, data.controlTypeId'],
  monitors: ['显示器', 'Tauri available_monitors', '列出显示器位置、分辨率和缩放系数。', '系统拓扑|显示器列表|DPI 参考', '使用 x、y 定位多屏布局，用 scaleFactor 换算逻辑尺寸。', 'data.map(item => item.scaleFactor)'],
  sound: ['试播提示音', 'PlaySoundW', '异步提交内置 PCM 提示音。', '内置 PCM|系统音频|请求状态', 'accepted 表示系统受理音频请求。耗时反映提交过程。', 'data.accepted'],
  clock: ['高精度时钟', 'QueryPerformanceCounter', '返回性能计数器的 tick 数与频率。', 'QPC|tick 字符串|时间差', 'ticks 为字符串以保留整数精度。两次采样的差除以 frequencyHz 可得秒数。', 'BigInt(data.ticks), data.frequencyHz'],
  dxgi: ['显卡帧元数据', 'DXGI Desktop Duplication', '获取桌面帧、变化矩形、移动目标矩形和可用的指针形状数据。', '桌面帧|DXGI 元数据|变化框', '屏幕变化时执行。蓝框表示变化，黄框表示移动目标，超时由 status 给出。', 'data.status, data.dirtyRects, data.moveRects'],
  wasapi: ['默认音频周期', 'IAudioClient::GetDevicePeriod', '读取默认播放端点的设备周期。', '播放端点|WASAPI|周期（ms）', 'defaultPeriodMs 与 minimumPeriodMs 均为毫秒。', 'data.defaultPeriodMs, data.minimumPeriodMs'],
  windows: ['窗口层级与路径', 'EnumWindows · EnumChildWindows', '枚举窗口层级并查询前台进程路径。', '顶层 / 子窗口|HWND|进程路径', '顶层和子级各最多 32 项。进程路径依赖查询权限。', 'data.foreground, data.imagePath, data.children'],
  semantics: ['语义树与模式', 'UI Automation · MSAA', '查询窗口、光标与焦点对应的语义元素，以及父子关系和控件模式。', '窗口 / 光标|UIA 语义树|属性与模式', '通过 textPreview、valuePreview 和 invokeSupported 检查提供程序暴露的能力。', 'data.focused, data.textPreview, data.invokeSupported'],
  self_uia: ['操作本程序测试控件', 'UIA Value · Invoke', '写入本程序的测试字段并调用测试按钮。', '本程序前台|Value.SetValue|Invoke', '让 EyeScheduler 保持在前台，调用后观察字段内容和按钮反馈。', 'data.value, data.invoked'],
  self_input: ['本程序输入测试', 'SetCursorPos · SendInput F24', '在本程序处于前台时发送 F24 按下与释放。', '前台校验|F24 输入|投递条数', '保持 EyeScheduler 位于前台。探针保持光标原位置。', 'data.key, data.delivered'],
  key_state: ['修饰键状态', 'GetAsyncKeyState', '读取 Shift、Ctrl 和 Alt 的瞬时按下状态。', '虚拟键|状态高位|布尔值', '设置短延迟，在执行时按住目标键。', 'data.shift, data.control, data.alt'],
  bitblt: ['屏幕块复制', 'BitBlt', '从屏幕设备上下文复制像素块，返回尺寸与采样颜色。', '屏幕 DC|像素复制|颜色样本', '让观测内容出现在屏幕上，再检查 sampleColor。', 'data.width, data.height, data.sampleColor'],
  printwindow: ['窗口绘制', 'PrintWindow', '请求前台窗口将内容绘制到内存设备上下文。', '前台 HWND|窗口绘制|颜色样本', '执行前切到目标窗口。颜色样本取决于目标应用是否正确响应绘制请求。', 'data.target, data.sampleColor'],
  affinity: ['悬浮窗捕获保护', 'SetWindowDisplayAffinity', '设置本程序悬浮窗的捕获亲和性并读回状态。', '悬浮窗 HWND|应用设置|读回状态', 'excludeFromCapture 对应 WDA_EXCLUDEFROMCAPTURE。实际效果受系统和捕获方式影响。', 'data.affinity, data.excludeFromCapture'],
  wgc_window: ['WGC 窗口', 'Windows.Graphics.Capture', '短时捕获当前前台窗口，读取首帧尺寸。', '前台窗口|捕获帧池|首帧事件', '用延迟切换目标。帧到达时系统事件页也会收到 WGC_FRAME。', 'data.status, data.width, data.height'],
  wgc_monitor: ['WGC 显示器', 'Windows.Graphics.Capture', '短时捕获显示器，等待首帧。', '显示器|捕获帧池|首帧事件', 'frameArrived 表示帧到达。status 为 timeout 时可重新探测。', 'data.frameArrived, data.monitor'],
  d3d12: ['D3D12 设备', 'D3D12CreateDevice', '尝试创建最低特性级别 11_0 的设备并读取节点数。', '系统适配器|创建设备|节点数', '用设备创建状态和 nodeCount 验证本机能力。', 'data.deviceCreated, data.nodeCount'],
  codex: ['本机协议握手', 'Codex App Server · JSON-RPC', '通过本机 Codex 进程的标准输入输出完成初始化握手。', '本机 Codex|初始化请求|握手结果', '需要可执行的本机 Codex。initialized 表示握手已完成。', 'data.transport, data.initialized'],
  bench: ['状态机基准', 'Rust · 调度状态机', '用合成输入重复执行状态机，测量本机调度路径。', '合成输入|状态转换|耗时统计', '变更规则后可用相同探针复测并比较耗时。', 'data'],
  fixture: ['重放样例', '灰度帧差 · 合成双帧', '重放确定性的双帧样例，观察变化热图。', '双帧样本|灰度差值|热图', '拖动阈值，观察超过阈值的像素比例。', 'data.gray, data.delta'],
  frame: ['采集主屏两帧', 'StretchBlt · GetDIBits', '从主屏采集两张灰度缩略图，间隔约 90 毫秒。', '主屏|灰度双帧|变化热图', '采样时改变屏幕内容，再观察变化比例与位置。', 'data.width, data.delta'],
  hotspot: ['热点文字', '帧差 ROI · RapidOCR', '以帧差定位变化区域，复采样后识别文字。', '主屏双帧|热点区域|OCR 文本', '开始采样后约两秒内切换文字。结果含可用的置信度及模型耗时。', 'data.roi, data.text, data.ocr'],
  hotspot_fixture: ['OCR 样例', 'RapidOCR · PP-OCR', '用内置样例验证本机 OCR 模型的中文识别路径。', '合成样例|检测识别|文本', '查看识别文本、置信度、模型加载与推理耗时。', 'data.text, data.ocr'],
};

for (const [id, [title, api, summary, flow, usage, fields]] of Object.entries(probes)) {
  documents.set('probe:' + id, {
    title, api, summary, flow: flow.split('|'), usage,
    example: "const { data, ms } = await invoke('probe', {\n  api: '" + id + "'\n});\nconsole.log(" + fields + ", ms);",
  });
}

const events = {
  FOREGROUND: ['前台窗口切换', 'EVENT_SYSTEM_FOREGROUND', '前台窗口发生切换，可跟踪用户是否转到另一项任务。', 'item.hwnd, item.pid, item.title'],
  DIALOGSTART: ['系统对话框出现', 'EVENT_SYSTEM_DIALOGSTART', '记录系统对话框开始。实时调度可据此唤醒休息状态。', 'item.hwnd, item.title'],
  DIALOGEND: ['系统对话框关闭', 'EVENT_SYSTEM_DIALOGEND', '记录系统对话框结束，可与前序打开事件对照。', 'item.hwnd, item.osTimeMs'],
  SHOW: ['界面对象出现', 'EVENT_OBJECT_SHOW', '辅助功能对象进入可见状态，例如弹出控件。', 'item.hwnd, item.objectId, item.childId'],
  HIDE: ['界面对象隐藏', 'EVENT_OBJECT_HIDE', '辅助功能对象退出可见状态。', 'item.hwnd, item.objectId, item.childId'],
  FOCUS: ['界面对象获得焦点', 'EVENT_OBJECT_FOCUS', '辅助功能对象取得焦点，可用对象 ID 和子对象 ID 定位来源。', 'item.hwnd, item.objectId, item.childId'],
  NAMECHANGE: ['界面对象名称发生变化', 'EVENT_OBJECT_NAMECHANGE', '对象发出可访问名称变化通知。可结合语义树探针重新读取属性。', 'item.hwnd, item.objectId, item.childId'],
  VALUECHANGE: ['界面对象数值发生变化', 'EVENT_OBJECT_VALUECHANGE', '对象发出值变化通知。可结合语义树探针查询当前值。', 'item.hwnd, item.objectId, item.childId'],
  LOCATIONCHANGE: ['界面对象位置发生变化', 'EVENT_OBJECT_LOCATIONCHANGE', '对象移动或改变尺寸时可能触发，高频更新按采样节流。', 'item.hwnd, item.objectId, item.osTimeMs'],
  UIA_AUTOMATION: ['UIA 窗口打开', 'AddAutomationEventHandler', 'UI Automation 提供程序报告窗体打开，details.eventId 给出事件类型。', 'item.title, item.details.eventId'],
  UIA_FOCUS: ['UIA 焦点变化', 'AddFocusChangedEventHandler', '焦点移到另一个 UIA 元素，记录可用的控件名称和进程号。', 'item.title, item.pid'],
  UIA_PROPERTY: ['UIA 控件属性变化', 'AddPropertyChangedEventHandler', '订阅的属性发生变化，details.propertyId 指出对应属性。', 'item.title, item.details.propertyId'],
  UIA_STRUCTURE: ['UIA 界面结构变化', 'AddStructureChangedEventHandler', '语义树节点出现、移除或重排时可能触发，details.changeType 给出类别。', 'item.title, item.details.changeType'],
  UIA_TEXTEDIT: ['UIA 文本编辑事件', 'AddTextEditTextChangedEventHandler', '接收提供程序支持的自动更正、输入法组合或提交等编辑事件。', 'item.title, item.details.changeType'],
  UIA_CHANGES: ['UIA 批量变化', 'AddChangesEventHandler', '应用报告一批变化，details.count 给出回调中的条数。', 'item.title, item.details.count'],
  LOW_KEYBOARD: ['低级键盘活动', 'SetWindowsHookExW · WH_KEYBOARD_LL', '采样低级键盘活动，details.message 表示消息类型。', 'item.details.message'],
  LOW_MOUSE: ['低级鼠标活动', 'SetWindowsHookExW · WH_MOUSE_LL', '采样低级鼠标活动，可从消息类型区分移动、按钮或滚轮。', 'item.details.message'],
  RAW_INPUT: ['原始设备输入', 'RegisterRawInputDevices · WM_INPUT', '读取原始输入消息的设备类型和可用的批量读取条数。', 'item.details.deviceType, item.details.batchCount'],
  WGC_FRAME: ['WGC 新帧到达', 'Direct3D11CaptureFramePool.FrameArrived', '窗口或显示器 WGC 探针收到帧后记录目标名和帧尺寸。', 'item.title, item.details.width, item.details.height'],
};

for (const [id, [title, api, summary, fields]] of Object.entries(events)) {
  const [source, usage] = id.startsWith('UIA_')
    ? ['UIA 提供程序', '注册 UIA 后在目标应用触发变化，交付取决于提供程序和权限。']
    : id === 'WGC_FRAME'
      ? ['WGC 捕获探针', '运行 WGC 窗口或显示器探针，收到帧后查看事件详情。']
      : id.startsWith('LOW_') || id === 'RAW_INPUT'
        ? ['Windows 输入', '在桌面上产生键鼠活动，列表显示采样事件。']
        : ['WinEvent 钩子', '注册 WinEvent 后在目标应用触发变化。展开事件查看 HWND、时间及对象 ID。'];
  documents.set('event:' + id, {
    title, api, summary, flow: [source, '事件回调', '调度快照'], usage,
    example: "const stop = await listen('scheduler', ({ payload }) => {\n  const item = payload.windowEvents.find(\n    row => row.event === '" + id + "'\n  );\n  if (item) console.log(" + fields + ");\n});",
  });
}

registerInterfaceDocs({
  'win-listen': {
    title: 'WinEvent 监听', api: 'SetWinEventHook · UnhookWinEvent',
    summary: '注册或解除窗口切换、对话框和辅助功能对象事件监听。',
    flow: ['监听开关', 'Windows 消息线程', '注册状态'],
    usage: '切换后从事件类型区查看逐类注册状态。',
    example: "await invoke('windows_listen', { enabled: true });",
  },
  'uia-listen': {
    title: 'UI Automation 监听', api: 'IUIAutomation 事件订阅',
    summary: '注册或解除 UIA 窗体、焦点、属性、结构和文本等监听。',
    flow: ['监听开关', 'UIA 订阅', '逐类状态'],
    usage: '在目标应用操作，观察其提供程序实际交付的回调。',
    example: "await invoke('uia_listen', { enabled: true });",
  },
  replay: {
    title: '回放 Codex JSON-RPC 事件', api: 'Codex App Server · JSON-RPC',
    summary: '将一行协议消息投递给演示状态机，观察等待、请求确认和任务完成。',
    flow: ['JSON-RPC 消息', '事件解析', '调度状态'],
    usage: '在场景演示模式选择示例并投递，查看状态时间线。',
    example: "await invoke('replay', { line: JSON.stringify({\n  method: 'turn/started',\n  params: { threadId: 'demo', turn: { id: 'demo', status: 'inProgress' } }\n}) });",
  },
  synthesize: {
    title: '本地语音合成', api: 'Tauri synthesize · Kokoro 82M',
    summary: '将文字交给本地语音模型，返回可播放的 WAV 字节。',
    flow: ['文字 / 角色 / 语速', '本地 TTS', 'WAV'],
    usage: '音量由播放器应用。角色、语速与内容用于合成和缓存。',
    example: "const wav = await invoke('synthesize', {\n  voice: 3, speed: 1, text: '任务完成。'\n});",
  },
  summarize_ocr: {
    title: '总结识别文字', api: 'Tauri summarize_ocr · Ollama',
    summary: '使用轻量模型归纳已有 OCR 文字，返回简洁摘要。',
    flow: ['OCR 文字', '本机语言模型', '摘要'],
    usage: '先执行热点文字或 OCR 样例。摘要结果包含模型和请求耗时。',
    example: "const { summary, ms } = await invoke('summarize_ocr', {\n  text: '构建已完成，测试全部通过。',\n  settings: { think: false, temperature: 0, topP: 0.9 }\n});",
  },
  analyze_screen: {
    title: '分析当前屏幕', api: 'Tauri analyze_screen · Ollama',
    summary: '采集当前主屏的单张限尺寸彩色图，由本机视觉模型判断是否可能处于等待状态。',
    flow: ['主屏 PNG', '本机视觉模型', '摘要与建议'],
    usage: '通过执行延迟切换到目标。advice 与 reason 供人工参考。',
    example: "const { summary, advice, reason } = await invoke('analyze_screen', {\n  settings: { think: true, contextTokens: 4096 }\n});",
  },
  capture_model_screen: {
    title: '截取 LLM 测试画面', api: 'Tauri capture_model_screen · Win32 GDI',
    summary: '采集一帧彩色主屏并生成受尺寸限制的 PNG。预览和视觉推理使用同一张图。',
    flow: ['主屏', '缩放与 PNG 编码', '预览与分析'],
    usage: '在采集前可设置执行延迟，切换到目标应用。',
    example: "const { imagePng } = await invoke('capture_model_screen');\nawait invoke('analyze_screen', { imagePng });",
  },
  local_model_status: {
    title: '检查本机 LLM', api: 'Ollama · POST /api/show',
    summary: '检查本机 Ollama 是否运行，以及 Qwen3.5 2B 是否已安装。',
    flow: ['本机 Ollama', '检查模型', '就绪状态'],
    usage: '可在安装或启动 Ollama 后重新检查。',
    example: "const status = await invoke('local_model_status');",
  },
});

export function mountInterfaceDocs(app) {
  const card = document.createElement('aside');
  card.id = 'interface-doc';
  card.className = 'interface-doc';
  card.setAttribute('role', 'tooltip');
  card.hidden = true;
  card.innerHTML = '<div class="interface-doc-api"></div><h3></h3><p></p><ol aria-label="处理流程"></ol><p class="interface-doc-usage"></p><pre><code></code></pre>';
  document.body.append(card);

  let anchor;
  let pending;
  let closeDelay;
  const selector = '[data-tech-doc], [data-probe]';

  function close() {
    clearTimeout(closeDelay);
    clearTimeout(pending);
    anchor?.removeAttribute('aria-describedby');
    anchor = undefined;
    card.hidden = true;
  }

  function open(element, x, y) {
    const entry = documents.get(element.dataset.techDoc ?? 'probe:' + element.dataset.probe);
    if (!entry || !element.getClientRects().length) return;
    const rect = element.getBoundingClientRect();
    anchor = element.matches('label') ? element.querySelector('input') : element;
    for (const [selector, value] of [
      ['.interface-doc-api', entry.api], ['h3', entry.title], ['p', entry.summary],
      ['.interface-doc-usage', entry.usage], ['code', entry.example],
    ]) card.querySelector(selector).textContent = value;
    card.querySelector('ol').replaceChildren(...entry.flow.map(step => {
      const item = document.createElement('li');
      item.textContent = step;
      return item;
    }));
    card.hidden = false;
    card.scrollTop = 0;
    const inset = 10;
    const cursorX = x ?? rect.left;
    const cursorY = y ?? rect.bottom;
    const left = cursorX + card.offsetWidth + 16 < innerWidth
      ? cursorX + 14 : cursorX - card.offsetWidth - 12;
    const top = cursorY + card.offsetHeight + 16 < innerHeight
      ? cursorY + 14 : cursorY - card.offsetHeight - 12;
    card.style.left = Math.max(inset, Math.min(left, innerWidth - card.offsetWidth - inset)) + 'px';
    card.style.top = Math.max(inset, Math.min(top, innerHeight - card.offsetHeight - inset)) + 'px';
    anchor?.setAttribute('aria-describedby', card.id);
  }

  app.addEventListener('pointerover', (event) => {
    const element = event.target.closest(selector);
    if (!element || element.contains(event.relatedTarget) || event.pointerType === 'touch') return;
    close();
    pending = setTimeout(() => open(element, event.clientX, event.clientY), 220);
  });
  app.addEventListener('pointerout', (event) => {
    const element = event.target.closest(selector);
    if (!element || element.contains(event.relatedTarget)) return;
    clearTimeout(pending);
    closeDelay = setTimeout(close, 260);
  });
  card.addEventListener('pointerenter', () => clearTimeout(closeDelay));
  card.addEventListener('pointerleave', () => { closeDelay = setTimeout(close, 260); });
  app.addEventListener('focusin', (event) => {
    const element = event.target.closest(selector);
    if (!element || !event.target.matches(':focus-visible')) return;
    close();
    open(element);
  });
  app.addEventListener('focusout', (event) => {
    if (event.target === anchor) close();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !card.hidden) close();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!card.contains(event.target)) close();
  });
  window.addEventListener('resize', close);
  window.addEventListener('scroll', close);
}
