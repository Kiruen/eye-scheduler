import { mountLocalModel } from './local-model.js';

import {mountJev} from './jev.js';

import { mountInterfaceDocs } from './interface-docs.js';
import { mountSimple } from './simple.js';
import { mountClosedEyes } from './closed-eyes.js';
import { mountGaze } from './gaze.js';
import { mountOcr } from './ocr.js';

const core = window.__TAURI__?.core;
const event = window.__TAURI__?.event;
const app = document.querySelector('#app');

const labels = {watching:'保持睁眼', candidate:'确认等待', resting:'可以闭眼'};
const scenarios = [
  ['thinking','Codex 思考'], ['streaming','AI 生成'], ['building','编译中'],
  ['approval','请求确认'], ['done','任务完成'], ['reading','阅读屏幕'], ['unknown','未知状态'],
];
const probes = [
  ['foreground','前台窗口','Win32 / DWM'], ['input','键鼠采样','GetLastInputInfo'],
  ['focus','焦点控件','UI Automation'], ['monitors','显示器','Tauri 2'],
  ['sound','试播提示音','PlaySoundW'], ['clock','高精度时钟','QPC'],
  ['dxgi','显卡帧元数据','DXGI Desktop Duplication'], ['wasapi','默认音频周期','WASAPI'],
  ['windows','窗口层级与路径','EnumWindows · QueryFullProcessImageNameW'],
  ['semantics','语义树与模式','UI Automation · MSAA'],
  ['self_uia','操作本程序测试控件','UIA Value · Invoke'],
  ['self_input','本程序输入测试','SetCursorPos · SendInput F24'],
  ['key_state','修饰键状态','GetAsyncKeyState'],
  ['bitblt','屏幕块复制','BitBlt'], ['printwindow','窗口绘制','PrintWindow'],
  ['affinity','悬浮窗捕获保护','SetWindowDisplayAffinity'],
  ['wgc_window','WGC 窗口','FrameArrived'], ['wgc_monitor','WGC 显示器','FrameArrived'],
  ['d3d12','D3D12 设备','D3D12CreateDevice'],
  ['codex','本机协议握手','Codex App Server'], ['bench','状态机基准','Rust'],
];

