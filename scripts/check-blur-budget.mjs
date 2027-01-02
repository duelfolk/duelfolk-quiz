#!/usr/bin/env node
/**
 * E3-02 /train backdrop-filter 面积预算、卡片去 blur 材质与文字对比度、切题/Sheet 长任务浏览器门禁。
 * 零第三方依赖（Node >=22 原生 WebSocket + Chromium CDP）。
 *
 * 用法：
 *   node scripts/check-blur-budget.mjs --out=blur-budget-report.json          # 本地 dist 静态服务 + 确定性 API mock
 *   node scripts/check-blur-budget.mjs --base-url=https://www.recallduel.com --out=online-blur-report.json
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  computeUnionAreaRatio, parseCssColor, compositeOver, relativeLuminance, contrastRatio,
} from './lib/arena-visual-budget.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)(?:=(.*))?$/);
  return m ? [m[1], m[2] === undefined ? true : m[2]] : null;
}).filter(Boolean));

const OUT_PATH = path.resolve(process.cwd(), String(args.out || 'blur-budget-report.json'));
const BASE_URL = args['base-url'] ? String(args['base-url']).replace(/\/+$/, '') : '';
const MOCK_API = BASE_URL ? args['mock-api'] === true || args['mock-api'] === 'true' : true;
const MAX_BLUR_RATIO = 0.20;
const MIN_CONTRAST = 4.5;
const SLEEP = (ms) => new Promise((r) => setTimeout(r, ms));

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.gif': 'image/gif', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
};

function startStaticServer(distDir) {
  const server = http.createServer((req, res) => {
    try {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
      const tryPaths = [];
      if (!rel) tryPaths.push('index.html');
      else {
        tryPaths.push(rel);
        if (rel.endsWith('/')) tryPaths.push(rel + 'index.html');
        else { tryPaths.push(rel + '.html'); tryPaths.push(rel + '/index.html'); }
      }
      for (const p of tryPaths) {
        const abs = path.resolve(distDir, p);
        if (!abs.startsWith(distDir)) continue;
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          res.writeHead(200, { 'content-type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
          fs.createReadStream(abs).pipe(res);
          return;
        }
      }
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end('{"ok":false,"error":"not_found_blur_gate"}');
    } catch (e) {
      res.writeHead(500); res.end(String(e));
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` }));
  });
}

function findChrome() {
  const cands = [
    args.chrome, process.env.CHROME_BIN, '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/usr/bin/chromium',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);
  for (const c of cands) if (fs.existsSync(String(c))) return String(c);
  for (const name of ['google-chrome-stable', 'google-chrome', 'chromium']) {
    try { execSync(`command -v ${name}`, { stdio: 'ignore' }); return name; } catch { /* next */ }
  }
  return 'chromium';
}

function quizPayload(count, thinkMs) {
  const questions = Array.from({ length: count }, (_, i) => ({
    qid: `e302-${i}`, category: 'general', difficulty: 'medium',
    q: `第${i + 1}题：地球上海洋面积最大的是哪一片海域？`, options: ['太平洋', '大西洋', '印度洋', '北冰洋'],
    correct_index: 0, explain: '太平洋是地球上面积最大的海洋。',
  }));
  return {
    ok: true,
    data: {
      duelId: `e302-duel-${Date.now()}`, category: 'general',
      bot: questions.map(() => ({ thinkMs, option: 0, correct: true, gained: 10, streak: 1 })),
      hint: { maxPerDuel: 2, cost: 20 }, questions, total: count,
    },
  };
}

class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(new Error('WS error: ' + (e.message || 'unknown'))));
    });
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.resolve(msg.result || {});
      } else if (msg.method) {
        for (const h of this.handlers) h(msg);
      }
    });
  }
  on(fn) { this.handlers.push(fn); }
  async send(method, params = {}, sessionId) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }
      }, 25000).unref();
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

