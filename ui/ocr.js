import { registerInterfaceDocs } from './interface-docs.js';

const storageKey = 'eye-scheduler.ocr-settings';
const model = 'PP-OCRv6 · ONNX Runtime CPU';
const limits = {confidence: [0, 1], changeThreshold: [1, 255]};
const sources = {
  hotspot: ['识别屏幕热点', '捕获主屏双帧，按帧差选择区域，将实际裁剪图送入 OCR。', ['主屏双帧','热区裁剪','检测与识别']],
  fixture: ['运行内置样例', '生成固定中文图像，验证本机模型的加载、识别和文字框。', ['固定中文样例','本地模型','逐行结果']],
  image: ['识别本地图像', '在本机解码图片，最长边缩放至 2048 像素后，用 PNG 传给 OCR。', ['本机文件','有界 PNG','逐行结果']],
};
for (const [source, [title, summary, flow]] of Object.entries(sources)) {
  registerInterfaceDocs({
    ['ocr-' + source]: {
      title, summary, flow, api: 'Tauri ocr_run · RapidOCR',
      usage: source === 'hotspot' ? '在倒计时结束后的两秒内切换文字，调整帧差阈值可改变热区选择。'
        : '在结果中核对输入图像、文字位置、行置信度与耗时。',
      example: "const result = await invoke('ocr_run', {\n  source: '" + source + "', settings: { confidence: 0.55 }" +
        (source === 'image' ? ', image: base64Png' : '') + "\n});\nconsole.log(result.ocr?.lines);",
    },
  });
}
registerInterfaceDocs({
  'ocr-status': {
    title: '检查识别运行时', api: 'Tauri ocr_status',
    summary: '检查应用旁的 Python、RapidOCR 与预装模型文件。',
    flow: ['本机运行时', '导入与模型文件检查', '准备状态'],
    usage: '运行内置样例可进一步验证实际模型推理。',
    example: "const { ready, rotationReady } = await invoke('ocr_status');",
  },
});

async function normalizeImage(file) {
  if (file.size > 16 * 1024 * 1024) throw new Error('请选择 16 MB 以内的图片。');
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const surface = document.createElement('canvas');
    surface.width = Math.max(1, Math.round(bitmap.width * scale));
    surface.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = surface.getContext('2d', {alpha: false});
    context.fillStyle = 'white';
    context.fillRect(0, 0, surface.width, surface.height);
    context.drawImage(bitmap, 0, 0, surface.width, surface.height);
    return surface.toDataURL('image/png').split(',')[1];
  } finally {
    bitmap.close();
  }
}