app.innerHTML = [
  '<header><div class="brand"><div class="mark" aria-hidden="true">◉</div><div><h1>EyeScheduler</h1><p>Windows 视觉调度实验台</p></div></div>',
  '<div class="header-actions"><div class="seg" aria-label="工作模式"><button data-mode="true" aria-pressed="true">场景演示</button><button data-mode="false" aria-pressed="false">实时桌面</button></div><button id="pin" class="outline pin" role="switch" aria-checked="false" aria-label="主面板置顶"><span aria-hidden="true"></span>置顶</button><button id="speech-stop-now" class="outline">急停朗读</button><button id="wake" class="outline">立即接管</button></div></header>',
  '<div class="workspace"><nav id="navigation" aria-label="功能导航"><button data-page="scheduler">视觉调度</button><button data-page="api">接口实测</button><button data-page="vision">画面与模型</button><button data-page="events">系统事件</button><button data-page="voice">语音设置</button></nav><section id="workspace-content"><div id="global-delay" class="delay" hidden><label>执行前延迟 <input id="probe-delay" type="number" min="0" max="60" step="1" value="3"> 秒</label><button id="probe-cancel" disabled>取消</button><span id="probe-countdown" role="status"></span></div>',
  '<section id="voice-page" class="panel" hidden><div class="section-heading"><div><h2>语音设置</h2><p>桌面朗读、自动播报与试听</p></div></div><div class="voice-fields"><label>引擎 <select id="voice-engine"><option value="system">Windows 系统 TTS</option><option value="kokoro">本地 Kokoro</option></select></label><label id="voice-system-role">系统音色 <select id="voice-system-id"><option value="yaoyao">瑶瑶 · 女声</option><option value="huihui">慧慧 · 女声</option></select></label><label id="voice-role">角色 <select id="voice-id"><option value="3">中文女声 01</option><option value="4">中文女声 02</option><option value="5">中文女声 03</option></select></label><label>语速 <input id="voice-speed" type="number" min="0.75" max="4" step="0.05" value="1"></label><label>音量 <input id="voice-volume" type="range" min="0" max="100" value="65"></label><label><input id="voice-enabled" type="checkbox"> 自动播报</label><label><input id="voice-approval" type="checkbox" checked> 等待确认</label><label><input id="voice-done" type="checkbox" checked> 任务完成</label><label><input id="voice-timeout" type="checkbox"> 休息超时</label><label><input id="voice-candidate" type="checkbox"> 确认等待</label><label><input id="voice-mode" type="checkbox"> 模式切换</label><label><input id="voice-rest" type="checkbox"> 进入休息</label><label><input id="voice-dialog" type="checkbox"> 系统对话框</label><label><input id="voice-input" type="checkbox"> 键鼠活动</label><label><input id="voice-window" type="checkbox"> 窗口切换</label><label><input id="voice-manual" type="checkbox"> 手动接管</label><label><input id="voice-unknown" type="checkbox"> 阅读或未知状态</label><label><input id="voice-hotspot" type="checkbox"> 热点识别完成</label></div><label for="voice-text">试听文本</label><textarea id="voice-text" maxlength="100">嘿，任务完成啦！现在可以回来看看结果。</textarea><div class="actions"><button id="voice-preview">合成并试听</button><button id="voice-stop">停止</button></div><p id="voice-status" role="status"></p></section><p id="speech-notice" role="status"></p><div id="lab-page">',
  '<section class="overview" id="scheduler-overview"><div class="hero" id="hero"><div class="hero-top"><span class="eyebrow">调度状态</span><span class="pill" id="active-mode">演示输入</span></div>',
  '<div class="hero-state"><div class="eye-icon" id="eye" aria-hidden="true"><i></i></div><div><h2 id="phase">正在连接</h2><p id="reason">等待 Rust 状态机</p></div></div>',
  '<div class="rail"><div id="fill"></div></div><div class="rail-note"><span id="phase-note">连接本机运行时</span><span id="phase-time">—</span></div></div>',
  '<div class="metrics"><div class="metric"><span>休息提示累计时长</span><strong id="rest">0.0 <small>秒</small></strong><p>按提示窗口计时</p></div><div class="metric"><span>休息提示次数</span><strong id="count">0</strong><p>当前运行会话</p></div>',
  '<div class="metric wide"><span>最近唤醒 · 事件到音频请求返回</span><strong id="latency">—</strong><p id="audio-note">进入休息后触发唤醒，生成一次样本</p></div></div></section>',
  '<section class="columns"><article class="panel" id="scheduler-panel"><div class="section-heading"><div><h2>场景与事件</h2><p id="workspace-note">选择等待场景，约 2 秒后出现悬浮提示。</p></div></div>',
  '<div class="scenario-controls" id="scenario-controls">',
  ...scenarios.map(([id, name], index) => '<button class="scene '+ (index < 3 ? 'wait' : '') +'" data-scenario="'+id+'">'+name+'</button>'),
  '</div><details id="protocol"><summary>回放 Codex JSON-RPC 事件</summary><div class="protocol-tools"><select id="message-choice" aria-label="事件示例"><option value="start">turn/started</option><option value="approval">commandExecution/requestApproval</option><option value="end">turn/completed</option></select><button id="replay">解析并投递</button></div><textarea id="payload" aria-label="JSON-RPC 事件" rows="3" spellcheck="false"></textarea><p id="replay-result" role="status"></p></details>',
  '<div class="divider"></div><div class="section-heading"><div><h3>状态时间线</h3></div></div><ol id="timeline" class="timeline"><li>等待首次状态变化</li></ol></article>',
  '<article class="panel" id="api-panel" hidden><div class="section-heading"><div><h2>Windows 接口实测</h2><p>每个按钮直接调用本机接口并返回耗时与数据。</p></div></div><div id="native-signals" class="native-signals">正在注册 WinEvent 与快捷键</div>',
  '<div class="api-grid">', ...probes.map(([id,name,api]) => '<button data-probe="'+id+'"><strong>'+name+'</strong><small>'+api+'</small></button>'), '</div>',
  '<div class="voice-fields"><label for="uia-sample-field">本机 UIA 测试字段</label><input id="uia-sample-field" value="等待 UIA 写入"><button id="uia-sample-button">本机 UIA 测试按钮</button><output id="uia-self-result">等待触发</output></div><div class="result"><div><span id="api-name">调用结果</span><span id="api-time"></span></div><pre id="output" aria-live="polite">选择一个接口开始测试</pre><figure id="rect-view" hidden><canvas id="rectangles" width="420" height="135"></canvas><figcaption>DXGI 屏幕坐标 · 蓝框为变化区域，黄框为移动目标</figcaption></figure></div></article></section>',
  '<section class="panel vision" id="vision-panel" hidden><div class="section-heading"><div><h2>画面变化实验</h2><p>比较两个灰度缩略帧，查看阈值以上的像素变化。</p></div><div class="actions"><button data-probe="fixture">重放样例</button><button class="outline" data-probe="frame">采集主屏两帧</button><button data-page="ocr">OCR 识别</button><button data-page="llm">LLM 模型</button><button data-page="yolo">YOLO 视线</button></div></div>',
  '<div class="frames"><figure><canvas id="gray" width="96" height="54"></canvas><figcaption id="frame-label">合成样例 · 第二帧</figcaption></figure><figure><canvas id="delta" width="96" height="54"></canvas><figcaption>变化热图 · 亮色表示变化较大</figcaption></figure><div class="vision-summary"><strong id="diff-value">—</strong><span>超过阈值的像素比例</span><label>变化阈值 <output id="thresholdLabel">24</output><input id="threshold" type="range" min="1" max="255" value="24"></label><p id="frame-note" role="status">主屏采样仅在手动测试时执行，结果留在本机。</p></div></div></section>',
  '<article class="panel" id="events-panel" hidden><div class="section-heading"><div><h2>系统事件</h2><p>最近事件、注册状态、窗口与对象详情</p></div><div class="actions"><button id="event-pause">暂停显示</button><button id="win-stop">注销 WinEvent</button><button id="win-start">注册 WinEvent</button><button id="uia-stop">注销 UIA</button><button id="uia-start">注册 UIA</button></div></div><div id="event-filters" class="voice-fields"></div><label><input id="event-speech" type="checkbox"> 播报所选事件</label><div id="event-list" class="event-list"></div></article>',
  '<footer><span>Ctrl + Alt + F9 确认当前窗口在等待</span><span>Ctrl + Alt + F10 立即接管</span></footer></div></section></div>',
].join('');

