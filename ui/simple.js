import {createLocalModelClient, loadLocalModelSettings} from './local-model.js';

const TICK = 500;
const GRID = [120, 68];
const PHASE = {idle:'未启动', open:'睁眼 · 等待', closed:'闭眼 · 监控桌面', unknown:'眼睛状态未知 · 暂停'};
const splitLines = text => String(text ?? '').split(/[\n。！？!?]+/).map(line => line.trim()).filter(Boolean);
const keyOf = line => line.normalize('NFKC').replace(/[\p{P}\s]+/gu, '').toLowerCase();
const clip = (text, size) => Array.from(text).slice(0, size).join('');
const canvas = (w,h) => Object.assign(document.createElement('canvas'), {width:w,height:h});

export function choose(items) {
  return [...items].sort((a,b) => (b.priority - a.priority) * 700 + (a.eligibleAt ?? a.at) - (b.eligibleAt ?? b.at))[0];
}

export function changedRegions(before, after, focus, threshold) {
  const [w,h] = GRID;
  const tiles = new Map();
  const pixels = new Uint8Array(w*h);
  for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
    const offset = (y*w+x)*4;
    const delta = Math.max(Math.abs(before[offset]-after[offset]), Math.abs(before[offset+1]-after[offset+1]), Math.abs(before[offset+2]-after[offset+2]));
    if (delta < threshold) continue;
    pixels[y*w+x] = delta;
    const key = Math.floor(y/8) * 15 + Math.floor(x/8);
    tiles.set(key, (tiles.get(key) ?? 0)+1);
  }
  const active = new Set([...tiles].filter(([,n]) => n >= 3).map(([key]) => key));
  const regions = [];
  while (active.size) {
    const first = active.values().next().value;
    const walk = [first];
    active.delete(first);
    let left = w, top = h, right = 0, bottom = 0, count = 0;
    for (const item of walk) {
      const x = item%15, y = Math.floor(item/15);
      left = Math.min(left,x*8); top = Math.min(top,y*8);
      right = Math.max(right,x*8+8); bottom = Math.max(bottom,y*8+8);
      count += tiles.get(item);
      for (const next of [x>0?item-1:-1,x<14?item+1:-1,item-15,item+15]) {
        if (active.delete(next)) walk.push(next);
      }
    }
    if (count < 12) continue;
    const relevant = focus && focus.x >= left-16 && focus.x <= right+16 && focus.y >= top-12 && focus.y <= bottom+12;
    regions.push({rect:[Math.max(0,left-6),Math.max(0,top-4),Math.min(w,right+6),Math.min(h,bottom+4)], count, relevant});
  }
  regions.sort((a,b) => Number(b.relevant)-Number(a.relevant) || b.count-a.count);
  return regions.map(region => {
    if (region.relevant) {
      const [l,t,r,b] = region.rect;
      region.rect = [Math.max(l,focus.x-34),Math.max(t,focus.y-20),Math.min(r,focus.x+34),Math.min(b,focus.y+20)];
    }
    return {...region,pixels};
  });
}

export function changedRegion(...args) {
  return changedRegions(...args)[0] ?? null;
}

export function novelLines(current, previous) {
  const before = previous.map(keyOf).filter(Boolean);
  return current.flatMap(line => {
    const normalized = keyOf(line);
    if (!normalized || before.includes(normalized)) return [];
    const grown = before.filter(key => key.length >= 4 && normalized.startsWith(key))
      .sort((a,b) => b.length-a.length)[0];
    if (!grown) return [line];
    const chars = Array.from(line);
    const cut = chars.findIndex((_,i) => keyOf(chars.slice(0,i+1).join('')) === grown);
    const suffix = cut >= 0 ? chars.slice(cut+1).join('').replace(/^[\p{P}\s]+/u,'') : line;
    return suffix ? [suffix] : [];
  });
}

function bigramSimilarity(a, b) {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const counts = new Map();
  for (let i = 0; i < a.length - 1; i++) {
    const pair = a.slice(i, i + 2);
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const pair = b.slice(i, i + 2);
    const left = counts.get(pair) ?? 0;
    if (left > 0) {
      counts.set(pair, left - 1);
      overlap++;
    }
  }
  return (2 * overlap) / (a.length - 1 + b.length - 1);
}

export function skipSpokenLines(lines, history) {
  const unique = novelLines(lines, history);
  const keys = history.map(keyOf).filter(Boolean);
  return unique.filter(line => {
    const key = keyOf(line);
    if (!key) return false;
    return !keys.some(old =>
      (old.length >= 8 && old.includes(key))
      || (old.length >= 8 && key.length >= 8 && bigramSimilarity(old, key) >= 0.85));
  });
}

export function distanceToBox(box, point) {
  if (!Array.isArray(box) || !box.length) return Infinity;
  const xs = box.map(vertex => vertex[0]), ys = box.map(vertex => vertex[1]);
  const [x,y] = point;
  return Math.hypot(Math.max(0,Math.min(...xs)-x,x-Math.max(...xs)),
    Math.max(0,Math.min(...ys)-y,y-Math.max(...ys)));
}

function imageOf(image) {
  return new Promise((resolve,reject) => {
    const bitmap = new Image();
    bitmap.onload = () => resolve(bitmap);
    bitmap.onerror = () => reject(new Error('窗口帧解码失败'));
    bitmap.src = 'data:image/png;base64,' + image;
  });
}

function localSettings(key) {
  try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
}

export function stopOnEyeTransition(next, audible) {
  return !audible && next !== 'unknown';
}

export function eyeAnnouncement(previous, phase) {
  if (phase === 'closed' && previous !== 'closed') return '闭眼了';
  if (phase === 'open' && previous === 'closed') return '睁眼了';
  return null;
}

export function speechChunk(input, limit = 85) {
  const rest = [...input];
  const lines = [];
  let remaining = limit;
  while (rest.length && remaining > 0) {
    const chars = Array.from(rest[0]);
    if (lines.length && chars.length > remaining) break;
    rest.shift();
    if (chars.length > remaining) {
      const boundary = chars.slice(0, remaining).findLastIndex((char, i) =>
        i >= remaining * .6 && /[，、；：,. ]/.test(char));
      const cut = boundary < 0 ? remaining : boundary + 1;
      rest.unshift(chars.slice(cut).join(''));
      lines.push(chars.slice(0,cut).join(''));
      break;
    }
    lines.push(chars.join(''));
    remaining -= chars.length + 1;
  }
  return {text:lines.join('。'), rest};
}

export function canStartReading(now, entered, delay, openEvidence) {
  return entered !== undefined && !openEvidence && now - entered >= delay;
}

