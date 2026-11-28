const restMessage = '任务仍在等待，可以闭眼休息。';

export function mountClosedEyes(parent, speech) {
  const panel = document.createElement('section');
  panel.id = 'closed-eyes-panel';
  panel.className = 'panel';
  panel.hidden = true;
  panel.innerHTML = `
    <div class="section-heading">
      <div><h2>闭眼中</h2><p>用简短语音听取当前等待状态。</p></div>
      <output class="pill" id="closed-eyes-state">等待调度状态</output>
    </div>
    <div class="voice-fields">
      <label><input type="checkbox" id="closed-eyes-announce"> 每次进入休息播报一次</label>
    </div>
    <blockquote>任务仍在等待，可以闭眼休息。</blockquote>
    <div class="actions">
      <button data-tech-doc="synthesize" id="closed-eyes-preview">试听短播报</button>
      <button class="outline" id="closed-eyes-stop">停止播报</button>
    </div>
    <p id="closed-eyes-audio" role="status"></p>
    <p><button class="outline" data-page="voice">设置语速和音色</button></p>
  `;
  parent.prepend(panel);
  const announce = panel.querySelector('#closed-eyes-announce');
  const state = panel.querySelector('#closed-eyes-state');
  const preview = panel.querySelector('#closed-eyes-preview');
  const audioStatus = panel.querySelector('#closed-eyes-audio');
  announce.checked = localStorage.getItem('closed-eyes-announce') === 'true';
  announce.disabled = preview.disabled = !speech;
  announce.addEventListener('change', async () => {
    localStorage.setItem('closed-eyes-announce', String(announce.checked));
    if (!announce.checked) {
      audioStatus.textContent = '';
      return;
    }
    audioStatus.textContent = '正在准备本地播报音频…';
    try {
      await speech.prepare(restMessage);
      if (announce.checked) audioStatus.textContent = '短播报音频已准备好。';
    } catch (error) {
      if (announce.checked) audioStatus.textContent = String(error);
    }
  });
  preview.addEventListener('click', () => { void speech.speak(restMessage); });
  panel.querySelector('#closed-eyes-stop').addEventListener('click', () => speech?.stop());
  return (previous, next) => {
    const resting = next === 'resting';
    const label = resting ? '休息提示中' : '等待休息提示';
    if (state.textContent !== label) state.textContent = label;
    if (previous && previous !== 'resting' && resting && announce.checked) {
      speech?.schedule(restMessage);
    }
  };
}