const $ = (selector) => document.querySelector(selector);
const closedEyesNav = document.createElement('button');
closedEyesNav.dataset.page = 'closed-eyes';
closedEyesNav.textContent = '闭眼中';
$('[data-page="scheduler"]').after(closedEyesNav);
const paintClosedEyes = mountClosedEyes($('#lab-page'), core && {
  prepare: synthesizeSpeech, speak, schedule: scheduleSpeech, stop: stopSpeech,
});
const modulePages = [
  ['llm', 'LLM 模型'], ['yolo', 'YOLO 视线'], ['jev', 'Jev 决策'], ['ocr', 'OCR 识别'],
];
const simpleNav = document.createElement('button');
simpleNav.dataset.page = 'simple';
simpleNav.textContent = '简化模式';
$('#navigation').prepend(simpleNav);
const simplePanel = document.createElement('section');
simplePanel.id = 'simple-panel';
simplePanel.className = 'panel module-panel';
simplePanel.hidden = true;
$('#lab-page').prepend(simplePanel);
const simple = mountSimple(simplePanel, core, {prepare:(text,warmUp)=>systemVoice() ? core.invoke('eye_cue_prepare') : synthesizeSpeech(text,warmUp), cue:(closed, mode)=>core.invoke('eye_cue',{closed, mode, ...voiceOutput()}), stop:() => stopSpeech(false), cancel:cancelSpeech, play:playSimpleSpeech});
const moduleNav = document.createElement('div');
moduleNav.className = 'module-nav';
moduleNav.setAttribute('role', 'group');
moduleNav.setAttribute('aria-label', '模型与识别');
for (const [page, title] of modulePages) {
  const button = document.createElement('button');
  button.dataset.page = page;
  button.textContent = title;
  moduleNav.append(button);
  const panel = document.createElement('section');
  panel.id = page + '-panel';
  panel.className = 'panel module-panel';
  panel.hidden = true;
  $('#lab-page').prepend(panel);
}
$('#navigation').append(moduleNav);
const jevShortcut = document.createElement('section');
$('#events-panel').insertBefore(jevShortcut, $('#event-list'));
mountInterfaceDocs(app);
const showGaze = mountGaze($('#yolo-panel'), core);
mountJev(core, $('#jev-panel'), jevShortcut);
$('#replay').dataset.techDoc = 'replay';
$('#voice-preview').dataset.techDoc = 'synthesize';
for (const family of ['win', 'uia']) {
  for (const action of ['start', 'stop']) $('#' + family + '-' + action).dataset.techDoc = family + '-listen';
}

const eventTypes = document.createElement('details');
eventTypes.id = 'event-types';
eventTypes.innerHTML = '<summary>播报事件类型 <span id="event-type-count"></span></summary>';
const eventChoices = $('#event-filters');
eventChoices.before(eventTypes);
eventTypes.append(eventChoices);

const put = (selector, text) => { $(selector).textContent = text; };
const short = (number, digits = 2) => Number(number).toFixed(digits);
let snapshot;
let frames;
const calls = {picture: 0, api: 0};