async function launchChrome() {
  const bin = findChrome();
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-blur-chrome-'));
  const proc = spawn(bin, [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--no-first-run',
    '--no-default-browser-check', '--disable-background-networking', '--remote-debugging-port=0',
    `--user-data-dir=${userDir}`, 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let err = '';
    const t = setTimeout(() => reject(new Error('Chromium DevTools timeout\n' + err)), 20000);
    proc.stderr.on('data', (d) => {
      err += String(d);
      const m = err.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { clearTimeout(t); resolve(m[1]); }
    });
    proc.on('exit', (code) => { clearTimeout(t); reject(new Error(`Chromium exited early (${code})\n${err}`)); });
  });
  const cdp = new Cdp(wsUrl);
  await cdp.ready;
  return {
    cdp,
    close: async () => {
      try { cdp.close(); } catch {}
      try { proc.kill('SIGKILL'); } catch {}
      try { fs.rmSync(userDir, { recursive: true, force: true }); } catch {}
    },
  };
}

async function openPage(cdp, viewport) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext');
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Network.enable', {}, sessionId);
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true }, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: viewport.w, height: viewport.h, deviceScaleFactor: 1, mobile: viewport.w < 600,
  }, sessionId);
  await cdp.send('Emulation.setLocaleOverride', { locale: 'zh-CN' }).catch(() => {});
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: "try{Object.defineProperty(navigator,'language',{get:function(){return 'zh-CN'},configurable:true});}catch(e){}",
  }, sessionId);

  const consoleErrors = [];
  cdp.on((msg) => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === 'Runtime.exceptionThrown') consoleErrors.push(JSON.stringify(msg.params.exceptionDetails).slice(0, 240));
    if (msg.method === 'Fetch.requestPaused') {
      const { requestId } = msg.params;
      const url = msg.params.request.url || '';
      const post = msg.params.request.postData || '';
      const reply = (status, obj) => cdp.send('Fetch.fulfillRequest', {
        requestId, responseCode: status,
        responseHeaders: [{ name: 'content-type', value: 'application/json; charset=utf-8' }, { name: 'access-control-allow-origin', value: '*' }],
        body: Buffer.from(JSON.stringify(obj)).toString('base64'),
      }, sessionId).catch(() => {});
      if (MOCK_API && /\/api\/md\//.test(url)) {
        if (url.includes('/api/md/session')) { reply(200, { ok: true, data: { pid: 'e302-pid', token: 'e302-tok' } }); return; }
        if (url.includes('/api/md/duel/start')) { reply(200, quizPayload(12, 260)); return; }
        if (url.includes('/api/md/duel/reveal')) { reply(200, { ok: true, data: { correctIndex: 0, correct: true, gained: 10, botCorrect: true } }); return; }
        reply(200, { ok: true, data: {} });
        return;
      }
      void post;
      cdp.send('Fetch.continueRequest', { requestId }, sessionId).catch(() => {});
    }
  });
  if (MOCK_API) await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/md/*', requestStage: 'Request' }] }, sessionId);

  const evaluate = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails) throw new Error('Eval error: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result ? r.result.value : undefined;
  };
  return {
    sessionId, evaluate, consoleErrors,
    close: async () => { await cdp.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {}); },
  };
}

async function waitFor(evaluate, fnBody, timeoutMs, label) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await evaluate(fnBody).catch(() => false);
    if (v) return v;
    await SLEEP(100);
  }
  throw new Error('waitFor timeout (' + timeoutMs + 'ms): ' + label);
}

function buildPageMeasureSource() {
  return `(() => {
    const computeUnionAreaRatio = ${computeUnionAreaRatio.toString()};
    const parseCssColor = ${parseCssColor.toString()};
    const compositeOver = ${compositeOver.toString()};
    const relativeLuminance = ${relativeLuminance.toString()};
    const contrastRatio = ${contrastRatio.toString()};
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const isVisible = (el) => {
      if (!el || !el.getClientRects || !el.getClientRects().length) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const blurRects = [];
    const blurNodes = [];
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      if (!isVisible(el)) continue;
      const cs = getComputedStyle(el);
      const bf = cs.backdropFilter || cs.webkitBackdropFilter || 'none';
      if (bf && bf !== 'none') {
        const r = el.getBoundingClientRect();
        blurRects.push({ x: r.left, y: r.top, width: r.width, height: r.height });
        blurNodes.push((el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + String(el.className || '').split(/\\s+/).slice(0, 2).join('.')) + ':' + bf);
      }
    }
    const card = document.getElementById('battleCard');
    const cardCs = card ? getComputedStyle(card) : null;
    const effBgCache = new Map();
    function effectiveBg(el) {
      if (effBgCache.has(el)) return effBgCache.get(el);
      const chain = [];
      let cur = el;
      while (cur && cur.nodeType === 1) { chain.unshift(cur); cur = cur.parentElement; }
      let bg = [15, 19, 36, 1];
      for (const node of chain) {
        const c = parseCssColor(getComputedStyle(node).backgroundColor);
        if (c && c[3] > 0) bg = compositeOver(c, bg);
      }
      effBgCache.set(el, bg);
      return bg;
    }
    function effOpacity(el) {
      let o = 1, cur = el;
      while (cur && cur.nodeType === 1 && cur !== card) { o *= parseFloat(getComputedStyle(cur).opacity || '1'); cur = cur.parentElement; }
      return o;
    }
    let minContrast = Infinity;
    let minContrastInfo = null;
    const checkedTexts = [];
    if (card) {
      for (const el of Array.from(card.querySelectorAll('*'))) {
        if (!isVisible(el)) continue;
        if (el.closest('.hint-excluded, [disabled], .battle-hint[disabled]')) continue;
        const hasOwnText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
        if (!hasOwnText) continue;
        const cs = getComputedStyle(el);
        const fgRaw = parseCssColor(cs.color);
        if (!fgRaw) continue;
        const bg = effectiveBg(el);
        const op = effOpacity(el) * fgRaw[3];
        const fg = compositeOver([fgRaw[0], fgRaw[1], fgRaw[2], op], bg);
        const ratio = contrastRatio(fg.slice(0, 3), bg.slice(0, 3));
        checkedTexts.push({ tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 40), text: el.textContent.trim().slice(0, 20), ratio: Number(ratio.toFixed(2)) });
        if (ratio < minContrast) {
          minContrast = ratio;
          minContrastInfo = { tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 40), text: el.textContent.trim().slice(0, 24), color: cs.color, bg: bg.map((v) => Math.round(v)) };
        }
      }
    }
    return {
      viewport: { w: vw, h: vh },
      blurAreaRatio: Number(computeUnionAreaRatio(blurRects, vw, vh).toFixed(4)),
      blurNodes,
      card: card ? {
        backdropFilter: cardCs.backdropFilter || cardCs.webkitBackdropFilter || 'none',
        webkitBackdropFilter: cardCs.webkitBackdropFilter || 'none',
        backgroundColor: cardCs.backgroundColor,
        backgroundImage: cardCs.backgroundImage,
        borderTopWidth: cardCs.borderTopWidth,
        borderTopColor: cardCs.borderTopColor,
        boxShadow: cardCs.boxShadow.slice(0, 120),
      } : null,
      minContrast: Number((minContrast === Infinity ? 99 : minContrast).toFixed(2)),
      minContrastInfo,
      checkedTextCount: checkedTexts.length,
      sheetOpen: !!(document.getElementById('arenaMoreMenu') && !document.getElementById('arenaMoreMenu').hidden),
    };
  })()`;
}

async function clickSelector(cdp, sessionId, evaluate, selector) {
  const rect = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el || el.hidden) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!rect) throw new Error('Cannot click missing selector: ' + selector);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 }, sessionId);
}

async function runViewport(cdp, origin, viewport, label, screenshotDir) {
  const p = await openPage(cdp, viewport);
  const checks = [];
  const add = (name, ok, detail) => {
    checks.push({ group: label, name, ok: Boolean(ok), detail });
    console.log((ok ? 'PASS ' : 'FAIL ') + label + ' :: ' + name + (detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 420) : ''));
  };
  const measureSrc = buildPageMeasureSource();
  try {
    await cdp.send('Page.navigate', { url: `${origin}/train?mode=ai` }, p.sessionId);
    await waitFor(p.evaluate, `(() => {
      const opts = document.querySelectorAll('#battleOptions .battle-opt[data-idx]');
      const c = document.getElementById('battleCard');
      return opts.length >= 4 && c && !c.classList.contains('is-skeleton');
    })()`, 12000, label + ' 首题渲染');
    await SLEEP(350);

    // 挂载 longtask 观察（包括 buffered 历史记录用于基线扣除）
    await p.evaluate(`(() => {
      window.__e302LtSupported = false;
      window.__e302LtEntries = [];
      try {
        if (PerformanceObserver.supportedEntryTypes && PerformanceObserver.supportedEntryTypes.includes('longtask')) {
          window.__e302LtSupported = true;
          const po = new PerformanceObserver((list) => {
            for (const e of list.getEntries()) window.__e302LtEntries.push({ startTime: e.startTime, duration: e.duration });
          });
          po.observe({ type: 'longtask', buffered: true });
          window.__e302LtObserver = po;
        }
      } catch (e) { window.__e302LtSupported = false; }
      window.__e302LtBaselineCount = window.__e302LtEntries.length;
      return true;
    })()`);

    const steady = await p.evaluate(measureSrc);
    add('steady-blur-area<=20%', steady.blurAreaRatio <= MAX_BLUR_RATIO, { blurAreaRatio: steady.blurAreaRatio, blurNodes: steady.blurNodes, viewport: steady.viewport });
    add('battleCard-backdrop-none', steady.card && steady.card.backdropFilter === 'none', steady.card);
    add('battleCard-material-highlight', !!steady.card && (steady.card.backgroundColor === 'rgba(20, 25, 49, 0.95)' && steady.card.backgroundImage.includes('radial-gradient') || (steady.card.backgroundColor !== 'rgba(0, 0, 0, 0)' && steady.card.backgroundColor !== 'transparent' && (steady.card.backgroundImage.includes('gradient') || (steady.card.borderTopColor && steady.card.borderTopColor !== steady.card.backgroundColor) || (steady.card.boxShadow && steady.card.boxShadow !== 'none')))) && parseFloat(steady.card.borderTopWidth) >= 1, { bg: steady.card && steady.card.backgroundColor, bgImg: (steady.card && steady.card.backgroundImage || '').slice(0, 80), border: steady.card && steady.card.borderTopColor });
    add('battleCard-text-contrast>=4.5', steady.checkedTextCount > 0 && steady.minContrast >= MIN_CONTRAST, { checkedTextCount: steady.checkedTextCount, minContrast: steady.minContrast, minContrastInfo: steady.minContrastInfo });

    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, p.sessionId);
      fs.writeFileSync(path.join(screenshotDir, `blur-${label}-steady.png`), Buffer.from(shot.data, 'base64'));
    }

    // 打开 Bottom Sheet 期间 blur 面积仍 <=20%，且无多层全屏 blur
    await clickSelector(cdp, p.sessionId, p.evaluate, '#arenaMoreBtn');
    await waitFor(p.evaluate, `(() => { const m = document.getElementById('arenaMoreMenu'); return m && !m.hidden; })()`, 4000, label + ' Sheet 打开');
    await SLEEP(320);
    const duringSheet = await p.evaluate(measureSrc);
    add('sheet-open-blur-area<=20%', duringSheet.blurAreaRatio <= MAX_BLUR_RATIO, { blurAreaRatio: duringSheet.blurAreaRatio, blurNodes: duringSheet.blurNodes });

    // 连续 3 轮「切题（点击选项 -> 等待 #battleNext -> 点击下一题）+ 开关 Bottom Sheet」压测长任务
    const perfStartCount = await p.evaluate('window.__e302LtEntries.length');
    const perfT0 = await p.evaluate('performance.now()');
    let roundsDone = 0;
    for (let r = 0; r < 3; r++) {
      if (roundsDone < 3) {
        await p.evaluate(`(() => { const b = document.querySelector('#battleOptions .battle-opt:not([disabled])'); if (b) b.click(); return true; })()`);
        try {
          await waitFor(p.evaluate, `!!document.getElementById('battleNext')`, 15000, label + ` #battleNext round ${r}`);
          await p.evaluate(`(() => { const n = document.getElementById('battleNext'); if (n) n.click(); return true; })()`);
          await waitFor(p.evaluate, `(() => {
            const c = document.getElementById('battleCard');
            return c && !c.classList.contains('is-skeleton') && document.querySelectorAll('#battleOptions .battle-opt[data-idx]:not([disabled])').length >= 4 && !document.getElementById('battleNext');
          })()`, 8000, label + ` 下一题渲染 round ${r}`);
          roundsDone++;
        } catch (e) {
          checks.push({ group: label, name: `switch-round-${r}`, ok: false, detail: String(e && e.message || e) });
        }
      }
      // Esc 关闭当前打开的 Sheet，再开关一次
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, p.sessionId).catch(() => {});
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, p.sessionId).catch(() => {});
      await SLEEP(150);
      if (!(await p.evaluate(`!!(document.getElementById('arenaMoreMenu') && !document.getElementById('arenaMoreMenu').hidden)`))) {
        await p.evaluate(`(() => { const b = document.getElementById('arenaMoreBtn'); if (b) b.click(); return true; })()`);
        await SLEEP(150);
      }
      await p.evaluate(`(() => { const m = document.getElementById('arenaMoreMenu'); if (m && !m.hidden) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); } return true; })()`);
      await SLEEP(150);
    }
    await SLEEP(250);
    const ltAfter = await p.evaluate(`(() => ({ supported: window.__e302LtSupported, entries: window.__e302LtEntries.filter((e) => e.startTime >= ${perfT0}) }))()`);
    const longOver100 = ltAfter.entries.filter((e) => e.duration > 100);
    add('no-longtask->100ms', !ltAfter.supported || longOver100.length === 0, { supported: ltAfter.supported, roundsDone, newLongTasks: ltAfter.entries.length, over100ms: longOver100 });

    // 结束后卡片回到无 blur 常态
    const endState = await p.evaluate(measureSrc);
    add('end-steady-blur-area<=20%', endState.blurAreaRatio <= MAX_BLUR_RATIO && endState.card.backdropFilter === 'none', { ratio: endState.blurAreaRatio, cardBf: endState.card.backdropFilter });

    // 过滤掉浏览器 favicon / 第三方统计等非应用 JS 异常：此处记录原始异常供审查
    if (p.consoleErrors.length) {
      add('zero-page-js-exceptions', false, p.consoleErrors.slice(0, 3));
    } else {
      add('zero-page-js-exceptions', true, '0 runtime exceptions');
    }
  } catch (e) {
    add('run-exception', false, String(e && e.message || e));
  } finally {
    await p.close();
  }
  return checks;
}

async function main() {
  let staticSrv = null;
  const origin = BASE_URL || (staticSrv = await startStaticServer(path.resolve(ROOT, 'dist'))).origin;
  const chrome = await launchChrome();
  const screenshotDir = process.env.BLUR_SHOT_DIR || '';
  const allChecks = [];
  try {
    for (const vp of [{ w: 390, h: 844, label: 'mobile-390x844' }, { w: 1440, h: 900, label: 'desktop-1440x900' }]) {
      const c = await runViewport(chrome.cdp, origin, vp, vp.label, screenshotDir);
      allChecks.push(...c);
    }
  } finally {
    await chrome.close();
    if (staticSrv) staticSrv.server.close();
  }
  const failed = allChecks.filter((c) => !c.ok);
  const report = {
    gate: 'E3-02-blur-budget', origin, startedAt: new Date().toISOString(),
    pass: failed.length === 0, total: allChecks.length, failedCount: failed.length,
    budget: { maxBlurAreaRatio: MAX_BLUR_RATIO, minContrast: MIN_CONTRAST, maxLongTaskMs: 100 },
    results: allChecks,
  };
  fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2));
  console.log('BLUR_BUDGET_REPORT', OUT_PATH, JSON.stringify({ pass: report.pass, total: report.total, failedCount: report.failedCount }));
  process.exit(report.pass ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