export function mountOcr(panel, core, {queueProbe, speak, onResult}) {
  panel.innerHTML = [
    '<div class="section-heading"><div><h2>本地 OCR</h2><p>从屏幕变化区域、内置样例或图像文件识别文字。</p></div>',
    '<div class="actions"><span class="ocr-runtime" role="status">等待检查</span>',
    '<button type="button" class="outline" data-tech-doc="ocr-status">检查组件</button></div></div>',
    '<div class="ocr-controls"><button type="button" data-tech-doc="ocr-hotspot">识别屏幕热点</button>',
    '<button type="button" class="outline" data-tech-doc="ocr-fixture">运行内置样例</button>',
    '<button type="button" class="outline" data-tech-doc="ocr-image">选择图像</button>',
    '<input class="ocr-file" type="file" accept="image/png,image/jpeg,image/webp,image/bmp,image/gif" hidden></div>',
    '<details class="ocr-settings"><summary>识别参数</summary>',
    '<div class="ocr-controls">',
    '<label>最低置信度 <input name="confidence" type="number" min="0" max="1" step="0.01" value="0.55" required></label>',
    '<label>热点帧差阈值 <input name="changeThreshold" type="number" min="1" max="255" step="1" value="24" required></label>',
    '<label><input name="detectRotation" type="checkbox"> 校正倒置文字</label>',
    '<button type="button" class="outline ocr-reset">恢复默认</button></div></details>',
    '<p class="ocr-status" role="status"></p>',
    '<div class="ocr-results" hidden>',
    '<figure><canvas class="ocr-preview" aria-label="送入识别的实际图像及文字框"></canvas>',
    '<figcaption>实际识别图像 <span class="ocr-dimensions"></span></figcaption></figure>',
    '<div class="ocr-text"><div class="section-heading"><h3>逐行识别</h3></div>',
    '<ol></ol><div class="ocr-controls"><button type="button" class="outline ocr-copy">复制文本</button>',
    '<button type="button" class="outline ocr-speak" data-tech-doc="synthesize">播报文本</button></div></div></div>',
  ].join('');
  const find = (selector) => panel.querySelector(selector);
  const status = find('.ocr-status');
  const runtime = find('.ocr-runtime');
  const preview = find('.ocr-preview');
  const resultPanel = find('.ocr-results');
  const file = find('.ocr-file');
  const [confidence, changeThreshold, detectRotation] = panel.querySelectorAll('[name]');
  const sourceButtons = [...panel.querySelectorAll('[data-tech-doc^="ocr-"]:not([data-tech-doc="ocr-status"])')];
  const copy = find('.ocr-copy');
  const say = find('.ocr-speak');
  let text = '';
  let busy = false;
  let verified = false;
  let resultId = 0;

  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    for (const input of [confidence, changeThreshold]) {
      const value = saved?.[input.name];
      if (!Number.isFinite(value)) continue;
      input.value = String(value);
      if (!input.validity.valid) input.value = input.defaultValue;
    }
    detectRotation.checked = saved?.detectRotation === true;
  } catch {}

  function readSettings() {
    return {confidence: confidence.valueAsNumber, changeThreshold: changeThreshold.valueAsNumber,
      detectRotation: detectRotation.checked};
  }
  function saveSettings() {
    const settings = readSettings();
    if (!Object.entries(limits).every(([key, [min, max]]) => settings[key] >= min && settings[key] <= max)) return;
    if (![confidence, changeThreshold].every(input => input.validity.valid)) return;
    try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch {}
  }
  for (const input of [confidence, changeThreshold, detectRotation]) input.addEventListener('change', saveSettings);
  find('.ocr-reset').addEventListener('click', () => {
    confidence.value = confidence.defaultValue;
    changeThreshold.value = changeThreshold.defaultValue;
    detectRotation.checked = false;
    saveSettings();
  });

  async function refreshStatus(force = false) {
    if (verified && !force) return;
    verified = true;
    const button = find('[data-tech-doc="ocr-status"]');
    button.disabled = true;
    runtime.textContent = '检查中…';
    try {
      if (!core) throw new Error('请在 EyeScheduler 桌面应用中使用 OCR。');
      const state = await core.invoke('ocr_status');
      runtime.dataset.ready = String(state.ready);
      runtime.textContent = state.ready ? '运行时就绪' : '组件不可用';
      runtime.title = state.ready ? state.models : '';
      if (!state.ready) status.textContent = state.error;
      else if (!state.rotationReady) status.textContent = '基础模型已就绪，倒置校正模型缺失。';
      else if (!busy && force) status.textContent = model + ' · 检查通过';
    } catch (error) {
      runtime.dataset.ready = 'false';
      runtime.textContent = '检查失败';
      status.textContent = String(error);
    } finally {
      button.disabled = false;
    }
  }
  find('[data-tech-doc="ocr-status"]').addEventListener('click', () => void refreshStatus(true));

  function display(result, request) {
    const ocr = result.ocr;
    text = result.text ?? '';
    if (!ocr) {
      status.textContent = result.note ?? '没有可识别的区域。';
      return;
    }
    const {lines, imageWidth, imageHeight, previewPng} = ocr;
    const list = find('.ocr-text ol');
    list.replaceChildren(...lines.map(line => {
      const row = document.createElement('li');
      const content = document.createElement('span');
      const score = document.createElement('small');
      content.textContent = line.text;
      score.textContent = (line.confidence * 100).toFixed(1) + '%';
      row.append(content, score);
      return row;
    }));
    copy.disabled = say.disabled = !text;
    find('.ocr-dimensions').textContent = imageWidth + ' × ' + imageHeight;
    status.textContent = lines.length + ' 行 · 推理 ' + ocr.inferenceMs + ' ms · 加载 ' + ocr.loadMs + ' ms';
    preview.hidden = true;
    const image = new Image();
    image.onload = () => {
      if (request !== resultId) return;
      preview.width = imageWidth;
      preview.height = imageHeight;
      const context = preview.getContext('2d');
      context.drawImage(image, 0, 0);
      context.strokeStyle = '#00b375';
      context.lineWidth = Math.max(2, imageWidth / 360);
      for (const {box} of lines) {
        if (!box?.length) continue;
        context.beginPath();
        context.moveTo(...box[0]);
        for (const point of box.slice(1)) context.lineTo(...point);
        context.closePath();
        context.stroke();
      }
      preview.hidden = false;
    };
    image.src = 'data:image/png;base64,' + previewPng;
    resultPanel.hidden = false;
  }

  async function run(source, settings, selected) {
    if (busy) return;
    busy = true;
    const request = ++resultId;
    const controls = [...sourceButtons, confidence, changeThreshold, detectRotation, find('.ocr-reset')];
    for (const control of controls) control.disabled = true;
    status.textContent = source === 'hotspot' ? '已开始采样，请在两秒内切换文字。' : '正在识别…';
    resultPanel.hidden = true;
    text = '';
    try {
      if (!core) throw new Error('请在 EyeScheduler 桌面应用中使用 OCR。');
      const image = selected ? await normalizeImage(selected) : null;
      const result = await core.invoke('ocr_run', {source, settings, image});
      display(result, request);
      onResult?.(result, source);
    } catch (error) {
      status.textContent = String(error);
    } finally {
      busy = false;
      for (const control of controls) control.disabled = false;
    }
  }

  function submit(source, selected) {
    const invalid = [confidence, changeThreshold].find(input => !input.validity.valid);
    if (invalid) {
      find('.ocr-settings').open = true;
      invalid.reportValidity();
      return;
    }
    saveSettings();
    const settings = readSettings();
    if (source === 'hotspot') queueProbe('ocr-hotspot', () => run(source, settings), sources.hotspot[0]);
    else void run(source, settings, selected);
  }
  find('[data-tech-doc="ocr-hotspot"]').addEventListener('click', () => submit('hotspot'));
  find('[data-tech-doc="ocr-fixture"]').addEventListener('click', () => submit('fixture'));
  find('[data-tech-doc="ocr-image"]').addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const [selected] = file.files;
    if (selected) submit('image', selected);
    file.value = '';
  });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = '已复制识别文本。';
    } catch {
      status.textContent = '剪贴板不可用，可直接选择识别文本复制。';
    }
  });
  say.addEventListener('click', () => { if (text) void speak(text); });

  return {getText: () => text, refreshStatus};
}