function paint(state) {
  simple.clock();
  if (!state) return;
  const previousWake = snapshot?.lastWake?.id;
  if (snapshot && state.demo !== snapshot.demo && $('#voice-enabled').checked && $('#voice-mode').checked) {
    scheduleSpeech(state.demo ? '已切换到场景演示。' : '已切换到实时桌面。');
  }
  if (snapshot?.state !== 'candidate' && state.state === 'candidate' && $('#voice-enabled').checked && $('#voice-candidate').checked) {
    scheduleSpeech('正在确认等待状态。');
  }
  if (snapshot?.state !== 'resting' && state.state === 'resting' && $('#voice-enabled').checked && $('#voice-rest').checked) {
    scheduleSpeech('可以闭眼休息一下。');
  }
  if (snapshot?.state === 'resting' && state.state !== 'resting' && !simple.running()) stopSpeech(false);
  paintClosedEyes(snapshot?.state, state.state);
  if (snapshot && state.lastWake?.id !== previousWake) {
    const reason = state.lastWake?.reason ?? '';
    const entries = [
      ['确认', 'approval', '有一项操作等你确认。'], ['完成', 'done', '任务完成啦，可以看结果了！'],
      ['超时', 'timeout', '休息结束，可以看看屏幕了。'], ['对话框', 'dialog', '有一个对话框需要看一下。'],
      ['键鼠', 'input', '已恢复看屏幕。'], ['窗口', 'window', '前台窗口有变化。'],
      ['手动接管', 'manual', '已切回手动操作。'], ['阅读', 'unknown', '现在需要看屏幕。'],
      ['未知', 'unknown', '当前状态不明确，请看一下屏幕。'],
    ];
    const [, category, line] = entries.find(([pattern]) => reason.includes(pattern)) ?? [];

    if (category && $('#voice-enabled').checked && $('#voice-' + category).checked) {
      scheduleSpeech(line);
    }
  }
  snapshot = state;
  paintEvents(state);
  const phase = state.state;
  $('#hero').dataset.phase = phase;
  put('#phase', labels[phase]);
  put('#reason', state.reason);
  put('#active-mode', state.demo ? '演示输入' : '真实桌面');
  const elapsed = state.phaseMs / 1000;
  const length = phase === 'candidate' ? 2 : phase === 'resting' ? 12 : 0;
  $('#fill').style.width = length ? Math.min(elapsed / length * 100, 100) + '%' : '0%';
  put('#phase-note', {watching:'有视觉需求或当前状态未知', candidate:'等待信号稳定与键鼠空闲', resting:'最长 12 秒，随后发声提醒'}[phase]);
  put('#phase-time', length ? short(elapsed, 1) + ' / ' + length + ' 秒' : '—');
  put('#rest', short(state.restMs / 1000, 1) + ' 秒');
  put('#count', state.restCount);
  put('#workspace-note', state.demo ? '选择等待场景，约 2 秒后出现悬浮提示。' : '回到正在等待的窗口，按 Ctrl + Alt + F9。移动键鼠或切换窗口即可唤醒。');
  for (const button of document.querySelectorAll('[data-mode]')) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === String(state.demo)));
  }
  for (const control of document.querySelectorAll('[data-scenario], #replay')) control.disabled = !state.demo;
  if (state.lastWake) {
    put('#latency', short(state.lastWake.toAudioRequestMs, 3) + ' ms');
    put('#audio-note', state.lastWake.reason + ' · ' + (state.lastWake.audioAccepted ? '音频请求已受理' : state.lastWake.error));
  }
  const hooks = state.hooks;
  if (hooks) {
    const flags = [[hooks.foreground,'前台事件'],[hooks.dialog,'对话框事件'],[hooks.armHotkey && hooks.wakeHotkey,'全局热键'],[state.overlay.clickThrough,'悬浮穿透'],[state.overlay.captureProtectionRequested,'请求屏蔽捕获']];
    const badges = flags.map(([enabled,name]) => {
      const dot = document.createElement('span');
      dot.className = enabled ? 'ok' : 'bad';
      dot.textContent = name + (enabled ? '' : ' ×');
      return dot;
    });
    const status = document.createElement('small');
    status.textContent = '键鼠空闲 ' + (state.idleMs === null ? '未知' : short(state.idleMs / 1000, 1) + ' 秒') +
      (state.lastWindow ? ' · ' + state.lastWindow.event + ' ' + state.lastWindow.hwnd : '') +
      (state.overlayError ? ' · ' + state.overlayError : '');
    $('#native-signals').replaceChildren(...badges, status);
  }
  if (state.timeline.length) {
    $('#timeline').replaceChildren(...state.timeline.slice(0, 6).map(item => {
      const li = document.createElement('li');
      const status = document.createElement('b');
      status.textContent = labels[item.state];
      status.dataset.phase = item.state;
      const time = document.createElement('time');
      time.textContent = '+' + short(item.timeMs / 1000, 1) + ' s';
      li.append(status, document.createTextNode(item.reason), time);
      return li;
    }));
  }
}

