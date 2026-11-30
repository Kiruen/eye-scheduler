import { registerInterfaceDocs } from './interface-docs.js';

registerInterfaceDocs({
  'gaze-start': {
    title: '开始视线统计', api: 'Tauri gaze_start · YOLO',
    summary: '启动指定摄像头，使用本机模型采样睁眼与闭眼，并估算面向屏幕的时长。',
    flow: ['摄像头帧', '本机模型', '眼睛状态与时长'],
    usage: '将摄像头放在屏幕附近，保持面部清晰可见。视线状态无法判定时暂停累计。',
    example: "await invoke('gaze_start', { cameraIndex: 0 });\nconst { eyeState, gazeState, totalMs } = await invoke('gaze_snapshot');",
  },
  'gaze-stop': {
    title: '停止视线统计', api: 'Tauri gaze_stop',
    summary: '停止检测并释放摄像头，保留本轮累计估算时长供查看。',
    flow: ['停止请求', '释放摄像头', '保留本轮时长'],
    usage: '可以在同一界面重新开启，开始新一轮统计。',
    example: "const { totalMs } = await invoke('gaze_stop');\nconsole.log(totalMs / 1000);",
  },
  'gaze-calibrate': {
    title: '校准屏幕中心', api: 'Tauri gaze_calibrate',
    summary: '采集用户注视屏幕中心时的参考样本，供后续视线估计使用。',
    flow: ['面向屏幕中心', '采集参考样本', '启用时长估计'],
    usage: '保持睁眼并看向屏幕中心约 2–3 秒。调整座位或移动摄像头后可重校。',
    example: "await invoke('gaze_calibrate');\nconst { calibrated } = await invoke('gaze_snapshot');",
  },
  'gaze-test': {
    title: '本机模型测试', api: 'Tauri gaze_test · ONNX Runtime',
    summary: '加载 YOLO 权重与 Face Mesh，在合成的空白帧上执行本地推理。',
    flow: ['加载本地模型', '推理空白帧', '检查输出和耗时'],
    usage: '用于检查模型和依赖是否能运行。测试期间摄像头保持关闭。',
    example: "const { elapsedMs, anchors } = await invoke('gaze_test');",
  },
});

const eyeLabels = { open: '睁眼', closed: '闭眼', unknown: '无法判定' };
const gazeLabels = { screen: '可能在看屏', away: '可能已移开', unknown: '无法判定' };
const headings = [
  ['eye', '眼睛状态'],
  ['gaze', '视线估计'],
  ['current', '连续看屏'],
  ['total', '本轮累计看屏'],
];
const valueText = (ms) => (Math.max(0, ms || 0) / 1000).toFixed(1) + ' 秒';
const SETTINGS_KEY = 'eyescheduler-gaze-settings';

function loadSettings() {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY)) ?? {};
  } catch {
    return {};
  }
}

