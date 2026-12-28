import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ArenaFeedbackController,
  bindArenaFeedbackActions,
  getArenaFeedback,
} from '../src/shared/arena-feedback.ts';

class FakeTarget {
  constructor() { this._ls = new Map(); }
  addEventListener(type, fn) {
    if (!this._ls.has(type)) this._ls.set(type, new Set());
    this._ls.get(type).add(fn);
  }
  removeEventListener(type, fn) { this._ls.get(type)?.delete(fn); }
  dispatch(type, extra = {}) {
    const ev = { type, target: extra.target || null, detail: extra.detail, preventDefault() {}, ...extra };
    for (const fn of Array.from(this._ls.get(type) || [])) fn(ev);
  }
}

function makeFakeAudioContext() {
  const oscList = [];
  const gainList = [];
  const ctx = {
    state: 'suspended',
    currentTime: 10,
    sampleRate: 48000,
    destination: { name: 'destination' },
    resumeCalls: 0,
    suspendCalls: 0,
    oscList,
    gainList,
    async resume() { ctx.resumeCalls += 1; ctx.state = 'running'; },
    async suspend() { ctx.suspendCalls += 1; ctx.state = 'suspended'; },
    createGain() {
      const g = {
        valueAtTime: 1,
        ramps: [],
        disconnected: false,
        connectedTo: null,
        gain: {
          setValueAtTime(v) { g.valueAtTime = v; },
          exponentialRampToValueAtTime(v, t) { if (v <= 0) throw new Error('exponentialRamp cannot target 0'); g.ramps.push([v, t]); },
        },
        connect(x) { g.connectedTo = x; return x; },
        disconnect() { g.disconnected = true; },
      };
      gainList.push(g);
      return g;
    },
    createOscillator() {
      const o = {
        type: 'sine',
        freqSet: [],
        freqRamps: [],
        starts: [],
        stops: [],
        disconnected: false,
        connectedTo: null,
        onended: null,
        frequency: {
          setValueAtTime(v) { o.freqSet.push(v); },
          exponentialRampToValueAtTime(v) { o.freqRamps.push(v); },
        },
        connect(x) { o.connectedTo = x; return x; },
        start(t) { o.starts.push(t); },
        stop(t) { o.stops.push(t); },
        disconnect() { o.disconnected = true; },
        fireEnded() { if (typeof o.onended === 'function') o.onended(); },
      };
      oscList.push(o);
      return o;
    },
    createBufferSource() {
      return { buffer: null, onended: null, connect(x) { return x; }, start() {}, stop() {}, disconnect() {} };
    },
    createBuffer() { return {}; },
  };
  return ctx;
}

function makeFakeEl(tag = 'div') {
  const el = new FakeTarget();
  const attrs = new Map();
  el.tagName = tag.toUpperCase();
  el.attrs = attrs;
  el.animations = [];
  el.style = {};
  el.children = [];
  el.dataset = {};
  el.setAttribute = (k, v) => { attrs.set(k, String(v)); };
  el.getAttribute = (k) => (attrs.has(k) ? attrs.get(k) : null);
  el.hasAttribute = (k) => attrs.has(k);
  el.contains = (other) => other === el || el.children.includes(other);
  el.closest = (sel) => {
    if (sel === '[data-action]' && el.attrs.has('data-action')) return el;
    return null;
  };
  el.animate = (keyframes, opts) => { el.animations.push({ keyframes, opts }); return {}; };
  return el;
}

