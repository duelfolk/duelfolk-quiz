#!/usr/bin/env node
/**
 * check-arena-feedback.mjs · E5-03 音效与触感事件级质感 4 条 accept 真实 Chromium CDP 门禁
 * 用法：
 *   node scripts/check-arena-feedback.mjs --site=bd [--base-url=https://boardduel.com] [--out=report.json] [--shots-dir=/tmp/shots]
 * 门禁判据（与卡片 accept 一一对应）：
 *   A1 未经用户手势前 0 AudioContext 创建、0 autoplay warning/error；首次点击后 AudioContext.state === 'running'
 *   A2 连续触发后 Oscillator 全部 stop 且 disconnect（onended 回收，liveConnected=0）；切后台立即停声并 suspend
 *   A3 关闭音效开关后真实游戏动作 0 次发声；减少动效开启时无弹性缩放位移
 *   A4 navigator.vibrate 不存在（iPhone UA）下不抛异常且自动走视觉弹簧反馈；同时校验三档 vibrate 节奏精确值
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  startStaticServer,
  launchChrome,
  openTouchPage,
  waitForExpr,
  readinessExprFor,
} from './touch-targets-core.mjs';

const SITES = {
  bd: {
    site: 'bd',
    route: '/games/tictactoe/?mode=ai',
    soundSel: '#tt-sound',
    lsKey: 'bd-sfx',
    actionSel: '#bd-board .ttt-cell',
    surfaceSel: '#bd-board',
    actionIndexList: [0, 1, 2, 3],
  },
  nd: {
    site: 'nd',
    route: '/games/24-game/?mode=solo',
    soundSel: '#g24-sound',
    lsKey: 'mg-sfx',
    actionSel: '#cards .card:not(.used)',
    surfaceSel: '#cards',
    actionIndexList: [0, 1],
  },
  md: {
    site: 'md',
    route: '/train?mode=ai',
    soundSel: '#arenaSfxBtn',
    lsKey: 'md-sfx',
    actionSel: '#battleOptions .battle-opt[data-idx]',
    surfaceSel: '#battleCard',
    actionIndexList: [0],
  },
};

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const SLEEP = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const out = { site: '', baseUrl: '', out: '', shotsDir: '', chromeBin: process.env.CHROME_BIN || '' };
  for (const a of argv) {
    if (a.startsWith('--site=')) out.site = a.slice(7);
    else if (a.startsWith('--base-url=')) out.baseUrl = a.slice(11).replace(/\/$/, '');
    else if (a.startsWith('--out=')) out.out = a.slice(6);
    else if (a.startsWith('--shots-dir=')) out.shotsDir = a.slice(12);
    else if (a.startsWith('--chrome-bin=')) out.chromeBin = a.slice(13);
  }
  return out;
}

/** 页面内注入的黑盒探针：包装 AudioContext 构造器与 Oscillator start/stop/disconnect，捕获真实 WebAudio 图状态 */
function probeInitScript(removeVibrate) {
  return `(() => {
  try {
    window.__fbErrors = [];
    window.addEventListener('error', (e) => window.__fbErrors.push(String(e.message || e)));
    window.addEventListener('unhandledrejection', (e) => window.__fbErrors.push('rej:' + String(e.reason)));
    window.__fbProbe = { ctxs: [], oscAll: [], liveSet: new Set(), oscStarted: 0, oscStopped: 0, oscEnded: 0, oscDisconnected: 0, vibrateCalls: [] };
    const P = window.__fbProbe;
    ${removeVibrate ? `
    try { delete Navigator.prototype.vibrate; } catch (e) {}
    try { Object.defineProperty(navigator, 'vibrate', { value: undefined, configurable: true, writable: true }); } catch (e) {}
    ` : `
    try {
      if ('vibrate' in navigator && typeof navigator.vibrate === 'function') {
        const orig = navigator.vibrate.bind(navigator);
        Object.defineProperty(navigator, 'vibrate', { configurable: true, value: function(p) { P.vibrateCalls.push(Array.isArray(p) ? p.slice() : p); try { return orig(p); } catch { return true; } } });
      } else {
        Object.defineProperty(navigator, 'vibrate', { configurable: true, value: function(p) { P.vibrateCalls.push(Array.isArray(p) ? p.slice() : p); return true; } });
      }
    } catch (e) {}
    `}
    // 精确拦截 createOscillator 实例方法，不改动真实 connect 音频路由语义
    const origCtorWrap = (Orig) => {
      if (!Orig) return Orig;
      if (Orig.prototype.__fbWrapped2) return Orig;
      Orig.prototype.__fbWrapped2 = true;
      const origCreate = Orig.prototype.createOscillator;
      Orig.prototype.createOscillator = function() {
        const osc = origCreate.call(this);
        P.oscAll.push(osc);
        osc._fbConnected = false;
        const c0 = osc.connect.bind(osc);
        osc.connect = function(dest, ...rest) { osc._fbConnected = true; P.liveSet.add(osc); return c0(dest, ...rest); };
        const d0 = osc.disconnect.bind(osc);
        osc.disconnect = function(...args) { if (osc._fbConnected) { P.liveSet.delete(osc); osc._fbConnected = false; P.oscDisconnected++; } return d0(...args); };
        const s0 = osc.start.bind(osc);
        osc.start = function(t) { P.oscStarted++; return s0(t); };
        const st0 = osc.stop.bind(osc);
        osc.stop = function(t) { P.oscStopped++; return st0(t); };
        osc.addEventListener('ended', () => { P.oscEnded++; });
        return osc;
      };
      const W = function(...args) { const c = new Orig(...args); P.ctxs.push(c); return c; };
      W.prototype = Orig.prototype;
      return W;
    };
    if (window.AudioContext) window.AudioContext = origCtorWrap(window.AudioContext);
    if (window.webkitAudioContext) window.webkitAudioContext = origCtorWrap(window.webkitAudioContext);
  } catch (e) { window.__fbInitErr = String(e && e.stack || e); }
})();`;
}

