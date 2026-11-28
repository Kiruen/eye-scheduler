import {registerInterfaceDocs} from './interface-docs.js';

registerInterfaceDocs({
  'jev-advise': {
    title: 'Jev 调度建议',
    api: 'TypeSafe System One · Choice',
    summary: '根据当前调度阶段、输入空闲时长和最近两秒的事件计数，从三个选项中返回一项建议，并附置信度和网络耗时。',
    flow: ['调度快照', 'Jev 三选一', '建议与置信度'],
    usage: '适合在观察系统事件时判断是否继续观察、等待信号稳定或继续休息。低于 80% 的结果标为需要复核，所有结果只展示在此处。',
    example: "const advice = await core.invoke('jev_advise');\nconsole.log(advice.choice, advice.confidence, advice.elapsedMs);",
  },
});

const labels = {
  keep_watching: '保持睁眼',
  wait_for_stable_signal: '等待信号稳定',
  continue_rest: '继续休息',
};

export async function mountJev(core, parent) {
  const section = document.createElement('section');
  section.innerHTML = `
    <div class="divider"></div>
    <div class="section-heading">
      <div><h3>Jev 调度建议</h3><p>点击后将调度阶段、空闲时长和近期事件计数发送给 TypeSafe。</p></div>
      <button data-tech-doc="jev-advise" aria-disabled="true">获取建议</button>
    </div>
    <p role="status" aria-live="polite">正在检查 TypeSafe 配置…</p>
  `;
  parent.append(section);
  const button = section.querySelector('button');
  const status = section.querySelector('[role="status"]');
  let configured = false;
  try {
    configured = await core.invoke('jev_status');
    if (!configured) {
      status.textContent = '设置 TYPESAFE_API_KEY 后重新启动 EyeScheduler 即可启用。';
      return;
    }
    status.textContent = '等待请求';
    button.removeAttribute('aria-disabled');
  } catch (error) {
    status.textContent = String(error);
    return;
  }
  button.addEventListener('click', async () => {
    if (!configured) return;
    button.disabled = true;
    status.textContent = '正在获取调度建议…';
    try {
      const result = await core.invoke('jev_advise');
      const confidence = Math.round(result.confidence * 100);
      const review = result.requiresReview ? ' · 需要复核' : '';
      status.textContent = `${labels[result.choice]} · 置信度 ${confidence}%${review} · ${result.elapsedMs} ms · ${result.model}`;
    } catch (error) {
      status.textContent = String(error);
    } finally {
      button.disabled = false;
    }
  });
}
