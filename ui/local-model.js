const adviceLabels = {
  keep_watching: '建议继续关注',
  likely_waiting: '可能正在等待',
  uncertain: '画面证据不足',
};
const settingsKey = 'eye-scheduler.local-model-settings';
const defaults = { think: false, temperature: null, topP: 0.9, contextTokens: 4096, outputTokens: null, imageEdge: 960 };
const samples = {
  complete: '构建成功。12 项测试全部通过。生成的报告等待人工查看。',
  error: '构建失败。配置文件缺少 API_BASE_URL，部署已暂停。补齐环境变量后重新执行构建。',
};
const readinessLabels = {
  ready: 'Qwen3.5 2B 已就绪',
  missing_model: 'Ollama 已连接，请下载 Qwen3.5 2B',
  unavailable: 'Ollama 无法连接，请先启动服务',
};

export function loadLocalModelSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(settingsKey));
    const settings = { ...defaults, ...saved };
    const inRange = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
    const contextTokens = Number.isInteger(settings.contextTokens) && inRange(settings.contextTokens, 4096, 32768)
      ? settings.contextTokens : defaults.contextTokens;
    return {
      think: settings.think === true,
      temperature: inRange(settings.temperature, 0, 2) ? settings.temperature : defaults.temperature,
      topP: inRange(settings.topP, 0.01, 1) ? settings.topP : defaults.topP,
      contextTokens,
      outputTokens: Number.isInteger(settings.outputTokens) && inRange(settings.outputTokens, 64, 8192) &&
        settings.outputTokens < contextTokens ? settings.outputTokens : defaults.outputTokens,
      imageEdge: settings.imageEdge === 1280 ? 1280 : defaults.imageEdge,
    };
  } catch {
    return { ...defaults };
  }
}

export function createLocalModelClient(core) {
  async function invoke(command, input = {}) {
    if (!core) throw new Error('请在 EyeScheduler 桌面应用中运行本地模型。');
    return core.invoke(command, input);
  }
  return {
    status: () => invoke('local_model_status'),
    captureScreen: (settings = loadLocalModelSettings()) => invoke('capture_model_screen', {settings}),
    summarize: (text, settings = loadLocalModelSettings()) => invoke('summarize_ocr', {text, settings}),
    analyzeScreen: (imagePng, settings = loadLocalModelSettings()) => invoke('analyze_screen', {imagePng, settings}),
    describeRegion: (imagePng, settings = loadLocalModelSettings()) => invoke('describe_region', {imagePng, settings}),
  };
}

function waitingFixture(width) {
  const canvas = document.createElement('canvas');
  const height = Math.round(width * 9 / 16);
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.scale(width / 960, height / 540);
  context.fillStyle = '#0f1922';
  context.fillRect(0, 0, 960, 540);
  context.fillStyle = '#202f40';
  context.fillRect(228, 155, 504, 218);
  context.fillStyle = '#edf5f3';
  context.font = 'bold 30px "Microsoft YaHei", sans-serif';
  context.fillText('正在生成构建报告', 260, 218);
  context.fillStyle = '#adbecf';
  context.font = '24px "Microsoft YaHei", sans-serif';
  context.fillText('正在处理 3 / 8 项 · 请稍候', 260, 270);
  context.fillStyle = '#16232f';
  context.fillRect(260, 308, 440, 16);
  context.fillStyle = '#55c7a6';
  context.fillRect(260, 308, 165, 16);
  return { imagePng: canvas.toDataURL('image/png').split(',')[1], width, height };
}