export function mountGaze(panel, core) {
  const section = document.createElement('section');
  section.className = 'gaze-panel';
  section.setAttribute('aria-labelledby', 'gaze-heading');
  section.innerHTML = [
    '<div class="section-heading"><div><h3 id="gaze-heading">YOLO 模型管理</h3>',
    '<p>YOLOv8 · ONNX Runtime CPU · 睁闭眼检测</p></div>',
    '<span class="gaze-state" role="status">未开启</span></div>',
    '<div class="gaze-runtime"><span class="gaze-runtime-state" role="status">检查本机运行包…</span>',
    '<button type="button" class="outline" data-tech-doc="gaze-test">测试本机推理</button></div>',
    '<dl class="gaze-metrics">',
    ...headings.map(([key, title]) => '<div><dt>' + title + '</dt><dd data-gaze="' + key + '">—</dd></div>'),
    '</dl>',
    '<div class="gaze-controls gaze-settings"><label>摄像头 <select name="cameraId" required><option value="">等待检测设备</option></select></label>',
    '<label title="双眼检测均达到此阈值才报告睁眼或闭眼">置信度阈值 <input name="confidence" type="number" min="0.25" max="0.95" step="0.01" value="0.50" required></label>',
    '<label title="每秒最多执行的检测次数">采样频率 <input name="sampleHz" type="number" min="2" max="10" step="1" value="6" required> Hz</label>',
    '<button type="button" class="outline" data-gaze-refresh>刷新设备</button></div>',
    '<div class="gaze-controls gaze-actions">',
    '<button type="button" data-tech-doc="gaze-start">开启摄像头</button>',
    '<button type="button" class="outline" data-tech-doc="gaze-calibrate" disabled>校准屏幕中心</button>',
    '<button type="button" class="outline" data-tech-doc="gaze-stop" disabled>停止统计</button></div>',
    '<p class="gaze-feedback" role="status"></p>',
    '<p class="gaze-help">进入此页自动预览。选择摄像头后，睁眼注视屏幕中心完成校准。画面只在本机处理。</p>',
    '<figure class="gaze-preview"><figcaption>本机摄像头预览</figcaption><img hidden alt="摄像头预览，绿色圆圈标出眼睛位置"><p data-gaze-preview-note>等待摄像头画面</p></figure>',
  ].join('');
  panel.append(section);
  const state = section.querySelector('.gaze-state');
  const feedback = section.querySelector('.gaze-feedback');
  const runtime = section.querySelector('.gaze-runtime-state');
  const inputs = [...section.querySelectorAll('.gaze-settings input')];
  const camera = section.querySelector('[name=cameraId]');
  const refresh = section.querySelector('[data-gaze-refresh]');
  const previewNote = section.querySelector('[data-gaze-preview-note]');
  const previewImage = section.querySelector('.gaze-preview img');
  const [test, start, calibrate, stop] = ['test', 'start', 'calibrate', 'stop'].map((name) => section.querySelector('[data-tech-doc=gaze-' + name + ']'));
  const values = Object.fromEntries(headings.map(([key]) => [key, section.querySelector('[data-gaze=' + key + ']')]));
  let summary;
  let pending = false;
  let generation = 0;
  let timer;
  let installed = core ? null : false;
  let testing = false;
  let active = false;
  let listing = false;
  const saved = loadSettings();
  for (const input of inputs.filter((item) => item.type === 'number')) {
    if (typeof saved[input.name] === 'number' && Number.isFinite(saved[input.name])) {
      const fallback = input.value;
      input.value = saved[input.name];
      if (!input.validity.valid) input.value = fallback;
    }
  }

  function settings() {
    return {...Object.fromEntries(inputs.map((input) => [input.name, input.valueAsNumber])), cameraId: camera.value};
  }

  function saveSettings() {
    if (inputs.every((input) => input.validity.valid)) {
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings()));
      } catch {
        // The controls still work when storage is unavailable.
      }
    }
  }

  function controls() {
    const running = summary?.running === true;
    test.disabled = !installed || testing || pending || running;
    start.disabled = !installed || testing || pending || running || !camera.value;
    camera.disabled = listing || pending || !camera.options[0]?.value;
    refresh.disabled = listing || pending || !core;
    for (const input of inputs) input.disabled = pending || running;
    calibrate.disabled = pending || !running || summary?.calibrating === true;
    stop.disabled = pending || !running;
  }

  function render(result) {
    summary = result;
    const running = result.running === true;
    section.dataset.running = String(running);
    const status = running ? (result.calibrating ? '校准中' : result.calibrated ? '检测中' : '等待校准') : '已停止';
    if (state.textContent !== status) state.textContent = status;
    values.eye.textContent = running ? (eyeLabels[result.eyeState] ?? eyeLabels.unknown) : '—';
    values.gaze.textContent = running ? (gazeLabels[result.gazeState] ?? gazeLabels.unknown) : '—';
    values.gaze.dataset.gazeStatus = running ? result.gazeState : '';
    values.current.textContent = running ? valueText(result.currentMs) : '—';
    values.total.textContent = valueText(result.totalMs);
    const preview = running ? result.previewJpeg : null;
    if (preview) {
      const source = 'data:image/jpeg;base64,' + preview;
      if (previewImage.getAttribute('src') !== source) previewImage.src = source;
    } else {
      previewImage.removeAttribute('src');
    }
    previewImage.hidden = !preview;
    previewNote.hidden = !!preview;
    previewNote.textContent = running ? '正在等待摄像头画面…' : '摄像头预览已暂停';
    const message = result.error ?? (result.calibrating ? '请睁眼注视屏幕中心约 2–3 秒。' : '');
    if (feedback.textContent !== message) feedback.textContent = message;
    controls();
  }

  async function poll(requestGeneration) {
    try {
      const result = await core.invoke('gaze_snapshot');
      if (requestGeneration !== generation) return;
      if (result.running || result.error || summary) render(result);
    } catch (error) {
      if (requestGeneration !== generation) return;
      if (summary?.running) {
        state.textContent = '状态读取失败';
        feedback.textContent = String(error);
        for (const value of [values.eye, values.gaze, values.current, values.total]) value.textContent = '—';
        values.gaze.dataset.gazeStatus = '';
      }
    }
    if (summary?.running) timer = setTimeout(() => void poll(requestGeneration), 700);
  }

  async function command(action) {
    if (!core) {
      feedback.textContent = '请在 EyeScheduler 桌面应用中开启摄像头。';
      return;
    }
    if (pending || (action === 'start' && !inputs.every((input) => input.reportValidity()))) return;
    clearTimeout(timer);
    const requestGeneration = ++generation;
    pending = true;
    controls();
    feedback.textContent = '';
    const operation = {start: '开启摄像头', stop: '停止统计', calibrate: '校准屏幕中心'}[action];
    state.textContent = operation + '…';
    try {
      const args = action === 'start' ? {...settings(), preview: true} : undefined;
      const result = await core.invoke('gaze_' + action, args);
      render(result);
    } catch (error) {
      state.textContent = operation + '失败';
      feedback.textContent = String(error);
    } finally {
      pending = false;
      controls();
      if (action === 'start' && !active && summary?.running && !summary.calibrated) {
        void command('stop');
        return;
      }
      if (summary?.running) timer = setTimeout(() => void poll(requestGeneration), 700);
    }
  }

  async function loadDevices() {
    if (!core || listing || pending) return;
    listing = true;
    controls();
    try {
      const devices = await core.invoke('gaze_devices');
      const previous = camera.value || saved.cameraId;
      camera.replaceChildren(...devices.map((device) => new Option(device.name, device.id)));
      if (devices.length) {
        const preferred = devices.find((device) => device.id === previous)
          ?? devices.find((device) => !/droidcam|virtual|obs|虚拟/i.test(device.name))
          ?? devices[0];
        camera.value = preferred.id;
        if (summary?.running && previous && previous !== camera.value) await command('stop');
      } else {
        camera.append(new Option('未检测到摄像头', ''));
        if (summary?.running) await command('stop');
      }
    } catch (error) {
      feedback.textContent = String(error);
    } finally {
      listing = false;
      controls();
    }
  }

  async function activate() {
    active = true;
    await loadDevices();
    if (active && installed && camera.value && !summary?.running) await command('start');
  }

  async function checkRuntime() {
    if (!core) {
      runtime.textContent = '需要 EyeScheduler 桌面应用';
      controls();
      return;
    }
    try {
      const result = await core.invoke('gaze_check');
      installed = result.installed;
      runtime.textContent = installed ? '运行包已就位' : '请先安装 gaze-pack';
      runtime.title = result.missing.join('\n');
    } catch (error) {
      installed = false;
      runtime.textContent = '无法读取本机运行包';
      runtime.title = String(error);
    } finally {
      controls();
      if (active && installed && camera.value && !summary?.running) void command('start');
    }
  }

  async function testRuntime() {
    testing = true;
    controls();
    runtime.textContent = '正在用空白帧测试…';
    try {
      const result = await core.invoke('gaze_test');
      runtime.textContent = '推理通过 · 空白帧无眼睛 · ' + result.elapsedMs + ' ms';
      runtime.title = '';
    } catch (error) {
      runtime.textContent = '推理测试失败';
      feedback.textContent = String(error);
    } finally {
      testing = false;
      controls();
    }
  }

  for (const input of inputs) input.addEventListener('change', saveSettings);
  camera.addEventListener('change', async () => {
    saveSettings();
    if (summary?.running) await command('stop');
    if (active && installed) void command('start');
  });
  refresh.addEventListener('click', activate);
  test.addEventListener('click', () => void testRuntime());
  start.addEventListener('click', () => void command('start'));
  calibrate.addEventListener('click', () => void command('calibrate'));
  stop.addEventListener('click', () => void command('stop'));
  controls();
  void checkRuntime();
  if (core) void poll(generation);
  return (visible) => {
    if (visible && !active) void activate();
    if (!visible && active) {
      active = false;
      if (summary?.running && !summary.calibrated && !pending) void command('stop');
    }
  };
}
