import {test} from 'node:test';
import assert from 'node:assert/strict';
import {choose, changedRegion, changedRegions, distanceToBox, novelLines, skipSpokenLines, eyeAnnouncement, stopOnEyeTransition, canStartReading, preferSystemText, speechChunk} from '../ui/simple.js';

test('mouse relevance prioritizes the conversation region over larger sidebar changes', () => {
  const before = new Uint8ClampedArray(120 * 68 * 4);
  const after = before.slice();
  function mark(x0,y0,w,h) {
    for(let y=y0;y<y0+h;y++) for(let x=x0;x<x0+w;x++) after[(y*120+x)*4] = 100;
  }
  mark(1,8,15,48);
  mark(59,25,15,12);
  const region = changedRegion(before,after,{x:65,y:30},24);
  assert.equal(region.relevant,true);
  assert.ok(region.rect[0] > 20);
  assert.equal(changedRegion(before,before,null,24),null);
});

test('windows with fresh mouse activity get priority without starving older windows', () => {
  const low = {id:1,priority:0,at:100};
  const high = {id:2,priority:2,at:800};
  assert.equal(choose([low,high]).id,2);
  assert.equal(choose([low,{...high,at:2000}]).id,1);
});


test('OCR deduplication keeps new text and omits a growing line prefix', () => {
  assert.deepEqual(novelLines(['构建已经结束，测试全部通过', '等待确认。', '新错误'], ['构建已经结束','等待确认']), ['测试全部通过','新错误']);
});

test('announces confirmed eye transitions once and ignores an unknown state', () => {
  assert.equal(eyeAnnouncement(undefined,'open'),null);
  assert.equal(eyeAnnouncement('open','closed'),'闭眼了');
  assert.equal(eyeAnnouncement('closed','unknown'),null);
  assert.equal(eyeAnnouncement('closed','closed'),null);
  assert.equal(eyeAnnouncement('closed','open'),'睁眼了');
});

test('keeps separate hotspots in the same window', () => {
  const before = new Uint8ClampedArray(120*68*4);
  const after = before.slice();
  for (const start of [8,88]) {
    for(let y=16;y<24;y++) for(let x=start;x<start+8;x++) after[(y*120+x)*4]=100;
  }
  assert.equal(changedRegions(before,after,{x:10,y:20},24).length,2);
});

test('click OCR ranks the text enclosing the pointer ahead of neighboring lines', () => {
  const line = [[3,8],[40,8],[40,16],[3,16]];
  assert.equal(distanceToBox(line,[12,12]),0);
  assert.equal(distanceToBox(line,[12,26]),10);
});

test('brief uncertainty leaves interruption to the confirmed eye transition', () => {
  assert.equal(stopOnEyeTransition('open',true),false);
  assert.equal(stopOnEyeTransition('unknown',true),false);
  assert.equal(stopOnEyeTransition('open',false),true);
});

test('UIA takes priority even if OCR returns sooner', async () => {
  const system = Promise.resolve().then(() => ['system text']);
  assert.deepEqual(await preferSystemText(system, Promise.resolve(['ocr text'])),
    {lines:['system text'], source:'UIA'});
});

test('OCR handles missing, failed or stalled system providers', async () => {
  for (const system of [Promise.resolve([]), Promise.reject(new Error('provider failed')), new Promise(() => {})].map(p => {
    void p.catch(() => {});
    return p;
  })) {
    assert.deepEqual(await preferSystemText(system,Promise.resolve(['ocr text']),10),
      {lines:['ocr text'], source:'OCR'});
  }
});

test('reading delay starts with closure and expires only if eyes are still closed', () => {
  assert.equal(canStartReading(1499,1000,500,false),false);
  assert.equal(canStartReading(1500,1000,500,false),true);
  assert.equal(canStartReading(1500,1000,500,true),false);
  assert.equal(canStartReading(1500,undefined,0,false),false);
  assert.equal(canStartReading(1000,1000,0,false),true);
});

test('a long title stays whole and queued content drains without losing a tail', () => {
  const title = 'a'.repeat(55);
  const paragraph = 'b'.repeat(190);
  const first = speechChunk([title, paragraph, 'tail']);
  assert.equal(first.text, title);
  let rest = first.rest;
  let playback = '';
  while (rest.length) {
    const chunk = speechChunk(rest);
    assert.ok(Array.from(chunk.text).length <= 85);
    playback += chunk.text.replaceAll('。','');
    rest = chunk.rest;
  }
  assert.equal(playback, paragraph + 'tail');
});

test('skipSpokenLines omits substrings and minor OCR jitter from spoken history', () => {
  const history = ['构建已经结束，测试全部通过了，等待发布'];
  assert.deepEqual(
    skipSpokenLines(['测试全部通过了', '构建已经结束，测试全部通过了，等待发市', '全新告警信息'], history),
    ['全新告警信息'],
  );
});

test('click and LLM priorities preempt background sweep and diff items', () => {
  const sweep = {id:1, priority:0, at:10};
  const diff = {id:2, priority:2, at:20};
  const model = {id:3, priority:8, at:30};
  const click = {id:4, priority:9, at:40};
  assert.equal(choose([sweep, diff, model]).id, 3);
  assert.equal(choose([sweep, diff, model, click]).id, 4);
});