export function mountLocalModel(panel, core, queueProbe, ocrText) {
  const section = document.createElement('section');
  section.className = 'local-model';
  section.setAttribute('aria-labelledby', 'local-model-heading');
  section.innerHTML = `
    <div class="section-heading">
      <div><h3 id="local-model-heading">本地模型 · Qwen3.5 2B</h3>
      <p>通过本机 Ollama 测试文字摘要和画面调度建议。</p></div>
      <div class="local-model-readiness"><span role="status" data-model-readiness>正在检查 Ollama…</span>
        <button class="outline" data-model-refresh data-tech-doc="local_model_status">重新检查</button></div>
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
    <div class="local-model-tests">
      <section class="local-model-test">
        <h4>文字摘要</h4>
        <label for="local-model-text">测试文本</label>
        <textarea id="local-model-text" rows="5" maxlength="1600" placeholder="粘贴文字，或载入 OCR 和示例"></textarea>
        <div class="actions">
          <button type="button" class="outline" data-model-ocr>载入热点 OCR</button>
          <label>样例 <select data-model-text-sample><option value="">选择样例</option><option value="complete">构建完成</option><option value="error">构建失败</option></select></label>
          <button data-tech-doc="summarize_ocr">生成摘要</button>
        </div>
      </section>
      <section class="local-model-test">
        <h4>画面判断</h4>
        <div class="actions">
          <button class="outline" data-model-capture data-tech-doc="capture_model_screen">采集主屏预览</button>
          <button class="outline" data-model-image-sample>载入进度样例</button>
          <button data-tech-doc="analyze_screen" disabled>分析预览</button>
          <button class="outline" data-model-clear disabled>清除预览</button>
        </div>
        <figure class="local-model-preview" hidden><img alt="本次分析使用的截图"><figcaption></figcaption></figure>
      </section>
    </div>
    <p class="local-model-status" data-model-result-status role="status"></p>
    <div class="local-model-result" hidden>
      <strong></strong><p></p><small></small>
    </div>
    <details class="local-model-setup">
      <summary>安装本机模型</summary>
      <p>安装并启动 Windows 版 Ollama，随后下载模型。</p>
      <pre>ollama pull qwen3.5:2b</pre>
    </details>`;
  panel.append(section);
  const client = createLocalModelClient(core);
  const [summarize, analyze, status, result, reset] = [
    '[data-tech-doc="summarize_ocr"]', '[data-tech-doc="analyze_screen"]',
    '[data-model-result-status]', '.local-model-result', '.local-model-reset',
  ].map(selector => section.querySelector(selector));
  const [readiness, refresh, capture, imageSample, textSample, loadOcr, text, preview, clear] = [
    '[data-model-readiness]', '[data-model-refresh]', '[data-model-capture]', '[data-model-image-sample]',
    '[data-model-text-sample]', '[data-model-ocr]', '#local-model-text', '.local-model-preview', '[data-model-clear]',
  ].map(selector => section.querySelector(selector));
  const [headline, summary, reason] = result.children;
  const [previewImage, previewCaption] = preview.children;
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
  const saved = loadLocalModelSettings();
  think.checked = saved.think;
  for (const input of controls.slice(1)) {
    input.value = saved[input.name] ?? '';
  }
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

  let currentImage;
  let working = false;
  const busyControls = [summarize, analyze, capture, imageSample, reset, loadOcr, text, textSample, ...controls];
  const setBusy = busy => {
    working = busy;
    for (const control of busyControls) control.disabled = busy;
    analyze.disabled = clear.disabled = busy || !currentImage;
  };
  function validSettings() {
    syncOutputLimit();
    const invalid = controls.find(control => !control.validity.valid);
    if (invalid) {
      section.querySelector('.local-model-settings').parentElement.open = true;
      invalid.reportValidity();
      status.textContent = '请检查生成参数。生成上限须小于上下文长度。';
      return null;
    }
    return readSettings();
  }

  async function infer(label, operation) {
    if (working) return;
    const settings = validSettings();
    if (!settings) return;
    setBusy(true);
    status.textContent = label;
    result.hidden = true;
    try {
      const output = await operation(settings);
      headline.textContent = output.advice ? adviceLabels[output.advice] : '文字摘要';
      summary.textContent = output.summary;
      reason.textContent = output.reason ?? '';
      const mode = output.thinking_fallback ? '推理用完预算，改用直接生成' : settings.think ? '推理开启' : '推理关闭';
      status.textContent = output.model + ' · ' + mode + ' · ' + (output.ms / 1000).toFixed(2) + ' 秒';
      result.hidden = false;
    } catch (error) {
      status.textContent = String(error);
    } finally {
      setBusy(false);
    }
  }

  async function checkReadiness() {
    refresh.disabled = true;
    readiness.textContent = '正在检查 Ollama…';
    delete readiness.dataset.state;
    try {
      const output = await client.status();
      readiness.dataset.state = output.readiness;
      readiness.textContent = readinessLabels[output.readiness] ?? 'Ollama 状态未知';
    } catch (error) {
      readiness.dataset.state = 'unavailable';
      readiness.textContent = String(error);
    } finally {
      refresh.disabled = false;
    }
  }

  function showPreview(image, label) {
    currentImage = image.imagePng;
    previewImage.src = 'data:image/png;base64,' + currentImage;
    const time = image.ms === undefined ? '' : ' · ' + image.ms + ' ms';
    previewCaption.textContent = label + ' · ' + image.width + ' × ' + image.height + time;
    preview.hidden = false;
    analyze.disabled = clear.disabled = working;
    result.hidden = true;
    status.textContent = '';
  }

  refresh.addEventListener('click', checkReadiness);
  void checkReadiness();
  loadOcr.addEventListener('click', () => {
    const ocr = ocrText?.();
    if (ocr) {
      text.value = Array.from(ocr).slice(0, 1600).join('');
      textSample.value = '';
      status.textContent = '';
      text.focus();
    } else {
      status.textContent = '暂无热点 OCR。可在画面页采集文字，也可以粘贴或选择样例。';
    }
  });
  textSample.addEventListener('change', () => {
    if (textSample.value) text.value = samples[textSample.value];
    status.textContent = '';
  });
  text.addEventListener('input', () => { textSample.value = ''; });
  summarize.addEventListener('click', () => {
    const value = text.value.trim();
    if (value) void infer('正在生成摘要…', settings => client.summarize(value, settings));
    else {
      status.textContent = '请输入测试文字，或载入 OCR 与样例。';
      text.focus();
    }
  });
  capture.addEventListener('click', () => {
    queueProbe('capture_model_screen', async () => {
      if (working) return;
      const settings = validSettings();
      if (!settings) return;
      setBusy(true);
      status.textContent = '正在采集主屏…';
      try {
        showPreview(await client.captureScreen(settings), '主屏预览');
      } catch (error) {
        status.textContent = String(error);
      } finally {
        setBusy(false);
      }
    }, '采集主屏预览');
  });
  imageSample.addEventListener('click', () => showPreview(waitingFixture(Number(imageEdge.value)), '进度样例'));
  clear.addEventListener('click', () => {
    currentImage = undefined;
    previewImage.removeAttribute('src');
    preview.hidden = result.hidden = true;
    analyze.disabled = clear.disabled = true;
    status.textContent = '';
  });
  analyze.addEventListener('click', () => {
    const imagePng = currentImage;
    if (imagePng) void infer('正在分析预览…', settings => client.analyzeScreen(imagePng, settings));
  });
}