const cleanProbeScript = (src) => src;

async function realClick(cdp, sessionId, evaluate, selector, index = 0) {
  const rect = await evaluate(`(() => {
    const els = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
    const el = els[${index}] || els[0];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`);
  if (!rect || rect.w <= 0) throw new Error(`click target not visible: ${selector}#${index}`);
  const cx = Math.round(rect.x), cy = Math.round(rect.y);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 }, sessionId);
}

async function unlockByNonGameClick(cdp, sessionId, evaluate) {
  const point = await evaluate(`(() => {
    const sels = ['#battleQuestion', 'h1', 'h2', 'header', '.brand', '.logo', 'main p', 'body'];
    for (const s of sels) {
      const els = Array.from(document.querySelectorAll(s));
      for (const el of els) {
        if (el.closest('button, a, [role="button"], .card, .ttt-cell, .battle-opt, #tt-sound, #g24-sound, #arenaSfxBtn')) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 10 || r.height < 8) continue;
        let x = Math.round(r.left + Math.min(r.width / 2, 24));
        let y = Math.round(r.top + Math.min(r.height / 2, 12));
        x = Math.max(2, Math.min(window.innerWidth - 3, x));
        y = Math.max(2, Math.min(window.innerHeight - 3, y));
        const hit = document.elementFromPoint(x, y);
        if (hit && hit.closest('button, a, [role="button"], .card, .ttt-cell, .battle-opt, #tt-sound, #g24-sound, #arenaSfxBtn')) continue;
        return { x, y };
      }
    }
    return { x: 8, y: Math.round(window.innerHeight / 2) };
  })()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 }, sessionId);
}

async function openScenarioPage(cdp, { origin, cfg, mockMdApi, removeVibrate = false, userAgent = '' }) {
  const page = await openTouchPage(cdp, { viewport: { w: 390, h: 844 }, mockMdApi });
  const audioConsole = [];
  const exceptions = [];
  const listener = (msg) => {
    if (msg.sessionId !== page.sessionId) return;
    if (msg.method === 'Runtime.consoleAPICalled') {
      const type = msg.params.type;
      if (type !== 'warning' && type !== 'error') return;
      const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      if (/AudioContext|autoplay|not allowed to start|play\(\)/i.test(text)) audioConsole.push({ type, text });
    } else if (msg.method === 'Log.entryAdded') {
      const e = msg.params.entry || {};
      if ((e.level === 'warning' || e.level === 'error') && /AudioContext|autoplay|not allowed to start/i.test(e.text || '')) {
        audioConsole.push({ type: e.level, text: e.text });
      }
    } else if (msg.method === 'Runtime.exceptionThrown') {
      exceptions.push(JSON.stringify(msg.params.exceptionDetails).slice(0, 240));
    }
  };
  cdp.on(listener);
  await cdp.send('Log.enable', {}, page.sessionId).catch(() => {});
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: cleanProbeScript(probeInitScript(removeVibrate)) }, page.sessionId);
  if (userAgent) {
    await cdp.send('Network.setUserAgentOverride', { userAgent }, page.sessionId);
  }
  await cdp.send('Page.navigate', { url: origin + cfg.route }, page.sessionId);
  const readyExtra = cfg.site === 'nd'
    ? 'document.readyState === "complete" && document.querySelectorAll("#cards .card").length >= 4 && !!document.querySelector("#g24-sound")'
    : cfg.site === 'bd'
      ? `${readinessExprFor('bd', cfg.route)} && document.querySelectorAll('.ttt-cell').length === 9`
      : readinessExprFor('md', cfg.route);
  await waitForExpr(page.evaluate, readyExtra, 20000);
  // 线上跨主机 301（如 boardduel.com -> www.boardduel.com）或异步 chunk 下，sfx 安装晚于静态 DOM 就绪；
  // 必须等共享反馈引擎挂到 window 且音效开关按钮就绪后再开始 A1（否则首击发生在监听器挂载前）。
  await waitForExpr(page.evaluate, `typeof window.__arenaFeedback === 'object' && !!window.__arenaFeedback.getDiagnostics && !!document.querySelector(${JSON.stringify(cfg.soundSel)})`, 20000);
  await SLEEP(700);
  await cdp.send('Page.bringToFront', {}, page.sessionId).catch(() => {});
  return { ...page, audioConsole, exceptions };
}

async function runGate() {
  const args = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const siteKey = args.site || (/boardduel/i.test(pkg.name || '') ? 'bd' : /numeriduel|mathduel/i.test(pkg.name || '') ? 'nd' : 'md');
  const cfg = SITES[siteKey];
  if (!cfg) throw new Error('Unknown site key: ' + siteKey);

  let origin = args.baseUrl;
  let server = null;
  if (!origin) {
    const distDir = path.resolve(process.cwd(), 'dist');
    const started = await startStaticServer(distDir);
    server = started.server;
    origin = started.origin;
  }
  const chrome = await launchChrome(args.chromeBin || undefined);
  const results = [];
  const screenshots = [];
  const ok = (name, cond, detail = '') => {
    results.push({ name, pass: Boolean(cond), detail });
    console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
  };

  try {
    /* ─────────── A1 + A2：手势解锁 / 节点回收 / 切后台 suspend（含正向 vibrate 节奏与系统说明） ─────────── */
    {
      const p = await openScenarioPage(chrome.cdp, { origin, cfg, mockMdApi: cfg.site === 'md' });
      try {
        ok('A1-before-gesture 0 AudioContext & 0 oscillators', await p.evaluate(`window.__fbProbe.ctxs.length === 0 && window.__fbProbe.oscStarted === 0`), await p.evaluate(`({ ctx: window.__fbProbe.ctxs.length, osc: window.__fbProbe.oscStarted, initErr: window.__fbInitErr || '' })`));
        ok('A1-before-gesture 0 audio console warnings/errors', p.audioConsole.length === 0, p.audioConsole);

        for (let attempt = 0; attempt < 5; attempt++) {
          await unlockByNonGameClick(chrome.cdp, p.sessionId, p.evaluate);
          await SLEEP(250);
          const running = await p.evaluate(`window.__fbProbe.ctxs.some(c => c.state === 'running') && typeof window.__arenaFeedback === 'object'`);
          if (running) break;
        }
        const st1 = await p.evaluate(`({ states: window.__fbProbe.ctxs.map(c => c.state), diag: window.__arenaFeedback.getDiagnostics() })`);
        ok('A1-first-gesture AudioContext created & running', st1.states.includes('running') && st1.diag.contextState === 'running', st1);

        // 正向 vibrate 分级节奏校验（默认环境有 navigator.vibrate，探针记录调用参数）
        await p.evaluate(`(() => { window.__fbProbe.vibrateCalls.length = 0; window.__arenaFeedback.trigger('place'); window.__arenaFeedback.trigger('success'); window.__arenaFeedback.trigger('error'); return 1; })()`);
        await SLEEP(200);
        const vib = await p.evaluate(`window.__fbProbe.vibrateCalls`);
        ok('A4-vibrate-grading patterns [8, [10,30,10], [20,40,20]]', JSON.stringify(vib) === JSON.stringify([8, [10, 30, 10], [20, 40, 20]]), vib);

        // 连续触发多类音效，全部节点必须按时 stop 并在 ended 后 disconnect
        const beforeStress = await p.evaluate(`window.__fbProbe.oscStarted`);
        await p.evaluate(`(() => {
          for (let i = 0; i < 6; i++) {
            window.__arenaFeedback.trigger('place');
            window.__arenaFeedback.trigger('success');
            window.__arenaFeedback.trigger('combo', { combo: i + 1 });
            window.__arenaFeedback.trigger('error');
            window.__arenaFeedback.trigger('win');
          }
          return 1;
        })()`);
        const during = await p.evaluate(`({ started: window.__fbProbe.oscStarted, stopped: window.__fbProbe.oscStopped, diag: window.__arenaFeedback.getDiagnostics() })`);
        ok('A2-burst scheduled stop for every started Oscillator', during.started - beforeStress === 60 && during.stopped === during.started, { delta: during.started - beforeStress, stopped: during.stopped });
        await SLEEP(1000);
        const after = await p.evaluate(`({ liveConnected: window.__fbProbe.liveSet.size, disconnected: window.__fbProbe.oscDisconnected, ended: window.__fbProbe.oscEnded, started: window.__fbProbe.oscStarted, diag: window.__arenaFeedback.getDiagnostics(), master: window.__arenaFeedback.getDiagnostics().masterGain })`);
        ok('A2-nodes-disconnected activeVoices=0 & liveConnected=0', after.liveConnected === 0 && after.diag.activeVoices === 0 && after.disconnected === after.started && after.diag.disconnectedOsc === after.diag.startedOsc, { live: after.liveConnected, disconnected: after.disconnected, started: after.started, diagDisc: after.diag.disconnectedOsc });
        ok('A2-master-gain bus <= 0.08', after.master <= 0.08 + 1e-9, after.master);

        // 切后台：先播放 win 余音，再模拟 hidden + visibilitychange
        await p.evaluate(`window.__arenaFeedback.trigger('win'); 1`);
        const preHide = await p.evaluate(`window.__arenaFeedback.getDiagnostics().activeVoices`);
        await p.evaluate(`(() => {
          Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
          Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
          document.dispatchEvent(new Event('visibilitychange'));
          return 1;
        })()`);
        await SLEEP(150);
        const bg = await p.evaluate(`({ states: window.__fbProbe.ctxs.map(c => c.state), diag: window.__arenaFeedback.getDiagnostics(), live: window.__fbProbe.liveSet.size })`);
        ok('A2-background stops sound immediately & suspends ctx', preHide > 0 && bg.live === 0 && bg.diag.activeVoices === 0 && bg.states.length > 0 && bg.states.every((s) => s === 'suspended'), { preHide, states: bg.states, live: bg.live });
        await p.evaluate(`(() => {
          delete document.hidden;
          delete document.visibilityState;
          document.dispatchEvent(new Event('visibilitychange'));
          return 1;
        })()`);

        const sysNote = await p.evaluate(`(document.getElementById(${JSON.stringify(cfg.soundSel)}) || document.querySelector('[data-sound-system-note]'))?.getAttribute('data-sound-system-note') || ''`);
        ok('A2-honest system audio note on sound control', sysNote.length > 3, sysNote);
        ok('A1/A2 zero page exceptions & zero audio console warnings', p.exceptions.length === 0 && p.audioConsole.length === 0, { exceptions: p.exceptions, audioConsole: p.audioConsole });
      } finally {
        await p.close();
      }
    }

    /* ─────────── A3：关闭音效开关后真实游戏动作 0 次发声；减少动效无弹性缩放 ─────────── */
    {
      const p = await openScenarioPage(chrome.cdp, { origin, cfg, mockMdApi: cfg.site === 'md' });
      try {
        await unlockByNonGameClick(chrome.cdp, p.sessionId, p.evaluate);
        await SLEEP(150);
        // 点击真实音效开关按钮关闭音效（优先 CDP 鼠标点击，不可见时退回 DOM click）
        const rect = await p.evaluate(`(() => { const b = document.querySelector(${JSON.stringify(cfg.soundSel)}); if (!b) return null; const r = b.getBoundingClientRect(); return { w: r.width, h: r.height, pressed: b.getAttribute('aria-pressed') }; })()`);
        if (rect && rect.w > 0 && rect.h > 0) await realClick(chrome.cdp, p.sessionId, p.evaluate, cfg.soundSel, 0);
        else await p.evaluate(`document.querySelector(${JSON.stringify(cfg.soundSel)}).click(); 1`);
        await SLEEP(150);
        const mutedState = await p.evaluate(`({ ls: localStorage.getItem(${JSON.stringify(cfg.lsKey)}), pressed: document.querySelector(${JSON.stringify(cfg.soundSel)})?.getAttribute('aria-pressed') })`);
        ok('A3-sound-switch turned off in storage & aria', mutedState.ls === '0' && mutedState.pressed === 'false', mutedState);

        // 触发真实游戏动作（多次，覆盖选牌/落子/答题）
        const oscBefore = await p.evaluate(`window.__fbProbe.oscStarted`);
        for (let i = 0; i < cfg.actionIndexList.length; i++) {
          const idx = cfg.actionIndexList[i];
          const exists = await p.evaluate(`Boolean(document.querySelectorAll(${JSON.stringify(cfg.actionSel)})[${idx}])`);
          if (exists) await realClick(chrome.cdp, p.sessionId, p.evaluate, cfg.actionSel, idx);
          await SLEEP(120);
        }
        await SLEEP(900);
        const oscAfter = await p.evaluate(`({ total: window.__fbProbe.oscStarted, diag: window.__arenaFeedback.getDiagnostics() })`);
        ok('A3-muted real game action 0 sound', oscAfter.total === oscBefore, { before: oscBefore, after: oscAfter.total });

        // 减少动效（三通道全开）+ 无 vibrate 平台：不得有任何弹性缩放位移
        await p.evaluate(`(() => {
          document.documentElement.setAttribute('data-motion', 'reduced');
          localStorage.setItem('arena-motion', 'reduced');
          Object.defineProperty(navigator, 'vibrate', { value: undefined, configurable: true });
          return 1;
        })()`);
        await chrome.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, p.sessionId);
        const springBefore = await p.evaluate(`window.__arenaFeedback.getDiagnostics().springCalls`);
        const transforms = await p.evaluate(`(async () => {
          const el = document.querySelector(${JSON.stringify(cfg.surfaceSel)}) || document.body;
          const before = getComputedStyle(el).transform;
          window.__arenaFeedback.trigger('place');
          const mid = getComputedStyle(el).transform;
          await new Promise(r => setTimeout(r, 60));
          const later = getComputedStyle(el).transform;
          return { before, mid, later, anims: el.getAnimations().length };
        })()`);
        const springAfter = await p.evaluate(`window.__arenaFeedback.getDiagnostics().springCalls`);
        ok('A3-reduced-motion no spring displacement', springAfter === springBefore && transforms.anims === 0 && (transforms.mid === 'none' || transforms.mid === 'matrix(1, 0, 0, 1, 0, 0)') && (transforms.later === 'none' || transforms.later === 'matrix(1, 0, 0, 1, 0, 0)'), { springBefore, springAfter, transforms });
      } finally {
        await p.close();
      }
    }

    /* ─────────── A4：iPhone UA + 无 navigator.vibrate 自动走视觉弹簧路径且不抛异常 ─────────── */
    {
      const p = await openScenarioPage(chrome.cdp, { origin, cfg, mockMdApi: cfg.site === 'md', removeVibrate: true, userAgent: IPHONE_UA });
      try {
        ok('A4-iphone has no navigator.vibrate', await p.evaluate(`typeof navigator.vibrate !== 'function'`), await p.evaluate(`navigator.userAgent`));
        await unlockByNonGameClick(chrome.cdp, p.sessionId, p.evaluate);
        await SLEEP(150);
        const beforeSpring = await p.evaluate(`window.__arenaFeedback.getDiagnostics().springCalls`);
        // 触发一次真实游戏动作 + 显式共享钩子事件
        await realClick(chrome.cdp, p.sessionId, p.evaluate, cfg.actionSel, 0).catch(() => {});
        await SLEEP(50);
        const springInfo = await p.evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(cfg.surfaceSel)}) || document.body;
          const beforeCount = window.__arenaFeedback.getDiagnostics().springCalls;
          window.__arenaFeedback.trigger('place', { targetEl: el });
          const anims = el.getAnimations().map(a => ({ dur: a.effect.getTiming().duration, kf: JSON.stringify(a.effect.getKeyframes()) }));
          return { beforeCount, afterCount: window.__arenaFeedback.getDiagnostics().springCalls, anims, diag: window.__arenaFeedback.getDiagnostics() };
        })()`);
        await SLEEP(220);
        const settled = await p.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(cfg.surfaceSel)}) || document.body; return { anims: el.getAnimations().length, transform: getComputedStyle(el).transform }; })()`);
        ok('A4-no-vibrate auto visual spring & no exception', springInfo.diag.springCalls > beforeSpring && springInfo.anims.some((a) => a.dur === 120 && a.kf.includes('0.97') && a.kf.includes('1.02')) && p.exceptions.length === 0, { beforeSpring, after: springInfo.afterCount, anims: springInfo.anims.map((a) => a.dur), settled });
        ok('A4-no-vibrate zero vibrate calls & zero AudioContext warnings', await p.evaluate(`window.__fbProbe.vibrateCalls.length === 0`) && p.audioConsole.length === 0, { vib: await p.evaluate(`window.__fbProbe.vibrateCalls`), audioConsole: p.audioConsole });

        if (args.shotsDir) {
          fs.mkdirSync(args.shotsDir, { recursive: true });
          const shot = await chrome.cdp.send('Page.captureScreenshot', { format: 'png' }, p.sessionId);
          const fp = path.join(args.shotsDir, `e503-${cfg.site}-feedback.png`);
          fs.writeFileSync(fp, Buffer.from(shot.data, 'base64'));
          screenshots.push(fp);
        }
      } finally {
        await p.close();
      }
    }
  } finally {
    await chrome.close();
    if (server) server.close();
  }

  const failed = results.filter((r) => !r.pass);
  const report = { site: cfg.site, origin, pass: results.length - failed.length, fail: failed.length, results, screenshots };
  if (args.out) fs.writeFileSync(args.out, JSON.stringify(report, null, 2));
  if (failed.length) {
    console.error(`[feedback-gate] site=${cfg.site} FAIL pass=${report.pass} fail=${report.fail}`);
    process.exit(1);
  }
  console.log(`ALL_FEEDBACK_GREEN ${JSON.stringify({ site: cfg.site, pass: report.pass, fail: 0 })}`);
  console.log(`[feedback-gate] site=${cfg.site} pass=${report.pass} fail=0`);
}

runGate().catch((e) => {
  console.error('[feedback-gate] FATAL', e && e.stack || e);
  process.exit(1);
});