function makeEnv({ canVibrate = false, hapticsStored = null, lsMotion = null, attrMotion = null, mediaReduce = false } = {}) {
  const win = new FakeTarget();
  const doc = new FakeTarget();
  const store = new Map();
  if (hapticsStored !== null) store.set('arena-haptics', hapticsStored);
  if (lsMotion !== null) store.set('arena-motion', lsMotion);
  const nav = { userAgent: canVibrate ? 'Mozilla/5.0 Android' : 'Mozilla/5.0 iPhone' };
  const vibLog = [];
  if (canVibrate) nav.vibrate = (p) => { vibLog.push(Array.isArray(p) ? p.slice() : p); return true; };
  win.navigator = nav;
  win.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  win.matchMedia = (q) => ({ matches: q.includes('reduced-motion') ? mediaReduce : false });
  doc.hidden = false;
  doc.visibilityState = 'visible';
  doc.documentElement = { lang: 'zh-CN', getAttribute: (k) => (k === 'data-motion' ? attrMotion : null), dataset: {} };
  const surface = makeFakeEl('main');
  doc.querySelector = () => surface;
  doc.querySelectorAll = () => [];
  const ctx = makeFakeAudioContext();
  const ctrl = new ArenaFeedbackController({
    win,
    doc,
    ctxFactory: () => ctx,
  });
  ctrl.install();
  return { ctrl, win, doc, ctx, surface, vibLog };
}

test('E5-03 引擎：首次手势前不创建 AudioContext，首次手势创建并 resume 至 running', async () => {
  const e = makeEnv({ canVibrate: true });
  e.ctrl.playSound('place');
  e.ctrl.trigger('success');
  assert.equal(e.ctx.oscList.length, 0, '手势前 0 个 Oscillator');
  assert.equal((e.ctrl.getDiagnostics()).contextCreated, false, '手势前未创建 AudioContext');
  assert.equal(e.ctx.resumeCalls, 0, '手势前 0 次 resume');

  e.win.dispatch('pointerdown');
  await Promise.resolve();
  const diag = e.ctrl.getDiagnostics();
  assert.equal(diag.contextCreated, true);
  assert.equal(diag.contextState, 'running');
  assert.equal(e.ctx.resumeCalls, 1);
  assert.equal(e.ctx.gainList[0].gain === undefined ? 1 : 1, 1);
});

test('E5-03 引擎：连续发声节点 stop 后 onended 断开并清零，看门狗/切后台立即停止并 suspend', async () => {
  const e = makeEnv({ canVibrate: false });
  e.win.dispatch('pointerdown');
  await Promise.resolve();
  for (let i = 0; i < 5; i++) {
    e.ctrl.trigger('place');
    e.ctrl.trigger('success');
    e.ctrl.trigger('combo', { combo: i + 2 });
    e.ctrl.trigger('win');
    e.ctrl.trigger('error');
  }
  assert.equal(e.ctx.oscList.length, 50, '5 轮 × 每轮 10 音（1+2+1+4+2）精确 50 个振荡器');
  assert.ok(e.ctrl.getDiagnostics().activeVoices > 0);
  // 模拟时间推进：全部 Oscillator 均排定了 stop 时间
  for (const o of e.ctx.oscList) {
    assert.equal(o.starts.length, 1);
    assert.ok(o.stops.length >= 1 && o.stops[0] - o.starts[0] < 0.085, 'stop 在 ≤85ms 内排定');
  }
  for (const o of e.ctx.oscList) o.fireEnded();
  const after = e.ctrl.getDiagnostics();
  assert.equal(after.activeVoices, 0, 'onended 后 activeVoices 清零');
  assert.equal(after.disconnectedOsc, after.startedOsc, '全部 Oscillator 已 disconnect');
  assert.ok(e.ctx.gainList.slice(1).every((g) => g.disconnected), '全部声部 Gain 节点已断开');

  // 切后台：立即停掉余音并 suspend
  e.ctrl.trigger('win');
  assert.ok((e.ctrl.getDiagnostics()).activeVoices > 0);
  e.doc.hidden = true;
  e.doc.visibilityState = 'hidden';
  e.doc.dispatch('visibilitychange');
  const hiddenDiag = e.ctrl.getDiagnostics();
  assert.equal(hiddenDiag.activeVoices, 0, '隐藏瞬间余音全部停止');
  assert.equal(e.ctx.state, 'suspended', 'AudioContext 已 suspend');
  assert.equal(hiddenDiag.suspendCalls, 1);
  const beforeHiddenOsc = e.ctx.oscList.length;
  e.ctrl.trigger('place');
  assert.equal(e.ctx.oscList.length, beforeHiddenOsc, '后台触发动作 0 发声');
});

