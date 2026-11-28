const adviceLabels = {
  keep_watching: '建议继续关注',
  likely_waiting: '可能正在等待',
  uncertain: '画面证据不足',
};
const settingsKey = 'eye-scheduler.local-model-settings';

export function mountLocalModel(panel, core, queueProbe, ocrText) {
  const section = document.createElement('section');
  section.className = 'local-model';
  section.setAttribute('aria-labelledby', 'local-model-heading');
  section.innerHTML = `
    <div class="section-heading">
      <div><h3 id="local-model-heading">本地模型 · Qwen3.5 2B</h3>
      <p>总结热点文字，或采集一张主屏画面获取调度建议。截图通过本机 Ollama 推理。</p></div>
    </div>
    <div class="voice-fields local-model-mode"><label><input type="checkbox" name="think"> 启用推理</label>
      <span>推理模式会使用更多生成 token 和时间。</span></div>
    <details class="local-model-setup">
      <summary>生成参数</summary>
      <div class="voice-fields local-model-settings">
        <label>温度 <input type="number" name="temperature" min="0" max="2" step="0.01"></label>
        <label>Top-p <input type="number" name="topP" min="0.01" max="1" step="0.01" value="0.9" required></label>
        <label>上下文长度 <input type="number" name="contextTokens" min="4096" max="32768" step="1" value="4096" required></label>
        <label>生成上限 <input type="number" name="outputTokens" min="64" max="8192" step="1" aria-describedby="local-model-token-help"></label>
        <label>截图长边 <select name="imageEdge"><option value="960">960 px</option><option value="1280">1280 px</option></select></label>
        <button type="button" class="outline local-model-reset">恢复默认</button>
      </div>
      <p id="local-model-token-help">上下文和生成上限以 token 为单位。温度和生成上限留空时使用自动值，推理 token 计入生成上限。</p>
    </details>
    <div class="actions">
      <button data-tech-doc="summarize_ocr">总结热点文字</button>
      <button data-tech-doc="analyze_screen">分析主屏</button>
    </div>
    <p class="local-model-status" role="status"></p>
    <div class="local-model-result" hidden>
      <strong></strong><p></p><small></small>
    </div>
    <details class="local-model-setup">
      <summary>安装本机模型</summary>
      <p>安装并启动 Windows 版 Ollama，随后下载模型。</p>
      <pre>ollama pull qwen3.5:2b</pre>
    </details>`;
  panel.append(section);
  const [summarize, analyze, status, result, reset] = [
    '[data-tech-doc="summarize_ocr"]', '[data-tech-doc="analyze_screen"]',
    '[role="status"]', '.local-model-result', '.local-model-reset',
  ].map(selector => section.querySelector(selector));
  const [headline, summary, reason] = result.children;
  const controls = Array.from(section.querySelectorAll('input[name], select[name]'));
  const [think, temperature, topP, contextTokens, outputTokens, imageEdge] = controls;
  const readSettings = () => ({
    think: think.checked,
    temperature: temperature.value === '' ? null : temperature.valueAsNumber,
    topP: topP.valueAsNumber,
    contextTokens: contextTokens.valueAsNumber,
    outputTokens: outputTokens.value === '' ? null : outputTokens.valueAsNumber,
    imageEdge: Number(imageEdge.value),
  });
  const syncOutputLimit = () => {
    temperature.placeholder = think.checked ? '自动 0.6' : '自动 0';
    outputTokens.placeholder = think.checked ? '自动 384' : '自动 320';
    outputTokens.max = String(Math.min(8192, contextTokens.valueAsNumber - 1));
  };
  try {
    const saved = JSON.parse(localStorage.getItem(settingsKey));
    think.checked = saved?.think === true;
    for (const input of controls.slice(1)) {
      const value = saved?.[input.name];
      if (!Number.isFinite(value)) continue;
      input.value = String(value);
      if (input === imageEdge && input.value === '') input.selectedIndex = 0;
      else if (!input.validity.valid) input.value = input.defaultValue;
    }
  } catch {}
  syncOutputLimit();
  if (!outputTokens.validity.valid) outputTokens.value = '';

  function saveSettings() {
    syncOutputLimit();
    if (!controls.every(input => input.validity.valid)) return;
    try { localStorage.setItem(settingsKey, JSON.stringify(readSettings())); } catch {}
  }
  for (const input of controls) input.addEventListener('change', saveSettings);
  reset.addEventListener('click', () => {
    think.checked = false;
    for (const input of [temperature, topP, contextTokens, outputTokens]) input.value = input.defaultValue;
    imageEdge.selectedIndex = 0;
    saveSettings();
  });

  async function infer(command, input) {
    if (!core) {
      status.textContent = '请在 EyeScheduler 桌面应用中运行本地模型。';
      return;
    }
    if (analyze.disabled) return;
    syncOutputLimit();
    const invalid = controls.find(control => !control.validity.valid);
    if (invalid) {
      section.querySelector('.local-model-settings').parentElement.open = true;
      invalid.reportValidity();
      status.textContent = '请检查生成参数。生成上限须小于上下文长度。';
      return;
    }
    const settings = readSettings();
    const busyControls = [summarize, analyze, reset, ...controls];
    for (const control of busyControls) control.disabled = true;
    status.textContent = command === 'analyze_screen' ? '正在分析主屏…' : '正在总结热点文字…';
    result.hidden = true;
    try {
      const output = await core.invoke(command, {settings, ...input});
      headline.textContent = output.advice ? adviceLabels[output.advice] : '热点摘要';
      summary.textContent = output.summary;
      reason.textContent = output.reason ?? '';
      const mode = output.thinking_fallback ? '推理用完预算，改用直接生成' : settings.think ? '推理开启' : '推理关闭';
      status.textContent = output.model + ' · ' + mode + ' · ' + (output.ms / 1000).toFixed(2) + ' 秒';
      result.hidden = false;
    } catch (error) {
      status.textContent = String(error);
    } finally {
      for (const control of busyControls) control.disabled = false;
    }
  }

  summarize.addEventListener('click', () => {
    const text = ocrText();
    if (text) void infer('summarize_ocr', {text});
    else status.textContent = '请先运行热点文字或 OCR 样例。';
  });
  analyze.addEventListener('click', () => {
    queueProbe('analyze_screen', () => infer('analyze_screen', {}), '分析主屏');
  });
}
