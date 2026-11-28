import {registerInterfaceDocs} from './interface-docs.js';

registerInterfaceDocs({
  'jev-advise': {
    title: 'Jev 调度建议',
    api: 'TypeSafe System One · Choice',
    summary: '用调度阶段、空闲时长和近期事件计数选择一项建议，并返回三个选项的概率。',
    flow: ['调度快照或样例', 'Jev 三选一', '建议与置信度'],
    usage: '在 Jev 页面可预览请求、调整复核阈值并试跑样例。',
    example: "const advice = await core.invoke('jev_advise', {source: 'waiting'});\nconsole.log(advice.choice, advice.probabilities);",
  },
});

const labels = {
  keep_watching: '保持睁眼',
  wait_for_stable_signal: '等待信号稳定',
  continue_rest: '继续休息',
};
const defaults = {confidence: 0.8, lookbackMs: 2000, timeoutMs: 5000};
const settingsKey = 'eyescheduler-jev-settings';

function savedSettings() {
  try { return {...defaults, ...JSON.parse(localStorage.getItem(settingsKey))}; }
  catch { return {...defaults}; }
}

export function createJevClient(core) {
  return {
    status: () => core.invoke('jev_status'),
    preview: (source) => core.invoke('jev_preview', {source, settings: savedSettings()}),
    advise: (source = 'live') => core.invoke('jev_advise', {source, settings: savedSettings()}),
  };
}

function decisionLabel(result) {
  return labels[result.choice] + ' · 置信度 ' + Math.round(result.confidence * 100) + '%' +
    (result.requiresReview ? ' · 需要复核' : '') + ' · ' + result.elapsedMs + ' ms · ' + result.model;
}

export function mountJev(core, panel, shortcut) {
  panel.innerHTML = `
    <div class="section-heading"><div><h2>Jev 决策</h2>
    <p>TypeSafe System One · jev-latest</p></div><button id="jev-refresh">检查配置</button></div>
    <p id="jev-status" role="status"></p>
    <p>凭据从进程环境的 <code>TYPESAFE_API_KEY</code> 读取。只有运行测试或获取建议时才向 TypeSafe 发送数据。</p>
    <form id="jev-settings">
      <div class="voice-fields">
        <label>复核阈值 % <input name="confidence" type="number" min="50" max="100" step="1" required></label>
        <label>事件回看 ms <input name="lookbackMs" type="number" min="500" max="10000" step="100" required></label>
        <label>请求超时 ms <input name="timeoutMs" type="number" min="1000" max="15000" step="100" required></label>
        <button type="button" id="jev-reset">恢复默认</button>
      </div>
    </form>
    <div class="divider"></div>
    <div class="voice-fields">
      <label>测试输入 <select id="jev-source">
        <option value="waiting">样例 · 等待信号稳定</option>
        <option value="dialog">样例 · 对话框出现</option>
        <option value="live">实时调度快照</option>
      </select></label>
      <button id="jev-preview">预览请求</button><button id="jev-run" data-tech-doc="jev-advise" aria-disabled="true">运行测试</button>
    </div>
    <p id="jev-result" role="status"></p>
    <div id="jev-probabilities" class="jev-probabilities" hidden></div>
    <details id="jev-request" class="interface-code" open><summary>请求 JSON</summary><pre>选择测试输入后预览。</pre></details>
  `;
  shortcut.innerHTML = `
    <div class="divider"></div><div class="section-heading">
      <div><h3>Jev 调度建议</h3><p>使用 Jev 页面中已保存的配置。</p></div>
      <div class="actions"><button data-page="jev">Jev 配置与测试</button>
      <button id="jev-live" data-tech-doc="jev-advise" aria-disabled="true">分析当前状态</button></div>
    </div><p id="jev-live-result" role="status"></p>
  `;
  const find = (id) => document.getElementById(id);
  const form = find('jev-settings');
  const buttons = [find('jev-run'), find('jev-live')];
  const request = find('jev-request').querySelector('pre');
  const probabilities = find('jev-probabilities');
  let available = false;
  let busy = false;

  function displaySettings(settings) {
    form.elements.confidence.value = Math.round(settings.confidence * 100);
    form.elements.lookbackMs.value = settings.lookbackMs;
    form.elements.timeoutMs.value = settings.timeoutMs;
  }

  function saveSettings() {
    if (!form.reportValidity()) return false;
    localStorage.setItem(settingsKey, JSON.stringify({
      confidence: form.elements.confidence.valueAsNumber / 100,
      lookbackMs: form.elements.lookbackMs.valueAsNumber,
      timeoutMs: form.elements.timeoutMs.valueAsNumber,
    }));
    return true;
  }

  function showProbabilities(result) {
    probabilities.replaceChildren(...Object.entries(labels).map(([choice, label]) => {
      const row = document.createElement('label');
      const meter = document.createElement('meter');
      const value = result.probabilities[choice];
      meter.min = 0;
      meter.max = 1;
      meter.value = value;
      row.append(label, meter, Math.round(value * 100) + '%');
      return row;
    }));
    probabilities.hidden = false;
  }

  displaySettings(savedSettings());
  form.addEventListener('submit', (event) => { event.preventDefault(); saveSettings(); });
  form.addEventListener('change', saveSettings);
  find('jev-reset').addEventListener('click', () => { displaySettings(defaults); saveSettings(); });
  const status = find('jev-status');
  const preview = find('jev-preview');
  const refresh = find('jev-refresh');
  if (!core) {
    status.textContent = '请在 EyeScheduler 桌面窗口中运行 Jev。';
    preview.disabled = refresh.disabled = true;
    return;
  }
  const client = createJevClient(core);

  async function refreshStatus() {
    refresh.disabled = true;
    status.textContent = '检查本机凭据…';
    try {
      available = await client.status();
      status.textContent = available ? '已读取凭据，可运行测试。' : '设置 TYPESAFE_API_KEY 后重新启动 EyeScheduler。';
    } catch (error) {
      available = false;
      status.textContent = String(error);
    } finally {
      refresh.disabled = false;
      for (const button of buttons) button.setAttribute('aria-disabled', String(!available));
    }
  }

  async function run(source, output, standalone) {
    if (!available || busy || (standalone && !saveSettings())) return;
    busy = true;
    for (const button of buttons) button.disabled = true;
    output.textContent = '正在请求 Jev…';
    if (standalone) probabilities.hidden = true;
    try {
      const result = await client.advise(source);
      output.textContent = decisionLabel(result);
      if (standalone) {
        request.textContent = JSON.stringify(result.request, null, 2);
        showProbabilities(result);
      }
    } catch (error) {
      output.textContent = String(error);
    } finally {
      busy = false;
      for (const button of buttons) button.disabled = false;
    }
  }

  preview.addEventListener('click', async () => {
    if (!saveSettings()) return;
    preview.disabled = true;
    try { request.textContent = JSON.stringify(await client.preview(find('jev-source').value), null, 2); }
    catch (error) { request.textContent = String(error); }
    finally { preview.disabled = false; }
  });
  refresh.addEventListener('click', refreshStatus);
  find('jev-run').addEventListener('click', () => run(find('jev-source').value, find('jev-result'), true));
  find('jev-live').addEventListener('click', () => run('live', find('jev-live-result'), false));
  void refreshStatus();
}