export async function preferSystemText(system, ocr, budget = 220) {
  let timer;
  // Attach a rejection handler even if UIA wins before OCR completes.
  const fallback = ocr.then(lines => ({lines, source:'OCR'}), error => ({error, source:'OCR'}));
  try {
    const lines = await Promise.race([
      system.catch(() => []),
      new Promise(resolve => { timer = setTimeout(resolve,budget,[]); }),
    ]);
    if (lines.length) return {lines, source:'UIA'};
    const result = await fallback;
    if ('error' in result) throw result.error;
    return result;
  } finally { clearTimeout(timer); }
}

export function mountSimple(panel, core, speech) {
  panel.innerHTML = '<div class="section-heading"><div><h2>简化模式</h2><p>自动发现桌面窗口，闭眼时监控热点并排队播报。</p></div><output class="pill" id="simple-state"></output></div>' +
    '<div class="voice-fields"><button id="simple-start">启动摄像头与监控</button><button id="simple-stop" disabled>停止</button><label>摄像头 <select id="simple-device"><option value="">正在检测设备…</option></select></label>' +
    '<label><input type="checkbox" id="simple-eye-announcements"> 播报睁闭眼状态</label><label><input type="checkbox" id="simple-summary"> 本地 LLM 摘要</label><label><input type="checkbox" id="simple-visual" checked> 本地视觉 LLM 兜底</label></div>' +
    '<details><summary>检测参数</summary><form id="simple-config" class="voice-fields">' +
    '<label>YOLO 置信度 <input name="confidence" type="number" min=".25" max=".95" step=".01" required></label>' +
    '<label>闭眼比例上限 <input name="closedMax" type="number" min=".04" max=".22" step=".01" required></label>' +
    '<label>睁眼比例下限 <input name="openMin" type="number" min=".15" max=".38" step=".01" required></label>' +
    '<label>状态提示 <select id="simple-cue"><option value="system">Windows 系统 TTS</option><option value="native">原生提示音</option></select></label><label>闭眼确认 (ms) <input name="confirmMs" type="number" min="0" max="2000" step="10" required></label>' +
    '<label>闭眼后开始朗读 (ms) <input name="readDelayMs" type="number" min="0" max="5000" step="10" required></label><button id="simple-apply" type="submit">保存并应用</button><button id="simple-test-cue" type="button">试听提示</button><button id="simple-defaults" type="button">恢复默认</button><output id="simple-config-note"></output></form></details>' +
    '<div class="overview"><div><h3>摄像头 · YOLO</h3><img id="simple-camera" alt="摄像头预览" hidden><p id="simple-eye"></p></div>' +
    '<div><h3>最新变化与 OCR 区域</h3><canvas id="simple-heat" width="120" height="68"></canvas><p id="simple-region"></p></div></div>' +
    '<details open><summary>监控窗口 <span id="simple-window-count"></span></summary><p>自动纳入可捕获的普通窗口，包括后台窗口。</p><div id="simple-windows"></div></details>' +
    '<p id="simple-health" role="status"></p><h3>信息流</h3><ol class="timeline" id="simple-log"></ol>';
  const $ = id => panel.querySelector('#simple-' + id);
  const configKey = 'eyescheduler-simple-detection';
  const defaults = {confidence:localSettings('eyescheduler-gaze-settings').confidence ?? .5, closedMax:.14, openMin:.23, confirmMs:250, readDelayMs:500};
  let detection = {...defaults, ...localSettings(configKey)};
  const config = $('config');
  function fillConfig(settings) {
    for (const [name, value] of Object.entries(settings)) config.elements.namedItem(name).value = value;
  }
  fillConfig(detection);
  const model = createLocalModelClient(core);
  const monitored = new Map();
  const frames = new Map();
  const focus = new Map();
  const errors = new Map();
  const jobs = new Map();
  const visionQueue = [];
  const items = new Map();
  const baseline = new Map();
  const seen = new Map();
  let desktop = {windows:[]}, phase = 'idle', generation = 0, active = false, latestInput, closedAt, lastClosedEvidence, firstContext, closedEntered, openAt, latestClick, pendingClick, pointerFocus, lastClock;
  let speaking = false, starting = false, sampleMs = 0, lastScan, batch = false;
  let session = 0;
  let modelInFlight = false, previewPolling = false, lastPreviewCheck = -Infinity, lastObservation = -Infinity, scanning = false, nextScan = 0;
  let activeAnalyses = 0, currentSpeech, clickGate = false, pendingHover, lastHoverKey = '', lastHoverAt = -Infinity, sweepCursor = 0;
  const lastVisual = new Map();
  let readiness = '';
  let cueUntil = 0;
  let lastEye, announcement, mutedRound = false, audible = false, firstReadSent = false;
  const spoken = new Map();
  $('eye-announcements').checked = localStorage.getItem('eyescheduler-eye-announcements') !== 'false';
  $('eye-announcements').onchange = () => localStorage.setItem('eyescheduler-eye-announcements', String($('eye-announcements').checked));
  $('cue').value = localStorage.getItem('eyescheduler-eye-cue') === 'native' ? 'native' : 'system';
  $('cue').onchange = () => localStorage.setItem('eyescheduler-eye-cue', $('cue').value);
  const phaseIs = token => active && phase === 'closed' && !mutedRound && generation === token;
  const readingAllowed = () => canStartReading(performance.now(),closedEntered,detection.readDelayMs,openAt !== undefined);
  const note = message => {
    const item = document.createElement('li');
    item.textContent = new Date().toLocaleTimeString() + ' · ' + message;
    $('log').prepend(item);
    if ($('log').children.length > 40) $('log').lastChild.remove();
  };
  function health() {
    const last = sampleMs ? '最近逐窗采样 ' + Math.round(sampleMs) + ' ms' + (sampleMs > 1000 ? '（超过 1 秒）' : '') : '目标采样间隔 500 ms';
    $('health').textContent = [last, readiness, jobs.size+' 窗待识别', items.size+' 窗待播', activeAnalyses?'识别中 ×'+activeAnalyses:'', speaking?'播报中':''].filter(Boolean).join(' · ');
  }
  function reset(stopAudio = true) {
    generation++;
    frames.clear(); errors.clear(); jobs.clear(); items.clear(); baseline.clear(); seen.clear(); lastVisual.clear();
    pendingClick = undefined;
    pendingHover = undefined;
    lastHoverKey = '';
    sweepCursor = 0;
    clickGate = false;
    if (stopAudio) void speech.cancel();
  }
  function interruptSpeech(reason) {
    if (currentSpeech) {
      currentSpeech.interruptedBy = reason;
      void speech.cancel();
      return currentSpeech.done;
    }
    if (announcement) {
      announcement = undefined;
      void speech.cancel();
    }
    return Promise.resolve();
  }
  function setPhase(value) {
    if (phase === value) return;
    const cancelCurrent = phase === 'closed' || !!announcement;
    if (phase === 'closed') { reset(false); lastScan = undefined; sampleMs = 0; }
    if (cancelCurrent) void interruptSpeech(value === 'unknown' ? 'no-face' : 'eye-open');
    announcement = undefined;
    phase = value;
    if (value === 'unknown') lastEye = undefined;
    $('state').textContent = PHASE[phase];
    note(PHASE[phase]);
    if (value === 'closed') { mutedRound = false; firstContext = null; firstReadSent = false; closedEntered = closedAt ?? performance.now(); nextScan = 0; }
    if (value !== 'closed' && value !== 'open') return;
    const line = eyeAnnouncement(lastEye, value);
    lastEye = value;
    if (!active || !line || !$('eye-announcements').checked) return;
    const token = generation;
    const announce = () => {
      if (active && phase === value && generation === token) void announceEye(line);
    };
    announce();
  }
  async function announceEye(line) {
    const marker = {};
    speech.stop();
    announcement = marker;
    cueUntil = performance.now() + 850;
    const valid = () => active && announcement === marker;
    try {
      const result = await speech.cue(line === '闭眼了', $('cue').value);
      if (valid()) note('状态提示 · '+line+' · '+result);
    } catch (error) {
      if (valid()) note('状态提示音播放失败 · '+error);
    } finally {
      if (announcement === marker) {
        announcement = undefined;
        void play(generation);
      }
    }
  }
  function reportError(key, message) {
    if (errors.get(key) === message) return;
    errors.set(key,message);
    note(message);
  }
  let windowSignature = '';
  async function windows() {
    desktop = await core.invoke('simple_windows');
    const eligible = desktop.windows.filter(win => !win.minimized);
    const next = new Map(eligible.map(win => [win.id, win.pid]));
    for (const [id, pid] of monitored) {
      if (next.get(id) === pid) continue;
      for (const store of [frames, focus, errors, items, seen, lastVisual]) store.delete(id);
      for (const [key, job] of jobs) if (job.id === id) jobs.delete(key);
      for (const key of baseline.keys()) if (key.startsWith(id+':')) baseline.delete(key);
    }
    monitored.clear();
    for (const [id, pid] of next) monitored.set(id, pid);
    const ordered = eligible.slice().sort((a,b) =>
      Number(b.id === desktop.input?.window) - Number(a.id === desktop.input?.window));
    const signature = JSON.stringify(ordered.map(win => [win.id, win.title, win.id === desktop.input?.window]));
    if (signature !== windowSignature) {
      windowSignature = signature;
      const entries = ordered.map(win => {
        const label = document.createElement('article');
        label.className = 'simple-window-tile';
        label.title = win.title;
        const title = document.createElement('span');
        title.className = 'simple-window-title';
        title.textContent = win.title;
        const state = document.createElement('small');
        const foreground = win.id === desktop.input?.window;
        state.textContent = foreground ? '前台' : '后台';
        label.dataset.foreground = String(foreground);
        label.append(title, state);
        return label;
      });
      if (!entries.length) entries.push(document.createTextNode('等待可捕获窗口…'));
      $('window-count').textContent = ordered.length ? '· '+ordered.length : '';
      $('windows').replaceChildren(...entries);
    }
    const input = desktop.input;
    const hovered = monitored.has(input?.pointerWindow) && pointInWindow(input.pointerWindow,input.cursor);
    if (hovered) {
      pointerFocus = {id:input.pointerWindow,point:hovered};
      const hoverKey = input.pointerWindow+':'+Math.floor(hovered.x/6)+':'+Math.floor(hovered.y/5);
      if (phase === 'closed' && !clickGate && hoverKey !== lastHoverKey && performance.now()-lastHoverAt >= 250) {
        lastHoverKey = hoverKey;
        lastHoverAt = performance.now();
        pendingHover = {id:input.pointerWindow,point:hovered,key:hoverKey,at:lastHoverAt};
      }
    }
    const click = desktop.click;
    if (click && click.sequence !== latestClick) {
      if (latestClick !== undefined && phase === 'closed' && monitored.has(click.window)) {
        const point = pointInWindow(click.window,click.point);
        if (point) {
          pendingClick = {id:click.window,point,sequence:click.sequence,at:performance.now()};
          pointerFocus = {id:click.window,point};
          pendingHover = undefined;
          clickGate = true;
          void interruptSpeech('click');
        }
      }
      latestClick = click.sequence;
    }
    if (!input || latestInput === input.stamp || !monitored.has(input.window)) return;
    latestInput = input.stamp;
    const win = desktop.windows.find(win => win.id === input.window);
    if (!win) return;
    const [l,t,r,b] = win.rect;
    const [x,y] = input.cursor;
    if (x < l || x >= r || y < t || y >= b) return;
    const recent = (focus.get(win.id) ?? []).filter(point => Date.now()-point.at < 90000);
    recent.push({x:(x-l)*GRID[0]/(r-l),y:(y-t)*GRID[1]/(b-t),at:Date.now()});
    focus.set(win.id,recent.slice(-24));
  }
  function pointInWindow(id, cursor) {
    const win = desktop.windows.find(window => window.id === id);
    if (!win || !cursor) return null;
    const [l,t,r,b] = win.rect;
    const [x,y] = cursor;
    if (x < l || y < t || x >= r || y >= b) return null;
    return {x:Math.floor((x-l)*GRID[0]/(r-l)),y:Math.floor((y-t)*GRID[1]/(b-t))};
  }
  function readClick() {
    if (!pendingClick) return;
    const click = pendingClick;
    const frame = frames.get(click.id);
    if (!frame) {
      if (performance.now()-click.at > 1200) {
        pendingClick = undefined;
        clickGate = false;
        note('点击窗口暂未返回可读画面');
        void play(generation);
      }
      return;
    }
    pendingClick = undefined;
    const {x,y} = click.point;
    const title = desktop.windows.find(win => win.id === click.id)?.title ?? '窗口';
    const region = {rect:[Math.max(0,x-26),Math.max(0,y-13),Math.min(GRID[0],x+26),Math.min(GRID[1],y+13)], relevant:true};
    for (const [key, job] of jobs) if (job.click) jobs.delete(key);
    queueRegion(click.id,title,frame.image,null,region,'click',click.point);
    note(title+' · 读取点击位置周边');
    void analyze(generation,localSettings('eye-scheduler.ocr-settings'));
  }
  function interaction(id) {
    if (phase === 'closed' && pointerFocus?.id === id) return pointerFocus.point;
    const recent = (focus.get(id) ?? []).filter(point => Date.now()-point.at < 90000);
    if (!recent.length) return null;
    const rank = point => recent.filter(other => Math.abs(point.x-other.x)<14 && Math.abs(point.y-other.y)<10).length;
    return [...recent].reverse().sort((a,b) => rank(b)-rank(a))[0];
  }
  function showHeat(context, region, title) {
    const out = $('heat').getContext('2d');
    out.drawImage(context.canvas,0,0);
    for (let i=0;i<region.pixels.length;i++) if (region.pixels[i]) {
      out.fillStyle = 'rgba(255,115,80,.42)';
      out.fillRect(i%GRID[0],Math.floor(i/GRID[0]),1,1);
    }
    out.strokeStyle = '#c5ffd4';
    const [l,t,r,b] = region.rect;
    out.strokeRect(l+.5,t+.5,r-l-1,b-t-1);
    $('region').textContent = title + (region.relevant?' · 鼠标活动附近':' · 帧差热点');
  }
  async function frameResult(frame, token, settings) {
    const win = desktop.windows.find(win => win.id === frame.id);
    const title = win?.title ?? '窗口 ' + frame.id;
    if (frame.error) { frames.delete(frame.id); reportError(frame.id,title+' · '+frame.error); return; }
    errors.delete(frame.id);
    const image = await imageOf(frame.image);
    if (!phaseIs(token) || !monitored.has(frame.id)) return;
    const small = canvas(...GRID).getContext('2d', {willReadFrequently:true});
    small.drawImage(image,0,0,...GRID);
    const current = small.getImageData(0,0,...GRID).data;
    const previous = frames.get(frame.id);
    frames.set(frame.id,{pixels:current,image});
    const point = interaction(frame.id);
    const regions = previous?.image.width === image.width && previous.image.height === image.height
      ? changedRegions(previous.pixels,current,point,settings.changeThreshold || 24) : [];
    if (regions.length) showHeat(small,regions[0],title);
    if (pendingHover?.id === frame.id && !clickGate) {
      const hover = pendingHover;
      pendingHover = undefined;
      const {x,y} = hover.point;
      const region = {rect:[Math.max(0,x-38),Math.max(0,y-20),Math.min(GRID[0],x+38),Math.min(GRID[1],y+20)],relevant:true};
      queueRegion(frame.id,title,image,null,region,'hover:'+hover.key,hover.point);
      void analyze(token,settings);
    }
    if (firstContext?.id === frame.id && !firstContext.queued) {
      firstContext.queued = true;
      const {x,y} = firstContext.point;
      const context = {rect:[Math.max(0,x-40),Math.max(0,y-22),Math.min(GRID[0],x+40),Math.min(GRID[1],y+22)], pixels:new Uint8Array(GRID[0]*GRID[1]), relevant:true};
      if (!regions.length) showHeat(small,context,title);
      queueRegion(frame.id,title,image,null,context,'context',firstContext.point);
      note(title+' · 正在读取闭眼时的鼠标周边');
      void analyze(token,localSettings('eye-scheduler.ocr-settings'));
    }
    for (const region of regions) {
      const [l,t,r,b] = region.rect;
      const cell = Math.floor((l+r)/32)+','+Math.floor((t+b)/24);
      queueRegion(frame.id,title,image,previous.image,region,cell);
    }
  }
  function queueRegion(id,title,image,previous,region,cell,pointer) {
    const [l,t,r,b] = region.rect;
    const x = l*image.width/GRID[0], y = t*image.height/GRID[1];
    const width = (r-l)*image.width/GRID[0], height = (b-t)*image.height/GRID[1];
    const crop = canvas(Math.ceil(width),Math.ceil(height));
    const ctx = crop.getContext('2d');
    const encode = source => {
      ctx.drawImage(source,x,y,width,height,0,0,crop.width,crop.height);
      return crop.toDataURL('image/png').split(',')[1];
    };
    const win = desktop.windows.find(item => item.id === id);
    const screen = (x,y) => [
      Math.round(win.rect[0]+x*(win.rect[2]-win.rect[0])/GRID[0]),
      Math.round(win.rect[1]+y*(win.rect[3]-win.rect[1])/GRID[1]),
    ];
    const bounds = win ? [...screen(l,t), ...screen(r,b)] : null;
    const anchor = win && pointer ? screen(pointer.x+.5,pointer.y+.5) : null;
    const imageData = encode(image);
    const scale = Math.min(1,512/crop.width,512/crop.height);
    const compact = canvas(Math.max(1,Math.round(crop.width*scale)),Math.max(1,Math.round(crop.height*scale)));
    compact.getContext('2d').drawImage(crop,0,0,compact.width,compact.height);
    const llmImage = compact.toDataURL('image/png').split(',')[1];
    const key = id+':'+cell;
    const latest = jobs.get(key);
    const sweep = cell.startsWith('sweep:');
    jobs.set(key,{key,id,title,context:!previous && !sweep,initial:cell === 'context',click:cell === 'click',priority:cell === 'click'?9:sweep?0:!previous?6:region.relevant?2:Number(id === desktop.input?.window),
      at:latest?.at ?? performance.now(), bounds, anchor, area:region.count ?? 0, image:imageData, llmImage,
      pointer:pointer ? [(pointer.x-l)/(r-l)*crop.width,(pointer.y-t)/(b-t)*crop.height] : null,
      previous:!previous?null:latest?.rect.join(',') === region.rect.join(',') ? latest.previous : encode(previous),
      rect:region.rect});
  }
  function pickContext(skip) {
    const input = desktop.input;
    const suitable = win => win.id !== skip && !errors.has(win.id) && monitored.has(win.id);
    const window = desktop.windows.find(win => win.id === input?.pointerWindow && suitable(win))
      ?? desktop.windows.find(win => win.id === input?.window && suitable(win))
      ?? desktop.windows.find(suitable);
    if (!window) return null;
    const [l,t,r,b] = window.rect;
    const [x,y] = input?.cursor ?? [0,0];
    const point = x >= l && x < r && y >= t && y < b
      ? {x:Math.floor((x-l)*GRID[0]/(r-l)), y:Math.floor((y-t)*GRID[1]/(b-t))}
      : interaction(window.id) ?? {x:GRID[0]/2,y:GRID[1]/2};
    return {id:window.id,point,queued:false,at:performance.now()};
  }
  function spokenLines(id) {
    const lines = spoken.get(id);
    if (!lines) return [];
    const now = performance.now();
    for (const [key,entry] of lines) {
      const at = typeof entry === 'number' ? entry : entry.at;
      if (now-at > 120000) lines.delete(key);
    }
    return [...lines.values()];
  }
  function rememberSpoken(id, text) {
    const lines = spoken.get(id) ?? new Map();
    const now = performance.now();
    for (const line of splitLines(text)) {
      const key = keyOf(line);
      if (key) lines.set(key,{text:line,at:now});
    }
    for (const [key,value] of lines) {
      if (typeof value === 'number') lines.set(key,{text:key,at:value});
      else if (now-value.at > 120000) lines.delete(key);
    }
    while (lines.size > 300) lines.delete(lines.keys().next().value);
    spoken.set(id,lines);
  }
  function spokenText(id) {
    return spokenLines(id).map(item => item.text);
  }
  function removeSpokenOverlap(id, lines) {
    return skipSpokenLines(lines, spokenText(id));
  }
  function removeQueuedOverlap(id, lines) {
    const queued = items.get(id);
    if (!queued) return lines;
    const existing = [...queued.urgentLines.values(),...queued.modelLines.values(),...queued.lines.values()];
    const keys = existing.map(keyOf).filter(Boolean);
    return novelLines(lines,existing).filter(line => {
      const key = keyOf(line);
      return key && !keys.some(old => old.length >= 6 && old.includes(key));
    });
  }
  function scheduleVision(job, token, deliver) {
    if (!$('visual').checked) return;
    const index = visionQueue.findIndex(item => item.job.key === job.key);
    const entry = {job,token,deliver,queuedAt:performance.now()};
    if (index >= 0) visionQueue[index] = entry;
    else visionQueue.push(entry);
    if (visionQueue.length > 16) {
      const droppable = visionQueue.map((item,index) => ({item,index}))
        .filter(({item}) => !item.job.click)
        .sort((a,b) => a.item.job.priority-b.item.job.priority || a.item.job.at-b.item.job.at);
      if (droppable.length) visionQueue.splice(droppable[0].index,1);
    }
    void drainVisionQueue();
  }
  async function drainVisionQueue() {
    if (modelInFlight) return;
    while (!modelInFlight && visionQueue.length) {
      const now = performance.now();
      const index = visionQueue.map((item,index) => ({item,index}))
        .filter(({item}) => phaseIs(item.token) && monitored.has(item.job.id) && $('visual').checked)
        .sort((a,b) => Number(b.item.job.click)-Number(a.item.job.click)
          || (b.item.job.priority-a.item.job.priority)*5000
          || a.item.queuedAt-b.item.queuedAt)[0]?.index;
      if (index === undefined) { visionQueue.length = 0; return; }
      const [entry] = visionQueue.splice(index,1);
      if (!entry.job.click && now-entry.queuedAt > 5000) continue;
      modelInFlight = true;
      let result = null;
      try { result = await model.describeRegion(entry.job.llmImage,modelSettings()).catch(() => null); }
      finally { modelInFlight = false; }
      if (phaseIs(entry.token) && monitored.has(entry.job.id) && $('visual').checked) {
        void Promise.resolve().then(() => entry.deliver(result)).catch(() => {});
      }
    }
  }
  function enqueue(job, lines) {
    if (job.click) clickGate = false;
    if (lines.length && (job.initial || job.context)) firstReadSent = true;
    const remembered = seen.get(job.id) ?? new Map();
    const now = performance.now();
    for (const [key, at] of remembered) if (now-at > 120000) remembered.delete(key);
    const basePriority = job.click || job.model ? job.basePriority ?? 1 : job.priority ?? 0;
    const item = items.get(job.id) ?? {...job, priority:basePriority, normalPriority:basePriority,
      urgentLines:new Map(), modelLines:new Map(), lines:new Map()};
    item.title = job.title;
    item.at = Math.min(item.at ?? now, job.at ?? now);
    item.normalPriority = Math.max(item.normalPriority ?? 0,basePriority);
    item.priority = Math.max(item.priority ?? 0,job.click?9:job.model?8:item.normalPriority);
    item.context ||= job.context;
    item.click ||= job.click;
    if (job.click) item.urgentSource = job.source ?? 'OCR';
    else if (job.model) item.modelSource = 'LLM';
    else item.source = job.source ?? item.source ?? 'OCR';
    const destination = job.click ? item.urgentLines : job.model ? item.modelLines : item.lines;
    const added = new Map();
    for (const line of lines) {
      const key = keyOf(line);
      if (!key) continue;
      const alreadyQueued = [...item.urgentLines, ...item.modelLines, ...item.lines].some(([queued]) => queued === key);
      if (job.click || job.model || (!remembered.has(key) && !alreadyQueued)) {
        added.set(key,line);
        remembered.set(key,now);
        if (!job.click) destination.set(key,line);
      }
    }
    if (job.click && added.size) {
      const remaining = [...item.urgentLines].filter(([key]) => !added.has(key));
      item.urgentLines = new Map([...added, ...remaining]);
    }
    if (job.model) {
      for (const placeholder of ['画面发生变化，未识别到新增文字','画面发生变化，正在分析局部内容',
        '鼠标周边暂时没有可读文字，我会继续关注热点']) item.lines.delete(keyOf(placeholder));
    }
    while (remembered.size > 200) remembered.delete(remembered.keys().next().value);
    seen.set(job.id,remembered);
    if (!item.urgentLines.size && !item.modelLines.size && !item.lines.size) {
      if (job.click) clickGate = false;
      return;
    }
    items.set(job.id,item);
    if (job.click || job.model) {
      for (const [key,line] of added) {
        const prior = destination === item.urgentLines ? item.modelLines : item.lines;
        prior.delete(key);
      }
    }
    if ($('summary').checked && !modelInFlight && !job.click && !job.model) {
      const raw = speechChunk(item.lines.values()).text;
      void modelDeadline(() => model.summarize('用不超过20个中文字概述：'+raw,modelSettings()),750).then(result => {
        if (result?.summary && items.get(item.id) === item) item.summary = {raw,text:clip(result.summary,30)};
      });
    }
    if (job.click || job.model) void play(generation);
    health();
  }
  async function analyze(token, settings) {
    if (!phaseIs(token) || !jobs.size) return;
    while (activeAnalyses < 3) {
      const candidates = batch ? [...jobs.values()].filter(item => item.context || item.click) : jobs.values();
      const job = choose(candidates);
      if (!job) return;
      jobs.delete(job.key);
      activeAnalyses++;
      health();
      void analyzeJob(job,token,settings).catch(error => {
        if (job.click) clickGate = false;
        if (phaseIs(token)) note(job.title+' · 识别失败 '+error);
      }).finally(() => {
        activeAnalyses--;
        health();
        void analyze(generation,settings);
        void play(generation);
      });
    }
  }
  async function analyzeJob(job,token,settings) {
    const started = performance.now();
    const read = image => core.invoke('ocr_run',{source:'image',image,settings});
    const toLines = response => {
      const candidates = response.ocr?.lines;
      return job.pointer && Array.isArray(candidates) && candidates.length
        ? [...candidates].sort((a,b) => distanceToBox(a.box,job.pointer)-distanceToBox(b.box,job.pointer))
          .flatMap(item => splitLines(item.text))
        : splitLines(response.text);
    };
    const ocr = read(job.image).then(toLines);
    const system = job.bounds ? core.invoke('simple_region_text',{
      window:job.id, bounds:job.bounds, anchor:job.anchor,
    }).then(lines => lines.flatMap(splitLines)) : Promise.resolve([]);
    let primaryReady = false;
    let visionResolved = false, pendingVision;
    const handleVision = async result => {
      if (!phaseIs(token) || !$('visual').checked || !result?.speech?.trim()) return;
      let modelLines = removeSpokenOverlap(job.id,splitLines(result.speech));
      if (!modelLines.length) return;
      let interrupted = false;
      if (currentSpeech?.item.id === job.id && ['OCR','UIA'].includes(currentSpeech.source)) {
        interrupted = true;
        await interruptSpeech('model');
        if (!phaseIs(token)) return;
        modelLines = removeSpokenOverlap(job.id,modelLines);
      }
      modelLines = removeQueuedOverlap(job.id,modelLines);
      if (!phaseIs(token)) return;
      if (!modelLines.length) {
        if (interrupted) void play(generation);
        return;
      }
      enqueue({...job,model:true,priority:8,source:'LLM'},modelLines);
      note(job.title+' · 视觉模型补充 '+modelLines.length+' 行');
    };
    scheduleVision(job,token,result => {
      visionResolved = true;
      if (!primaryReady) pendingVision = result;
      else void handleVision(result);
    });
    const preferred = await preferSystemText(system,ocr);
    if (!phaseIs(token) || !monitored.has(job.id)) {
      if (job.click) clickGate = false;
      return;
    }
    const {lines,source} = preferred;
    const rect = job.rect.join(',');
    const earlier = baseline.get(job.key);
    const previous = earlier?.rect === rect && earlier.source === source ? earlier.lines : null;
    baseline.set(job.key,{rect,lines,source});
    const fresh = job.click ? lines : removeSpokenOverlap(job.id,novelLines(lines,previous ?? []));
    if (fresh.length) enqueue({...job,source},fresh);
    else if (job.initial && !job.click) enqueue({...job,source},['鼠标周边暂时没有可读文字，我会继续关注热点']);
    else if (!lines.length && job.area >= 85 && performance.now() - (lastVisual.get(job.id) ?? -Infinity) > 10000) {
      lastVisual.set(job.id,performance.now());
      enqueue({...job,source},['画面发生变化，正在分析局部内容']);
    }
    if (job.click && !fresh.length) enqueue({...job,click:true,source},['点击位置附近没有识别到文字']);
    if (phaseIs(token)) note(job.title+' · '+(fresh.length?fresh.length+' 行新增':'无新增文字')+' · '+(source === 'UIA'?'Windows UIA':'OCR 兜底')+' · '+Math.round(performance.now()-started)+' ms');
    primaryReady = true;
    if (visionResolved && pendingVision) void handleVision(pendingVision);
  }
  function modelSettings() {
    return {...loadLocalModelSettings(),think:false,outputTokens:64};
  }
  async function modelDeadline(request, ms) {
    if (modelInFlight) return null;
    modelInFlight = true;
    const result = Promise.resolve().then(request).finally(() => {
      modelInFlight = false;
      void drainVisionQueue();
    });

    let timer;
    try { return await Promise.race([result.catch(() => null),new Promise(resolve => { timer = setTimeout(resolve,ms,null); })]); }
    finally { clearTimeout(timer); }
  }
  function mergeResume(item, lane, lines, position) {
    const utterance = item.currentText;
    const remainder = [...utterance].slice(position).join('').replace(/^[\p{P}\s]+/u,'').trim();
    const queued = items.get(item.id) ?? {...item,urgentLines:new Map(),modelLines:new Map(),lines:new Map()};
    const values = [...(keyOf(remainder) ? [remainder] : []),...lines].filter(line => keyOf(line));
    const target = lane === 'urgentLines' ? queued.urgentLines : lane === 'modelLines' ? queued.modelLines : queued.lines;
    const existing = new Map([...values.map(line => [keyOf(line),line]),...target]);
    if (target === queued.urgentLines) queued.urgentLines = existing;
    else if (target === queued.modelLines) queued.modelLines = existing;
    else queued.lines = existing;
    queued.continuing = true;
    queued.currentText = undefined;
    queued.priority = Math.max(queued.priority ?? 0,item.priority ?? 0);
    items.set(item.id,queued);
  }
  async function play(token) {
    if (speaking || announcement || clickGate || !phaseIs(token) || !readingAllowed() || !items.size) return;
    const item = choose(items.values());
    const lane = item.urgentLines.size ? 'urgentLines' : item.modelLines.size ? 'modelLines' : 'lines';
    const currentLane = item[lane];
    if (!currentLane?.size) { items.delete(item.id); return; }
    items.delete(item.id);
    const {text:rawText,rest} = speechChunk(currentLane.values());
    const heading = item.continuing ? '' : clip(item.title,12)+'。';
    const spokenText = heading+rawText;
    const laneRest = new Map(rest.map(line => [keyOf(line),line]));
    const next = {
      ...item,
      urgentLines:lane === 'urgentLines' ? laneRest : new Map(item.urgentLines),
      modelLines:lane === 'modelLines' ? laneRest : new Map(item.modelLines),
      lines:lane === 'lines' ? laneRest : new Map(item.lines),
    };
    if (next.urgentLines.size || next.modelLines.size || next.lines.size) {
      next.priority = next.urgentLines.size ? 9 : next.modelLines.size ? 8 : next.normalPriority ?? 1;
      next.continuing = true;
      items.set(item.id,next);
    }
    if (!phaseIs(token) || (item.id !== 0 && !monitored.has(item.id))) return;
    speaking = true;
    const source = item.summary?.raw === rawText ? 'SUMMARY' : lane === 'urgentLines' ? item.urgentSource : lane === 'modelLines' ? item.modelSource : item.source ?? 'OCR';
    const current = {item,lane,source,currentText:spokenText,interruptedBy:null,
      done:null,finish:null};
    current.done = new Promise(resolve => { current.finish = resolve; });
    currentSpeech = current;
    item.currentText = spokenText;
    health();
    try {
      const progress = await speech.play(spokenText,() => {
        audible = true;
        note(item.title+' · 开始播放 · 检测至播放 '+Math.round(performance.now()-item.at)+' ms');
      },() => phaseIs(token) && readingAllowed(),cueUntil);
      const position = Math.max(0,Math.min(Array.from(spokenText).length,Number(progress?.position) || 0));
      const spokenPart = [...rawText].slice(Math.max(0,position-Array.from(heading).length)).join('');
      if (progress?.finished) rememberSpoken(item.id,rawText);
      else if (spokenPart) rememberSpoken(item.id,spokenPart);
      if (!progress?.finished && current.interruptedBy && phaseIs(token)) {
        const laneToResume = lane;
        mergeResume({...item,currentText:spokenText},laneToResume,[...laneRest.values()],position);
      }
      if (audible && phaseIs(token)) note(item.title+(progress?.finished?' · 朗读已结束':' · 朗读已急停'));
    } catch (error) { if (phaseIs(token)) note('播报失败 · '+error); }
    finally {
      speaking = audible = false;
      if (currentSpeech === current) currentSpeech = undefined;
      current.finish();
      health();
      if (current.interruptedBy !== 'model') void play(generation);
    }
  }
  function observeEyes(report) {
    if (!active) return;
    lastObservation = performance.now();
    const eyeLabel = {open:'睁眼', closed:'闭眼'}[report.eyeState] ?? '状态未知';
    const sourceLabel = {yolo:'YOLO', landmarks:'眼睑关键点', noFace:'未检测到人脸', uncertain:'双眼证据不足'}[report.eyeSource];
    $('eye').textContent = [eyeLabel, sourceLabel, report.confidence == null ? null : Math.round(report.confidence*100)+'%',
      report.eyeRatios && '双眼 '+report.eyeRatios.map(n=>n.toFixed(2)).join(' / '),
      report.closedLimits && '闭眼阈值 '+report.closedLimits.map(n=>n.toFixed(2)).join(' / ')].filter(Boolean).join(' · ');
    if (report.error) reportError('camera',report.error);
    const now = performance.now();
    if (phase === 'closed' && (!report.running || report.eyeSource === 'noFace')) {
      closedAt = openAt = undefined;
      note('未检测到人脸，已急停读屏');
      setPhase('unknown');
      void core.invoke('simple_frames',{windows:[]}).catch(error=>reportError('release',String(error)));
      return;
    }
    const closedEvidence = report.running && report.eyeState === 'closed';
    if (closedEvidence) { closedAt ??= now; lastClosedEvidence = now; }
    const briefGap = report.running && report.eyeSource === 'uncertain' && closedAt !== undefined && now-lastClosedEvidence <= 450;
    if (!closedEvidence && !briefGap) closedAt = undefined;
    const openEvidence = report.running && report.eyeState === 'open';
    if (openEvidence) {
      if (openAt === undefined) {
        openAt = now;
        if (phase === 'closed') void interruptSpeech('eye-open');
      }
    }
    else openAt = undefined;
    const waitingForOpen = openEvidence && lastEye === 'closed' && now-openAt < 100;
    const next = (closedEvidence && now-closedAt >= detection.confirmMs) || ((briefGap || waitingForOpen) && phase === 'closed')
      ? 'closed' : openEvidence && !waitingForOpen ? 'open' : 'unknown';
    const release = phase === 'closed' && next !== 'closed';
    const enters = phase !== 'closed' && next === 'closed';
    setPhase(next);
    if (enters) void tick();
    if (release) void core.invoke('simple_frames',{windows:[]}).catch(error=>reportError('release',String(error)));
  }
  async function previewTick() {
    const now = performance.now();
    if (!active || previewPolling || now-lastPreviewCheck < 450) return;
    lastPreviewCheck = now;
    previewPolling = true;
    const currentSession = session;
    try {
      const report = await core.invoke('gaze_snapshot');
      if (!active || currentSession !== session) return;
      if (report.previewJpeg) {
        const source = 'data:image/jpeg;base64,' + report.previewJpeg;
        if ($('camera').getAttribute('src') !== source) $('camera').src = source;
        $('camera').hidden = false;
      }
      if (performance.now()-lastObservation > 2200) observeEyes(report);
    } catch (error) {
      if (active && currentSession === session && performance.now()-lastObservation > 2200) {
        observeEyes({running:false,error:String(error)});
      }
    } finally { previewPolling = false; }
  }
  function queueIdleSweep() {
    if (jobs.size || items.size || activeAnalyses || !frames.size) return;
    const entries = [...frames.entries()].filter(([id]) => monitored.has(id));
    if (!entries.length) return;
    const bands = [
      [0, 0, GRID[0], Math.ceil(GRID[1] * 0.42)],
      [0, Math.floor(GRID[1] * 0.28), GRID[0], Math.ceil(GRID[1] * 0.72)],
      [0, Math.floor(GRID[1] * 0.58), GRID[0], GRID[1]],
    ];
    const index = sweepCursor % (entries.length * bands.length);
    sweepCursor++;
    const [id, frame] = entries[Math.floor(index / bands.length)];
    const band = index % bands.length;
    const title = desktop.windows.find(win => win.id === id)?.title ?? '窗口 ' + id;
    queueRegion(id, title, frame.image, null, {rect: bands[band], relevant: false}, 'sweep:' + band, null);
  }
  async function tick() {
    if (!active || scanning || performance.now() < nextScan) return;
    scanning = true;
    nextScan = performance.now() + TICK;
    try {
      await windows();
      if (!active || phase !== 'closed' || mutedRound) return;
      const token = generation;
      firstContext ??= pickContext();
      if (!firstContext && !firstReadSent && performance.now()-closedEntered > 700) {
        enqueue({id:0,title:'桌面',at:closedEntered,priority:7,initial:true},['目前没有可读窗口，我会继续关注桌面变化']);
      }
      if (firstContext && !firstContext.queued && performance.now()-firstContext.at > 1200) {
        const fallback = firstContext.retried ? null : pickContext(firstContext.id);
        if (fallback) firstContext = {...fallback,retried:true};
        else {
          firstContext.queued = true;
          const window = desktop.windows.find(win => win.id === firstContext.id);
          enqueue({id:firstContext.id,title:window?.title ?? '桌面',at:performance.now(),priority:5,initial:true},['鼠标附近的窗口暂时无法读取，我会继续关注其他窗口']);
        }
      }
      const settings = localSettings('eye-scheduler.ocr-settings');
      readClick();
      void analyze(token,settings);
      const sampleStart = performance.now();
      const results = await core.invoke('simple_frames',{windows:[...monitored.keys()]});
      sampleMs = lastScan === undefined?performance.now()-sampleStart:performance.now()-lastScan;
      lastScan = performance.now();
      if (!phaseIs(token)) return;
      batch = true;
      try {
        for (const frame of results) {
          if (!phaseIs(token)) break;
          await frameResult(frame,token,settings);
          await new Promise(resolve => setTimeout(resolve,0));
        }
        if (phaseIs(token)) readClick();
      }
      finally { batch = false; }
      queueIdleSweep();
      void analyze(token,settings);
      void play(token);
      health();
    } catch (error) {
      reportError('scan','监控错误 · '+error);
      closedAt = undefined;
      if (active && phase === 'closed') { setPhase('unknown'); await core.invoke('simple_frames',{windows:[]}).catch(()=>{}); }
    } finally {
      scanning = false;
    }
  }
  async function stop() {
    active = false;
    session++;
    lastEye = openAt = lastClock = undefined;
    mutedRound = false;
    readiness = '';
    nextScan = 0;
    closedAt = undefined;
    lastScan = undefined;
    if (phase === 'closed') setPhase('idle');
    else { reset(); setPhase('idle'); }
    $('camera').hidden = true;
    $('camera').removeAttribute('src');
    await Promise.allSettled([core.invoke('simple_frames',{windows:[]}),core.invoke('gaze_stop')]);
    $('start').disabled = false;
    $('stop').disabled = true;
    health();
  }
  let opened = false;
  let stopping = false;
  async function detectDevices() {
    const devices = await core.invoke('gaze_devices');
    const preferred = localSettings('eyescheduler-gaze-settings').cameraId;
    $('device').replaceChildren(...devices.map(device => new Option(device.name, device.id)));
    if (!devices.length) $('device').append(new Option('未发现摄像头', ''));
    $('device').value = devices.some(device => device.id === preferred) ? preferred : devices[0]?.id ?? '';
    return $('device').value;
  }
  async function start() {
    if (active || starting || stopping) return;
    starting = true;
    $('start').disabled = $('device').disabled = true;
    try {
      void core.invoke('eye_cue_prepare').catch(()=>{});
      await windows();
      latestClick = desktop.click?.sequence ?? 0;
      const settings = localSettings('eyescheduler-gaze-settings');
      const cameraId = await detectDevices();
      if (!cameraId) throw new Error('未发现摄像头');
      const existing = await core.invoke('gaze_snapshot');
      if (existing.running) await core.invoke('gaze_stop');
      await core.invoke('gaze_start',{cameraId, confidence:detection.confidence, lidThresholds:[detection.closedMax,detection.openMin],sampleHz:Math.max(5,settings.sampleHz ?? 8),preview:true});
      active = true;
      lastObservation = -Infinity;
      lastPreviewCheck = -Infinity;
      session++;
      $('stop').disabled = false;
      setPhase('unknown');
      readiness = '模型预热中';
      health();
      const token = session;
      void Promise.allSettled([
        core.invoke('ocr_run',{source:'fixture',settings:localSettings('eye-scheduler.ocr-settings')}),
        speech.prepare('桌面监控已就绪。', true),
      ]).then(([ocr, voice]) => {
        if (!active || token !== session) return;
        const ocrReady = ocr.status === 'fulfilled' && !ocr.value.note;
        readiness = (ocrReady?'OCR 已预热':'OCR 预热失败') + ' · ' + (voice.status === 'fulfilled'?'桌面朗读已预热':'桌面朗读预热失败');
        note(readiness);
        health();
      });
      void previewTick();
      void tick();
    } catch (error) { note('启动失败 · '+error); }
    finally { starting = false; $('start').disabled = active; $('device').disabled = false; }
  }
  $('start').onclick = () => void start();
  $('stop').onclick = async () => {
    $('stop').disabled = $('device').disabled = true;
    stopping = true;
    try { await stop(); }
    finally { stopping = false; $('device').disabled = false; }
  };
  $('device').onchange = async () => {
    const settings = localSettings('eyescheduler-gaze-settings');
    localStorage.setItem('eyescheduler-gaze-settings', JSON.stringify({...settings, cameraId:$('device').value}));
    if (!active) { void start(); return; }
    $('device').disabled = true;
    stopping = true;
    try { await stop(); }
    finally { stopping = false; }
    await start();
  };
  config.onsubmit = async event => {
    event.preventDefault();
    if (starting || stopping) return;
    const next = Object.fromEntries(Object.keys(defaults).map(name => [name, config.elements.namedItem(name).valueAsNumber]));
    if (next.openMin - next.closedMax < .0299) {
      $('config-note').textContent = '睁眼下限须比闭眼上限至少高 0.03。';
      return;
    }
    const restartCamera = ['confidence','closedMax','openMin'].some(name => next[name] !== detection[name]);
    detection = next;
    localStorage.setItem(configKey, JSON.stringify(next));
    $('config-note').textContent = '已保存';
    if (!active || !restartCamera) return;
    $('apply').disabled = $('device').disabled = true;
    stopping = true;
    try { await stop(); }
    finally { stopping = false; }
    try { await start(); }
    finally { $('apply').disabled = false; }
  };
  $('test-cue').onclick = async () => {
    const button = $('test-cue');
    button.disabled = true;
    try { $('config-note').textContent = await speech.cue(true, $('cue').value); }
    catch (error) { $('config-note').textContent = String(error); }
    finally { button.disabled = false; }
  };
  $('defaults').onclick = () => { fillConfig(defaults); config.requestSubmit(); };
  $('state').textContent = PHASE.idle;
  if (!core) $('start').disabled = $('device').disabled = true;
  return {observeEyes, stopReading:() => {
    mutedRound = phase === 'closed';
    announcement = undefined;
    cueUntil = 0;
    reset(false);
    if (mutedRound) void core.invoke('simple_frames',{windows:[]}).catch(() => {});
    note('已急停朗读');
    return speech.cancel(true);
  }, open:()=>{ if (core && !opened) { opened = true; void start(); } }, busy:()=>active && (phase === 'closed' || audible || !!announcement || performance.now() < cueUntil), running:()=>active || starting, clock:()=>{
    if (!active) return;
    const now = performance.now();
    if (lastClock !== undefined && now-lastClock > 1600) note('后台调度间隔 '+Math.round(now-lastClock)+' ms');
    lastClock = now;
    void previewTick(); void tick(); void play(generation);
  }};
}
