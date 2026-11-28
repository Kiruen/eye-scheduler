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

export function mountGaze(panel, core) {
  const section = document.createElement('section');
  section.className = 'gaze-panel';
  section.setAttribute('aria-labelledby', 'gaze-heading');
  section.innerHTML = [
    '<div class="section-heading"><div><h3 id="gaze-heading">摄像头视线统计</h3>',
    '<p>用本机 YOLO 检测睁闭眼，结合面向估算看屏时长。</p></div>',
    '<span class="gaze-state" role="status">未开启</span></div>',
    '<dl class="gaze-metrics">',
    ...headings.map(([key, title]) => '<div><dt>' + title + '</dt><dd data-gaze="' + key + '">—</dd></div>'),
    '</dl>',
    '<div class="gaze-controls"><label>摄像头编号 <input type="number" min="0" max="15" step="1" value="0" required></label>',
    '<button type="button" data-tech-doc="gaze-start">开启摄像头</button>',
    '<button type="button" class="outline" data-tech-doc="gaze-calibrate" disabled>校准屏幕中心</button>',
    '<button type="button" class="outline" data-tech-doc="gaze-stop" disabled>停止统计</button></div>',
    '<p class="gaze-feedback" role="status"></p>',
    '<p class="gaze-help">把摄像头放在屏幕附近，开启后校准屏幕中心。无法判定时暂停累计。</p>',
  ].join('');
  panel.insertBefore(section, panel.querySelector('.local-model'));
  const state = section.querySelector('.gaze-state');
  const feedback = section.querySelector('.gaze-feedback');
  const camera = section.querySelector('input');
  const [start, calibrate, stop] = section.querySelectorAll('button');
  const values = Object.fromEntries(headings.map(([key]) => [key, section.querySelector('[data-gaze=' + key + ']')]));
  let summary;
  let pending = false;
  let generation = 0;
  let timer;

  function controls() {
    const running = summary?.running === true;
    start.disabled = pending || running;
    camera.disabled = pending || running;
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
    if (pending || (action === 'start' && !camera.reportValidity())) return;
    clearTimeout(timer);
    const requestGeneration = ++generation;
    pending = true;
    controls();
    feedback.textContent = '';
    const operation = {start: '开启摄像头', stop: '停止统计', calibrate: '校准屏幕中心'}[action];
    state.textContent = operation + '…';
    try {
      const args = action === 'start' ? {cameraIndex: camera.valueAsNumber} : undefined;
      const result = await core.invoke('gaze_' + action, args);
      render(result);
    } catch (error) {
      state.textContent = operation + '失败';
      feedback.textContent = String(error);
    } finally {
      pending = false;
      controls();
      if (summary?.running) timer = setTimeout(() => void poll(requestGeneration), 700);
    }
  }

  start.addEventListener('click', () => void command('start'));
  calibrate.addEventListener('click', () => void command('calibrate'));
  stop.addEventListener('click', () => void command('stop'));
  if (core) void poll(generation);
}