function renderFrames() {
  if (!frames) return;
  const threshold = Number($('#threshold').value);
  let changed = 0;
  for (const key of ['gray', 'delta']) {
    const canvas = $('#' + key);
    const context = canvas.getContext('2d');
    const pixels = context.createImageData(frames.width, frames.height);
    frames[key].forEach((byte, index) => {
      const offset = index * 4;
      if (key === 'gray') {
        pixels.data.set([byte, byte, byte, 255], offset);
      } else if (byte >= threshold) {
        changed++;
        pixels.data.set([60 + byte / 2, 120 + byte / 2, 167 + byte / 4, 255], offset);
      } else {
        pixels.data.set([16, 29, 34, 255], offset);
      }
    });
    context.putImageData(pixels, 0, 0);
  }
  if (frames.roi) {
    const [left, top, right, bottom] = frames.roi;
    const context = $('#delta').getContext('2d');
    context.strokeStyle = '#f1cc92';
    context.strokeRect(left + .5, top + .5, right - left - 1, bottom - top - 1);
  }
  put('#diff-value', short(changed * 100 / frames.delta.length, 1) + '%');
  put('#thresholdLabel', threshold);
}

function renderRectangles(data) {
  if (data.status !== 'frame' || !data.width || !data.height) return;
  $('#rect-view').hidden = false;
  const canvas = $('#rectangles');
  const context = canvas.getContext('2d');
  const scale = Math.min((canvas.width - 20) / data.width, (canvas.height - 16) / data.height);
  const x = (canvas.width - data.width * scale) / 2;
  const y = (canvas.height - data.height * scale) / 2;
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#24353e';
  context.fillRect(x, y, data.width * scale, data.height * scale);
  const draw = ([left, top, right, bottom]) => {
    context.strokeRect(x + left * scale, y + top * scale,
      Math.max(1, (right - left) * scale), Math.max(1, (bottom - top) * scale));
  };
  context.strokeStyle = '#98cbea';
  data.dirtyRects.forEach(draw);
  context.strokeStyle = '#f1cc92';
  data.moveRects.forEach(item => draw(item.to));
}

async function probe(api) {
  const id = probes.find(item => item[0] === api);
  const picture = api === 'frame' || api === 'fixture';
  const group = picture ? 'picture' : 'api';
  const request = ++calls[group];
  if (picture) {
    put('#frame-note', '正在计算画面差异…');
  } else {
    $('#rect-view').hidden = true;
    put('#api-name', id[1] + ' · ' + id[2]);
    put('#api-time', '调用中');
    put('#output', '');
  }
  try {
    if (request !== calls[group]) return;
    const result = await core.invoke('probe', {api});
    if (request !== calls[group]) return;
    if (picture) {
      frames = result.data;
      renderFrames();
      put('#frame-label', api === 'frame' ? '本机主屏 · 第二帧' : '合成样例 · 第二帧');
      put('#frame-note', short(result.ms) + ' ms' + (api === 'frame' ? ' · 含 90 ms 采样间隔' : ' · 确定性样例'));
    } else {
      put('#api-time', short(result.ms, 3) + ' ms');
      put('#output', JSON.stringify(result.data, null, 2));
      if (api === 'dxgi') renderRectangles(result.data);
    }
  } catch (error) {
    if (request !== calls[group]) return;
    if (picture) put('#frame-note', String(error));
    else {
      put('#api-time', '失败');
      put('#output', String(error));
    }
  }
}