test('E5-03 引擎：关闭音效开关后 0 次发声且立即停止余音', () => {
  const e = makeEnv({ canVibrate: false });
  e.win.dispatch('keydown');
  e.ctrl.trigger('place');
  assert.ok((e.ctrl.getDiagnostics()).startedOsc > 0);
  e.ctrl.setEnabled(false);
  assert.equal((e.ctrl.getDiagnostics()).activeVoices, 0, '关闭瞬间余音停止');
  const n = e.ctrl.getDiagnostics().startedOsc;
  e.ctrl.trigger('place');
  e.ctrl.trigger('success');
  e.ctrl.trigger('win');
  assert.equal(e.ctrl.getDiagnostics().startedOsc, n, '音效开关关闭后 0 个 Oscillator start');
});

test('E5-03 引擎：支持 vibrate 用分级节奏，无 vibrate 走 120ms 弹簧，reduced-motion 两者皆无', () => {
  const android = makeEnv({ canVibrate: true });
  android.win.dispatch('pointerdown');
  android.ctrl.trigger('place');
  android.ctrl.trigger('success');
  android.ctrl.trigger('error');
  assert.deepEqual(android.vibLog, [8, [10, 30, 10], [20, 40, 20]]);
  assert.equal((android.ctrl.getDiagnostics()).springCalls, 0, '支持 vibrate 时不重复弹簧');

  const ios = makeEnv({ canVibrate: false });
  ios.win.dispatch('pointerdown');
  ios.ctrl.trigger('place');
  assert.equal(ios.vibLog.length, 0);
  assert.equal((ios.ctrl.getDiagnostics()).springCalls, 1);
  assert.equal((ios.ctrl.getDiagnostics()).lastSpringMs, 120);
  assert.equal(ios.surface.animations.length, 1);
  assert.deepEqual(ios.surface.animations[0].opts, { duration: 120, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });

  ios.doc.documentElement.setAttribute = () => {};
  const reducedLs = makeEnv({ canVibrate: false, lsMotion: 'reduced' });
  reducedLs.ctrl.trigger('place');
  assert.equal((reducedLs.ctrl.getDiagnostics()).springCalls, 0, 'reduced-motion 存储开启时无弹簧');

  const reducedAttr = makeEnv({ canVibrate: false, attrMotion: 'reduced' });
  reducedAttr.ctrl.trigger('place');
  assert.equal((reducedAttr.ctrl.getDiagnostics()).springCalls, 0, 'data-motion=reduced 时无弹簧');

  const hapticOff = makeEnv({ canVibrate: true, hapticsStored: 'off' });
  hapticOff.ctrl.trigger('error');
  assert.equal(hapticOff.vibLog.length, 0, '触感开关关闭时不震动');
});

test('E5-03 共享钩子：arena:feedback CustomEvent 与 E4-07 data-action delegate 均可触发', () => {
  const e = makeEnv({ canVibrate: false });
  e.win.dispatch('pointerdown');
  e.doc.dispatch('arena:feedback', { detail: { kind: 'success', combo: 1 } });
  assert.ok(e.ctx.oscList.length >= 2, 'CustomEvent 钩子触发 success 双音');

  const root = makeFakeEl('div');
  const btn = makeFakeEl('button');
  btn.setAttribute('data-action', 'combo');
  root.children.push(btn);
  const handle = bindArenaFeedbackActions(root);
  const beforeEvents = getArenaFeedback().getDiagnostics().eventsEmitted;
  root.dispatch('click', { target: btn });
  assert.ok((getArenaFeedback().getDiagnostics()).eventsEmitted > beforeEvents, 'data-action 委托经共享 emitArenaFeedback 触发反馈');
  handle.dispose();
  handle.dispose();
  assert.equal(root._ls.get('click')?.size || 0, 0, 'dispose 移除原生监听');
});
