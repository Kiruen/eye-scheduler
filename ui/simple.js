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

export function mountSimple(panel, core, speech) {
  panel.innerHTML = '<div class="section-heading"><div><h2>简化模式</h2><p>自动发现桌面窗口，闭眼时监控热点并排队播报。</p></div><output class="pill" id="simple-state"></output></div>' +
    '<div class="voice-fields"><button id="simple-start">启动摄像头与监控</button><button id="simple-stop" disabled>停止</button><label>摄像头 <select id="simple-device"><option value="">正在检测设备…</option></select></label>' +
    '<label><input type="checkbox" id="simple-summary"> 本地 LLM 摘要</label><label><input type="checkbox" id="simple-visual"> 本地视觉 LLM 分析无文字热点</label></div>' +
    '<details><summary>检测参数</summary><form id="simple-config" class="voice-fields">' +
    '<label>YOLO 置信度 <input name="confidence" type="number" min=".25" max=".95" step=".01" required></label>' +
    '<label>闭眼比例上限 <input name="closedMax" type="number" min=".04" max=".22" step=".01" required></label>' +
    '<label>睁眼比例下限 <input name="openMin" type="number" min=".15" max=".38" step=".01" required></label>' +
    '<label>状态提示 <select id="simple-cue"><option value="system">Windows 系统 TTS</option><option value="native">原生提示音</option></select></label><label>闭眼确认 (ms) <input name="confirmMs" type="number" min="0" max="2000" step="10" required></label>' +
    '<button id="simple-apply" type="submit">保存并应用</button><button id="simple-test-cue" type="button">试听提示</button><button id="simple-defaults" type="button">恢复默认</button><output id="simple-config-note"></output></form></details>' +
    '<div class="overview"><div><h3>摄像头 · YOLO</h3><img id="simple-camera" alt="摄像头预览" hidden><p id="simple-eye"></p></div>' +
    '<div><h3>最新变化与 OCR 区域</h3><canvas id="simple-heat" width="120" height="68"></canvas><p id="simple-region"></p></div></div>' +
    '<details open><summary>监控窗口 <span id="simple-window-count"></span></summary><p>自动纳入可捕获的普通窗口，包括后台窗口。</p><div id="simple-windows"></div></details>' +
    '<p id="simple-health" role="status"></p><h3>信息流</h3><ol class="timeline" id="simple-log"></ol>';
  const $ = id => panel.querySelector('#simple-' + id);
  const configKey = 'eyescheduler-simple-detection';
  const defaults = {confidence:localSettings('eyescheduler-gaze-settings').confidence ?? .5, closedMax:.14, openMin:.23, confirmMs:250};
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
  const items = new Map();
  const baseline = new Map();
  const seen = new Map();
  let desktop = {windows:[]}, phase = 'idle', generation = 0, active = false, latestInput, closedAt, lastClosedEvidence, firstContext, closedEntered, openAt, latestClick, pendingClick, pointerFocus, lastClock;
  let analyzing = false, speaking = false, starting = false, sampleMs = 0, lastScan, batch = false;
  let session = 0;
  let modelInFlight = false, eyePolling = false, scanning = false, nextScan = 0;
  const lastVisual = new Map();
  let readiness = '';
  let cueUntil = 0;
  let lastEye, announcement, deferredEyeCue, audible = false, firstReadSent = false, nativeReading = false, nativePoll = false;
  $('cue').value = localStorage.getItem('eyescheduler-eye-cue') === 'native' ? 'native' : 'system';
  $('cue').onchange = () => localStorage.setItem('eyescheduler-eye-cue', $('cue').value);
  const phaseIs = token => active && phase === 'closed' && generation === token;
  const note = message => {
    const item = document.createElement('li');
    item.textContent = new Date().toLocaleTimeString() + ' · ' + message;
    $('log').prepend(item);
    if ($('log').children.length > 40) $('log').lastChild.remove();
  };
  function health() {
    const last = sampleMs ? '最近逐窗采样 ' + Math.round(sampleMs) + ' ms' + (sampleMs > 1000 ? '（超过 1 秒）' : '') : '目标采样间隔 500 ms';
    $('health').textContent = [last, readiness, jobs.size+' 窗待识别', items.size+' 窗待播', analyzing?'识别中':'', speaking?'播报中':''].filter(Boolean).join(' · ');
  }
  function reset(stopAudio = true) {
    generation++;
    frames.clear(); errors.clear(); jobs.clear(); items.clear(); baseline.clear(); seen.clear(); lastVisual.clear();
    pendingClick = undefined;
    if (stopAudio) speech.stop();
  }
  function setPhase(value) {
    if (phase === value) return;
    if (phase === 'closed') { reset(stopOnEyeTransition(value,audible)); lastScan = undefined; sampleMs = 0; }
    else if (announcement) speech.stop();
    announcement = undefined;
    phase = value;
    $('state').textContent = PHASE[phase];
    note(PHASE[phase]);
    if (value === 'closed') { firstContext = null; firstReadSent = false; closedEntered = performance.now(); nextScan = 0; }
    if (value !== 'closed' && value !== 'open') return;
    const line = eyeAnnouncement(lastEye, value);
    lastEye = value;
    if (!active || !line) return;
    if (audible) deferredEyeCue = line;
    else void announceEye(line);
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
    if (hovered) pointerFocus = {id:input.pointerWindow,point:hovered};
    const click = desktop.click;
    if (click && click.sequence !== latestClick) {
      if (latestClick !== undefined && phase === 'closed' && monitored.has(click.window)) {
        const point = pointInWindow(click.window,click.point);
        if (point) {
          pendingClick = {id:click.window,point,sequence:click.sequence,at:performance.now()};
          pointerFocus = {id:click.window,point};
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
        note('点击窗口暂未返回可读画面');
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
    if (firstContext?.id === frame.id && !firstContext.queued && !firstContext.resolved) {
      firstContext.queued = true;
      const {x,y} = firstContext.point;
      const context = {rect:[Math.max(0,x-40),Math.max(0,y-22),Math.min(GRID[0],x+40),Math.min(GRID[1],y+22)], pixels:new Uint8Array(GRID[0]*GRID[1]), relevant:true};
      if (!regions.length) showHeat(small,context,title);
      queueRegion(frame.id,title,image,null,context,'context');
      note(title+' · 正在读取闭眼时的鼠标周边');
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
    const key = id+':'+cell;
    const latest = jobs.get(key);
    jobs.set(key,{key,id,title,context:!previous,initial:cell === 'context',click:cell === 'click',priority:cell === 'click'?9:!previous?6:region.relevant?2:Number(id === desktop.input?.window),
      at:latest?.at ?? performance.now(), area:region.count ?? 0, image:encode(image),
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
    return {id:window.id,point,screenPoint:pointInWindow(window.id,[x,y]) && [x,y],queued:false,at:performance.now()};
  }
  async function quickContext(context, token) {
    if (!context.screenPoint || context.uiaStarted) return;
    context.uiaStarted = true;
    const [x,y] = context.screenPoint;
    try {
      const text = await core.invoke('simple_pointer_text',{x,y,window:context.id});
      if (!text || firstContext !== context || !phaseIs(token)) return;
      const frameJob = jobs.get(context.id+':context');
      if (context.queued && !frameJob) return;
      if (frameJob) jobs.delete(frameJob.key);
      context.queued = context.resolved = true;
      const title = desktop.windows.find(item => item.id === context.id)?.title ?? '窗口';
      enqueue({id:context.id,title,at:context.at,priority:7,initial:true},splitLines(text));
      note(title+' · 已读取鼠标附近的无障碍文字');
      void play(token);
    } catch {}
  }
  function enqueue(job, lines) {
    if (job.initial && lines.length && !firstReadSent && !audible && !nativeReading) {
      firstReadSent = true;
      nativeReading = true;
      const token = generation;
      const first = clip(lines[0],25);
      void speech.first(first).then(accepted => {
        if (accepted) {
          note(job.title+' · 已提交首次读屏 · '+Math.round(performance.now()-job.at)+' ms');
          const rest = [Array.from(lines[0]).slice(25).join(''), ...lines.slice(1)].filter(Boolean);
          if (phaseIs(token) && rest.length) enqueue({...job,initial:false},rest);
        } else {
          nativeReading = false;
          if (phaseIs(token)) enqueue({...job,initial:false},lines);
        }
      }).catch(() => {
        nativeReading = false;
        if (phaseIs(token)) enqueue({...job,initial:false},lines);
      });
      return;
    }
    const remembered = seen.get(job.id) ?? new Map();
    const now = performance.now();
    for (const [key, at] of remembered) if (now-at > 120000) remembered.delete(key);
    const item = items.get(job.id) ?? {...job, lines:new Map()};
    const immediate = new Map();
    for (const line of lines) {
      const key = keyOf(line);
      if (key && (job.click || !remembered.has(key))) {
        (job.click ? immediate : item.lines).set(key,line);
        remembered.set(key,now);
      }
    }
    if (immediate.size) {
      item.lines = new Map([...immediate, ...[...item.lines].filter(([key]) => !immediate.has(key))]);
      item.priority = job.priority;
      item.summary = undefined;
    }
    while (remembered.size > 200) remembered.delete(remembered.keys().next().value);
    seen.set(job.id,remembered);
    if (!item.lines.size) return;
    items.set(job.id,item);
    if ($('summary').checked && !modelInFlight) {
      const raw = clip([...item.lines.values()].join('。'),28);
      void modelDeadline(() => model.summarize('用不超过20个中文字概述：'+raw,modelSettings()),750).then(result => {
        if (result?.summary && items.get(item.id) === item) item.summary = {raw,text:clip(result.summary,30)};
      });
    }
  }
  async function analyze(token, settings) {
    if (analyzing || batch || !phaseIs(token) || !jobs.size) return;
    const job = choose(jobs.values());
    jobs.delete(job.key);
    analyzing = true;
    health();
    const started = performance.now();
    const read = image => core.invoke('ocr_run',{source:'image',image,settings});
    try {
      const response = await read(job.image);
      if (!phaseIs(token) || !monitored.has(job.id)) return;
      const candidates = response.ocr?.lines;
      const lines = job.pointer && Array.isArray(candidates) && candidates.length
        ? [...candidates].sort((a,b) => distanceToBox(a.box,job.pointer)-distanceToBox(b.box,job.pointer))
          .flatMap(item => splitLines(item.text))
        : splitLines(response.text);
      const rect = job.rect.join(',');
      const earlier = baseline.get(job.key);
      let previous = earlier?.rect === rect ? earlier.lines : null;
      if (job.previous && !previous && lines.length) previous = splitLines((await read(job.previous)).text);
      if (!phaseIs(token) || !monitored.has(job.id)) return;
      baseline.set(job.key,{rect,lines});
      const fresh = novelLines(lines, previous ?? []);
      if (fresh.length) enqueue(job,fresh);
      else if (job.context) enqueue(job,[job.click?'点击位置附近没有识别到文字':'鼠标周边没有识别到文字，我会继续关注窗口变化']);
      else if (!lines.length && job.area >= 85 && performance.now() - (lastVisual.get(job.id) ?? -Infinity) > 10000) {
        lastVisual.set(job.id,performance.now());
        const message = '画面发生变化，未识别到新增文字';
        const key = keyOf(message);
        enqueue(job,[message]);
        const pending = items.get(job.id);
        if (pending?.lines.has(key) && $('visual').checked && !modelInFlight) {
          void modelDeadline(() => model.analyzeScreen(job.image, modelSettings()), 900).then(review => {
            if (phaseIs(token) && review?.summary && items.get(job.id) === pending && pending.lines.has(key)) {
              pending.lines.set(key,clip(review.summary,35));
            }
          });
        }
      }
      if (phaseIs(token)) note(job.title+' · '+(fresh.length?fresh.length+' 行新增':'无新增文字')+' · OCR 流程 '+Math.round(performance.now()-started)+' ms');
    } catch (error) { if (phaseIs(token)) note(job.title+' · 识别失败 '+error); }
    finally {
      analyzing = false;
      health();
      void analyze(generation, settings);
      void play(generation);
    }
  }
  function modelSettings() {
    return {...loadLocalModelSettings(),think:false,outputTokens:64};
  }
  async function modelDeadline(request, ms) {
    if (modelInFlight) return null;
    modelInFlight = true;
    const result = Promise.resolve().then(request).finally(() => { modelInFlight = false; });

    let timer;
    try { return await Promise.race([result.catch(() => null),new Promise(resolve => { timer = setTimeout(resolve,ms,null); })]); }
    finally { clearTimeout(timer); }
  }
  async function play(token) {
    if (speaking || nativeReading || announcement || !phaseIs(token) || !items.size) return;
    const item = choose(items.values());
    items.delete(item.id);
    speaking = true;
    health();
    try {
      const all = [...item.lines.values()];
      const lines = [];
      let remaining = 28;
      while (all.length && remaining > 5) {
        const chars = Array.from(all.shift());
        lines.push(chars.slice(0,remaining).join(''));
        if (chars.length > remaining) all.unshift(chars.slice(remaining).join(''));
        remaining -= chars.length + 1;
      }
      const rawText = lines.join('。');
      if (all.length) {
        item.lines = new Map(all.map(line => [keyOf(line),line]));
        item.eligibleAt = performance.now();
        items.set(item.id,item);
      }
      const text = item.summary?.raw === rawText ? item.summary.text : rawText;
      if (!phaseIs(token) || (item.id !== 0 && !monitored.has(item.id))) return;
      const completion = await speech.play(clip(item.title,12)+'。'+text, () => {
        audible = true;
        note(item.title+' · 开始播放 · 检测至播放 '+Math.round(performance.now()-item.at)+' ms');
      }, () => phaseIs(token), cueUntil);
      if (audible) note(item.title+(completion === 'ended'?' · 朗读已结束':' · 朗读中止或输出异常'));
    } catch (error) { if (phaseIs(token)) note('播报失败 · '+error); }
    finally {
      speaking = audible = false;
      if (active && deferredEyeCue) {
        const line = deferredEyeCue;
        deferredEyeCue = undefined;
        void announceEye(line);
      }
      health();
      void play(generation);
    }
  }
  async function eyeTick() {
    if (!active || eyePolling) return;
    eyePolling = true;
    try {
      const report = await core.invoke('gaze_snapshot');
      if (!active) return;
      if (report.previewJpeg) {
        const source = 'data:image/jpeg;base64,' + report.previewJpeg;
        if ($('camera').getAttribute('src') !== source) $('camera').src = source;
        $('camera').hidden = false;
      }
      const eyeLabel = {open:'睁眼', closed:'闭眼'}[report.eyeState] ?? '状态未知';
      const sourceLabel = {yolo:'YOLO', landmarks:'眼睑关键点', noFace:'未检测到人脸', uncertain:'双眼证据不足'}[report.eyeSource];
      $('eye').textContent = [eyeLabel, sourceLabel, report.confidence == null ? null : Math.round(report.confidence*100)+'%',
        report.eyeRatios && '双眼 '+report.eyeRatios.map(n=>n.toFixed(2)).join(' / '),
        report.closedLimits && '闭眼阈值 '+report.closedLimits.map(n=>n.toFixed(2)).join(' / ')].filter(Boolean).join(' · ');
      if (report.error) reportError('camera',report.error);
      const now = performance.now();
      const closedEvidence = report.running && report.eyeState === 'closed';
      if (closedEvidence) { closedAt ??= now; lastClosedEvidence = now; }
      const briefGap = report.running && report.eyeSource === 'uncertain' && closedAt !== undefined && now-lastClosedEvidence <= 450;
      if (!closedEvidence && !briefGap) closedAt = undefined;
      const openEvidence = report.running && report.eyeState === 'open';
      if (openEvidence) openAt ??= now;
      else openAt = undefined;
      const waitingForOpen = openEvidence && lastEye === 'closed' && now-openAt < 250;
      const next = (closedEvidence && now-closedAt >= detection.confirmMs) || ((briefGap || waitingForOpen) && phase === 'closed')
        ? 'closed' : openEvidence && !waitingForOpen ? 'open' : 'unknown';
      const release = phase === 'closed' && next !== 'closed';
      const enters = phase !== 'closed' && next === 'closed';
      setPhase(next);
      if (enters) void tick();
      if (release) void core.invoke('simple_frames',{windows:[]}).catch(error=>reportError('release',String(error)));
    } catch (error) {
      closedAt = undefined;
      reportError('camera',String(error));
      if (phase === 'closed') void core.invoke('simple_frames',{windows:[]}).catch(()=>{});
      setPhase('unknown');
    } finally {
      eyePolling = false;
    }
  }
  async function tick() {
    if (!active || scanning || performance.now() < nextScan) return;
    scanning = true;
    nextScan = performance.now() + TICK;
    try {
      await windows();
      if (!active || phase !== 'closed') return;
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
      const sampleStart = performance.now();
      if (firstContext && !firstContext.queued) void quickContext(firstContext, token);
      const results = await core.invoke('simple_frames',{windows:[...monitored.keys()]});
      sampleMs = lastScan === undefined?performance.now()-sampleStart:performance.now()-lastScan;
      lastScan = performance.now();
      if (!phaseIs(token)) return;
      const settings = localSettings('eye-scheduler.ocr-settings');
      batch = true;
      try { for (const frame of results) await frameResult(frame,token,settings);
        if (phaseIs(token)) readClick();
      }
      finally { batch = false; }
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
    lastEye = openAt = lastClock = deferredEyeCue = undefined;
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
      void eyeTick();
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
    detection = next;
    localStorage.setItem(configKey, JSON.stringify(next));
    $('config-note').textContent = '已保存';
    if (!active) return;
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
  return {open:()=>{ if (core && !opened) { opened = true; void start(); } }, busy:()=>active && (phase === 'closed' || audible || nativeReading || !!announcement || performance.now() < cueUntil), running:()=>active || starting, clock:()=>{
    if (!active) return;
    const now = performance.now();
    if (lastClock !== undefined && now-lastClock > 1600) note('后台调度间隔 '+Math.round(now-lastClock)+' ms');
    lastClock = now;
    if (nativeReading && !nativePoll) {
      nativePoll = true;
      void core.invoke('screen_audio_busy').then(busy => { nativeReading = busy; }).catch(()=>{ nativeReading = false; }).finally(()=>{ nativePoll = false; });
    }
    void eyeTick(); void tick(); void play(generation);
  }};
}