let pendingProbe;
let speechTimer;
let audio;
let speechBusy = false;
let speechGeneration = 0;
const preferences = ['voice-engine','voice-system-id','voice-id','voice-speed','voice-volume','voice-enabled','voice-approval','voice-done','voice-timeout','voice-candidate','voice-mode','voice-rest','voice-dialog','voice-input','voice-window','voice-manual','voice-unknown','voice-hotspot','probe-delay'];
for (const id of preferences) {
  const control = $('#' + id);
  const property = control.type === 'checkbox' ? 'checked' : 'value';
  try {
    const stored = localStorage.getItem(id);
    if (stored !== null) control[property] = JSON.parse(stored);
    control.addEventListener('change', () => localStorage.setItem(id, JSON.stringify(control[property])));
  } catch {}
}
function systemVoice() { return $('#voice-engine').value === 'system'; }
function voiceOutput() {
  return {volume:Number($('#voice-volume').value), speed:$('#voice-speed').valueAsNumber || 1,systemVoice:$('#voice-system-id').value};
}
function syncVoiceEngine() {
  $('#voice-role').hidden = systemVoice();
  $('#voice-system-role').hidden = !systemVoice();
  if (core && systemVoice()) void core.invoke('eye_cue_prepare').catch(() => {});
}
$('#voice-engine').addEventListener('change', syncVoiceEngine);
syncVoiceEngine();
function cancelProbe() {
  if (pendingProbe) clearInterval(pendingProbe.timer);
  pendingProbe = null;
  $('#probe-cancel').disabled = true;
  put('#probe-countdown', '');
}
function queueProbe(api, run = () => probe(api), label) {
  cancelProbe();
  const delay = Math.max(0, Math.min(60, Number($('#probe-delay').value) || 0));
  if (!delay || api === 'fixture') { void run(); return; }
  const name = label ?? probes.find(item => item[0] === api)?.[1] ?? ({hotspot:'热点文字', hotspot_fixture:'OCR 样例', frame:'主屏采集'}[api] ?? api);
  const deadline = performance.now() + delay * 1000;
  const update = () => {
    const remaining = Math.ceil((deadline - performance.now()) / 1000);
    if (remaining <= 0) { cancelProbe(); void run(); return; }
    put('#probe-countdown', name + '将在 ' + remaining + ' 秒后开始');
  };
  pendingProbe = {timer: setInterval(update, 100)};
  $('#probe-cancel').disabled = false;
  update();
}
let activePage = 'scheduler';
let eventsPaused = false;
let newestEvent = 0;
let nextEventSpeech = 0;
let eventFilters = '';
const eventPreferences = new Set(JSON.parse(localStorage.getItem('event-types') || '[]'));
function showEventTypeCount() {
  put('#event-type-count', eventPreferences.size ? '已选 ' + eventPreferences.size + ' 项' : '未选择');
}
showEventTypeCount();
$('#event-speech').checked = localStorage.getItem('event-speech') === 'true';
$('#event-speech').onchange = () => localStorage.setItem('event-speech', String($('#event-speech').checked));
function showPage(page) {
  showGaze(page === 'yolo' && !simple.running());
  cancelProbe();
  activePage = page;
  $('#global-delay').hidden = !['api','vision','llm','ocr'].includes(page);
  for (const [id, target] of [['scheduler-overview','scheduler'],['scheduler-panel','scheduler'],
    ['api-panel','api'],['vision-panel','vision'],['events-panel','events'],['voice-page','voice'],
    ['closed-eyes-panel','closed-eyes'], ['simple-panel','simple'], ...modulePages.map(([key]) => [key + '-panel', key])]) {
    $('#' + id).hidden = page !== target;
  }
  for (const control of document.querySelectorAll('[data-page]')) {
    control.setAttribute('aria-current', control.dataset.page === page ? 'page' : 'false');
  }
  if (snapshot) paintEvents(snapshot);
  if (page === 'simple') void simple.open();
  if (page === 'ocr') void ocr.refreshStatus();
  window.scrollTo(0, 0);
}
function paintEvents(state) {
  const registrations = [...(state.hooks?.events ?? []), ...(state.uiaHooks ?? []), ...(state.inputHooks ?? []), {event:'WGC_FRAME',description:'WGC 新帧到达（运行探针时）',registered:true}];
  const events = state.windowEvents ?? [];
  const old = newestEvent;
  newestEvent = Math.max(old, events[0]?.id ?? 0);
  if (old && newestEvent > old && $('#event-speech').checked && $('#voice-enabled').checked &&
      state.state === 'watching' && Date.now() >= nextEventSpeech && !speechBusy && !speechTimer && (!audio || audio.paused || audio.ended)) {
    const chosen = events.find(item => item.id > old && eventPreferences.has(item.event));
    if (chosen) {
      nextEventSpeech = Date.now() + 6000;
      scheduleSpeech(chosen.description + (chosen.title ? '。' + chosen.title.slice(0, 28) : ''));
    }
  }
  if (activePage !== 'events' || eventsPaused) return;
  const signature = JSON.stringify(registrations);
  if (signature !== eventFilters) {
    eventFilters = signature;
    $('#event-filters').replaceChildren(...registrations.map(item => {
      const label = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = eventPreferences.has(item.event);
      checkbox.onchange = () => {
        if (checkbox.checked) eventPreferences.add(item.event);
        else eventPreferences.delete(item.event);
        localStorage.setItem('event-types', JSON.stringify([...eventPreferences]));
        showEventTypeCount();
      };
      label.append(checkbox, ' ' + item.description + (item.registered ? '' : item.enabled === false ? '（已注销）' : '（未注册）'));
      label.dataset.techDoc = 'event:' + item.event;
      return label;
    }));
  }
  const list = $('#event-list');
  if (list.dataset.latest === String(newestEvent)) return;
  list.dataset.latest = newestEvent;
  const current = events.slice(0, 60);
  const ids = new Set(current.map(item => String(item.id)));
  const existing = new Set();
  for (const row of list.children) {
    if (ids.has(row.dataset.eventId)) existing.add(row.dataset.eventId);
  }
  const incoming = current.filter(item => !existing.has(String(item.id))).map(item => {
    const widget = document.createElement('details');
    widget.dataset.eventId = item.id;
    const title = document.createElement('summary');
    title.dataset.techDoc = 'event:' + item.event;
    title.textContent = '+' + (item.sessionMs / 1000).toFixed(2) + 's · ' + item.description +
      (item.title ? ' · ' + item.title : '') + ' · ' + (item.hwnd ?? item.source ?? '');
    const data = document.createElement('pre');
    data.textContent = JSON.stringify(item, null, 2);
    widget.append(title, data);
    return widget;
  });
  for (const row of Array.from(list.children)) {
    if (!ids.has(row.dataset.eventId)) row.remove();
  }
  if (incoming.length) list.prepend(...incoming);
}
showPage('scheduler');
function stopSpeech(report = true) {
  clearTimeout(speechTimer);
  speechTimer = undefined;
  put('#speech-notice', '');
  speechGeneration++;
  speechBusy = false;
  audio?.pause();
  if (report) {
    put('#voice-status', '已停止播放');
  }
}
function cancelSpeech(report = false) {
  stopSpeech(report);
  return core?.invoke('stop_system_speech').catch(() => {});
}
function scheduleSpeech(text) {
  if (simple.busy()) return;
  clearTimeout(speechTimer);
  speechTimer = setTimeout(() => { speechTimer = undefined; void speak(text); }, 300);
}
function synthesizeSpeech(text, warmUp = false) {
  return core.invoke('synthesize', {
    warmUp,
    voice: Number($('#voice-id').value),
    speed: $('#voice-speed').valueAsNumber || 1,
    text: Array.from(text.trim()).slice(0, 100).join(''),
  });
}
async function playSimpleSpeech(text, started, valid, playAfter = 0) {
  if (!valid()) return {finished:false,position:0};
  if (systemVoice()) {
    started();
    return core.invoke('speak_system',{text,...voiceOutput()});
  }
  stopSpeech(false);
  const generation = speechGeneration;
  speechBusy = true;
  try {
    const bytes = await synthesizeSpeech(text);
    if (playAfter > performance.now()) await new Promise(resolve => setTimeout(resolve,playAfter-performance.now()));
    if (generation !== speechGeneration || !valid()) return {finished:false,position:0};
    const url = URL.createObjectURL(new Blob([bytes instanceof ArrayBuffer ? bytes : Uint8Array.from(bytes)], {type:'audio/wav'}));
    const clip = audio = new Audio(url);
    clip.volume = Number($('#voice-volume').value) / 100;
    try {
      const end = new Promise(resolve => {
        for (const name of ['ended','pause','error']) clip.addEventListener(name,() => resolve(name),{once:true});
      });
      await clip.play();
      if (generation === speechGeneration && valid()) started();
      const state = await end;
      const progress = state === 'ended' ? Array.from(text).length : Math.floor(
        Array.from(text).length * Math.min(1, clip.currentTime / (clip.duration || 1)));
      const spoken = Array.from(text).slice(0, progress).join('');
      const boundary = [...spoken.matchAll(/[，。！？；：、,.!?;:\s]/gu)].at(-1)?.index;
      const position = state === 'ended' ? Array.from(text).length :
        boundary == null ? progress : Array.from(spoken.slice(0,boundary+1)).length;
      return {finished:state === 'ended' && generation === speechGeneration, position};
    } finally { URL.revokeObjectURL(url); }
  } finally { if (generation === speechGeneration) speechBusy = false; }
}
async function speak(text) {
  clearTimeout(speechTimer);
  speechTimer = undefined;
  const generation = ++speechGeneration;
  audio?.pause();
  speechBusy = true;
  const system = systemVoice();
  const status = system ? 'Windows 系统 TTS 播放中…' : '正在离线合成…';
  put('#voice-status', status);
  put('#speech-notice', status);
  try {
    if (system) {
      const progress = await core.invoke('speak_system',{text,...voiceOutput()});
      if (generation === speechGeneration) {
        put('#voice-status', progress.finished ? 'Windows 系统 TTS 播放完成' : '已停止播放');
        put('#speech-notice', '');
      }
      return;
    }
    const bytes = await synthesizeSpeech(text);
    if (generation !== speechGeneration) return;
    const url = URL.createObjectURL(new Blob([bytes instanceof ArrayBuffer ? bytes : Uint8Array.from(bytes)], {type:'audio/wav'}));
    audio = new Audio(url);
    audio.volume = Number($('#voice-volume').value) / 100;
    try { await audio.play(); } finally { URL.revokeObjectURL(url); }
    if (generation === speechGeneration) {
      put('#voice-status', '离线合成已播放');
      put('#speech-notice', '');
    }
  } catch (error) {
    if (generation === speechGeneration) { put('#voice-status', String(error)); put('#speech-notice', String(error)); }
  } finally { if (generation === speechGeneration) speechBusy = false; }
}
const messages = {
  start: {method:'turn/started',params:{threadId:'demo',turn:{id:'demo-turn',status:'inProgress'}}},
  approval: {id:1,method:'item/commandExecution/requestApproval',params:{threadId:'demo',turnId:'demo-turn',itemId:'demo-command'}},
  end: {method:'turn/completed',params:{threadId:'demo',turn:{id:'demo-turn',status:'completed'}}},
};

function chooseMessage() {
  $('#payload').value = JSON.stringify(messages[$('#message-choice').value]);
}
chooseMessage();
$('#message-choice').addEventListener('change', chooseMessage);
$('#threshold').addEventListener('input', renderFrames);
const ocr = mountOcr($('#ocr-panel'), core, {
  queueProbe, speak,
  onResult: (data, source) => {
    if (source === 'hotspot' && data.text && $('#voice-enabled').checked && $('#voice-hotspot').checked) scheduleSpeech(data.text);
  },
});
mountLocalModel($('#llm-panel'), core, queueProbe, ocr.getText);

if (core && event) {
  $('#replay').onclick = async () => {
    try {
      const eventName = await core.invoke('replay', {line: $('#payload').value});
      put('#replay-result', '解析结果 · ' + eventName);
    } catch (error) {
      put('#replay-result', String(error));
    }
  };
  app.addEventListener('click', async (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    try {
      if (button.dataset.mode) await core.invoke('mode', {demo: button.dataset.mode === 'true'});
      if (button.id === 'pin') {
        button.disabled = true;
        try {
          const pinned = await core.invoke('pin_dashboard', {pinned: button.getAttribute('aria-checked') === 'false'});
          button.setAttribute('aria-checked', String(pinned));
        } finally {
          button.disabled = false;
        }
      }
      if (button.id === 'wake') await core.invoke('wake');
      if (button.dataset.scenario) await core.invoke('scenario', {id: button.dataset.scenario});
      if (button.dataset.probe) queueProbe(button.dataset.probe);
      if (button.dataset.page) showPage(button.dataset.page);
      if (button.id === 'win-stop' || button.id === 'win-start') await core.invoke('windows_listen', {enabled: button.id === 'win-start'});
      if (button.id === 'uia-stop' || button.id === 'uia-start') await core.invoke('uia_listen', {enabled: button.id === 'uia-start'});
      if (button.id === 'event-pause') {
        eventsPaused = !eventsPaused;
        button.textContent = eventsPaused ? '恢复显示' : '暂停显示';
        if (!eventsPaused && snapshot) paintEvents(snapshot);
      }
      if (button.id === 'voice-preview') await speak($('#voice-text').value);
      if (button.id === 'voice-stop' || button.id === 'speech-stop-now') await simple.stopReading();
      if (button.id === 'probe-cancel') cancelProbe();
      if (button.id === 'uia-sample-button') put('#uia-self-result', '测试按钮已触发');
    } catch (error) {
      put('#output', String(error));
    }
  });
  try {
    await event.listen('eye-observation', message => simple.observeEyes(message.payload));
    await event.listen('scheduler', (message) => paint(message.payload));
    const initial = await core.invoke('snapshot');
    if (!snapshot) paint(initial);
    await probe('fixture');
  } catch (error) {
    put('#reason', '连接 Rust 运行时失败 · ' + String(error));
  }
} else {
  put('#reason', '请在 EyeScheduler Tauri 窗口中打开。');
}
