#!/usr/bin/env node
/**
 * Arena 冷启动浏览器 E2E 门禁（E0-03：MD / BD 共享参数与报告契约；零第三方依赖，Node >=22 内置 WebSocket）。
 *
 * 覆盖三组能力（可用 --only=... 选择）：
 *   - lang-cold-start（MD 内置）：Memory /train 冷启动语言一致性（zh/ja/es/fr/de）+ 字典延迟 3s + CTA 语言
 *   - cls-train（MD 内置）      ：Memory /train 390×844 / 360×640 CLS≤0.05 与同构骨架高度差≤4px
 *   - cold-start-gate（共享）   ：全新临时 user-data-dir + Network.setCacheDisabled(true)
 *                                 + navigator.language 覆盖 zh-CN / ja-JP（URL 不带 ?lang=）冷加载对局页
 *                                 （MD /train?mode=ai；BD /games/chess/?mode=ai 与 /games/gomoku/?mode=ai）
 *                                 断言：navigator.language 覆盖生效、i18n 语言与题面/状态文案语言特征一致、
 *                                 CLS（layout-shift 忽略 hadRecentInput）<= --cls-max（默认 0.1）、
 *                                 核心可见按钮 getBoundingClientRect 宽高达 >= --min-target（默认 44）。
 *
 * 用法：
 *   node scripts/check-arena-e2e.mjs                                    # 默认跑本站全部组，写 ./e2e-report.json
 *   node scripts/check-arena-e2e.mjs --only=cold-start-gate             # 只跑共享冷启动门禁
 *   node scripts/check-arena-e2e.mjs --only=lang-cold-start             # E1-01 兼容用法（MD）
 *   node scripts/check-arena-e2e.mjs --base-url=http://127.0.0.1:4173   # 对已有 preview 跑
 *   node scripts/check-arena-e2e.mjs --only=cold-start-gate --inject-cls-stub  # 负向自证：200ms 插入 200px 块使 CLS>0.1 失败
 *
 * 参数：
 *   --base-url <url>     目标预览 origin（或环境变量 PREVIEW_BASE_URL）；不传则内置静态服务 dist 并监听动态空闲端口（避免 4173 端口冲突）
 *   --dist-dir <dir>     dist 目录（默认 <repo>/dist）
 *   --only <list>        逗号分隔组名
 *   --cls-max <n>        cold-start-gate CLS 阈值，默认 0.1
 *   --min-target <px>    核心热区最小宽/高，默认 44
 *   --chrome <path>      浏览器路径（或 CHROME_BIN 环境变量；自动探测 google-chrome-stable/google-chrome/chromium/Edge）
 *   --out <path>         报告输出路径（默认 process.cwd()/e2e-report.json，或 E2E_REPORT_OUT）
 *   --inject-cls-stub    负向测试桩：首题上屏后延迟 200ms 插入 200px 高题目块，验证 CLS 阈值门禁必红（CI 默认不传）
 *
 * CI 离线可跑：MD 对 /api/md/session、/api/md/duel/start、/api/md/quiz/bundle 做确定性拦截响应，
 * 请求本身的真实 URL / POST body 语言参数全部经 CDP 记录并作为断言依据；i18n 字典 JSON 走真实静态文件。
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runTouchTargetsCli } from './touch-targets-core.mjs';
import { runFontScaleLandscapeCli } from './font-scale-landscape-core.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IS_MD = fs.existsSync(path.join(ROOT, 'public/train.html')) && fs.existsSync(path.join(ROOT, 'src/train/main.ts'));
const SITE = IS_MD ? 'md' : 'bd';

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)(?:=(.*))?$/);
  return m ? [m[1], m[2] === undefined ? true : m[2]] : null;
}).filter(Boolean));

const ONLY = args.only ? String(args.only).split(',').map((s) => s.trim()).filter(Boolean) : null;
const CLS_MAX = Number(args['cls-max'] || 0.1);
const CLS_TRAIN_MAX = Number(args['cls-train-max'] || 0.05);
const MIN_TARGET = Number(args['min-target'] || 44);
const TARGET_EPS = 0.5;
const OUT_PATH = path.resolve(process.cwd(), String(args.out || process.env.E2E_REPORT_OUT || 'e2e-report.json'));
const INJECT_CLS_STUB = Boolean(args['inject-cls-stub']);
const SLEEP = (ms) => new Promise((r) => setTimeout(r, ms));
const STARTED_AT = new Date().toISOString();
const T0 = Date.now();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.gif': 'image/gif',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wav': 'audio/wav', '.mp3': 'audio/mpeg',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
};

function startStaticServer(distDir) {
  const server = http.createServer((req, res) => {
    try {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      let rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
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
          const ext = path.extname(abs).toLowerCase();
          res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-store' });
          fs.createReadStream(abs).pipe(res);
          return;
        }
      }
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end('{"ok":false,"error":"not_found_static_gate"}');
    } catch (e) {
      res.writeHead(500); res.end(String(e));
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function findChrome() {
  const cands = [
    args.chrome,
    process.env.CHROME_BIN,
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const c of cands) if (fs.existsSync(String(c))) return String(c);
  for (const name of ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge']) {
    try { execSync(`command -v ${name}`, { stdio: 'ignore' }); return name; } catch { /* next */ }
  }
  return 'chromium';
}

const L10N_Q = {
  zh: { q: (n) => `第${n}题：地球上海洋面积最大的是哪一片海域？`, opts: ['太平洋', '大西洋', '印度洋', '北冰洋'] },
  ja: { q: (n) => `第${n}問：地球上で最も広い海はどれですか？`, opts: ['太平洋', '大西洋', 'インド洋', '北極海'] },
  es: { q: (n) => `Pregunta ${n}: ¿Cuál es el océano más extenso del planeta Tierra?`, opts: ['Océano Pacífico', 'Océano Atlántico', 'Océano Índico', 'Océano Ártico'] },
  fr: { q: (n) => `Question ${n} : quel est le plus vaste océan de la planète ?`, opts: ['Océan Pacifique', 'Océan Atlantique', 'Océan Indien', 'Océan Arctique'] },
  de: { q: (n) => `Frage ${n}: Welcher Ozean ist der größte Ozean auf der Erde?`, opts: ['Pazifischer Ozean', 'Atlantischer Ozean', 'Indischer Ozean', 'Nördlicher Eismeer'] },
  en: { q: (n) => `Question ${n}: Which ocean is the largest on planet Earth?`, opts: ['Pacific Ocean', 'Atlantic Ocean', 'Indian Ocean', 'Arctic Ocean'] },
};

function quizPayload(lang, count, thinkMs) {
  const L = L10N_Q[lang] || L10N_Q.en;
  const questions = Array.from({ length: count }, (_, i) => ({
    qid: `e2e-${lang}-${i}`, category: 'general', difficulty: 'medium',
    q: L.q(i + 1), options: L.opts.slice(), correct_index: 0, explain: L.q(i + 1),
  }));
  return {
    ok: true,
    data: {
      duelId: `e2e-duel-${lang}-${Date.now()}`, category: 'general',
      bot: questions.map(() => ({ thinkMs, option: 0, correct: true, gained: 10, streak: 1 })),
      hint: { maxPerDuel: 2, cost: 20 },
      questions, total: count,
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
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-e2e-chrome-'));
  const proc = spawn(bin, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--remote-debugging-port=0', `--user-data-dir=${userDir}`, 'about:blank',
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
    cdp, bin, userDir,
    close: async () => {
      try { cdp.close(); } catch {}
      try { proc.kill('SIGKILL'); } catch {}
      try { fs.rmSync(userDir, { recursive: true, force: true }); } catch {}
    },
  };
}

async function openIsolatedPage(cdp, { locale = 'en-US', viewport = { w: 390, h: 844 }, dictDelayMs = 0, mockApi = true }) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext');
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Network.enable', {}, sessionId);
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true }, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: viewport.w, height: viewport.h, deviceScaleFactor: 2, mobile: true }, sessionId);
  await cdp.send('Emulation.setLocaleOverride', { locale }).catch(() => {});
  const locSafe = JSON.stringify(locale);
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try{Object.defineProperty(navigator,'language',{get:function(){return ${locSafe}},configurable:true});Object.defineProperty(navigator,'languages',{get:function(){return [${locSafe},'en']},configurable:true});}catch(e){}`,
  }, sessionId);

  const net = { quiz: [], all: [], firstRealAt: 0 };
  let delayBudget = dictDelayMs > 0 ? 1 : 0;
  cdp.on((msg) => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === 'Network.requestWillBeSent') {
      const u = msg.params.request.url || '';
      net.all.push(u);
      if (u.includes('/api/md/quiz/bundle')) {
        try { net.quiz.push({ kind: 'bundle', lang: new URL(u).searchParams.get('lang'), url: u, t: Date.now() }); } catch {}
      }
    } else if (msg.method === 'Fetch.requestPaused') {
      const { requestId } = msg.params;
      const url = msg.params.request.url || '';
      const method = msg.params.request.method || 'GET';
      const post = msg.params.request.postData || '';
      const reply = (status, obj) => cdp.send('Fetch.fulfillRequest', {
        requestId, responseCode: status,
        responseHeaders: [{ name: 'content-type', value: 'application/json; charset=utf-8' }, { name: 'access-control-allow-origin', value: '*' }],
        body: Buffer.from(JSON.stringify(obj)).toString('base64'),
      }, sessionId).catch(() => {});
      if (/\/api\/md\//.test(url) && mockApi) {
        if (url.includes('/api/md/session')) { reply(200, { ok: true, data: { pid: 'e2e-pid', token: 'e2e-tok' } }); return; }
        if (url.includes('/api/md/duel/start')) {
          let body = {}; try { body = JSON.parse(post || '{}'); } catch {}
          const lang = String(body.lang || 'en');
          net.quiz.push({ kind: 'duel-start', lang, url, t: Date.now() });
          reply(200, quizPayload(lang, 12, 20000));
          return;
        }
        if (url.includes('/api/md/quiz/bundle')) {
          const lang = new URL(url).searchParams.get('lang') || 'en';
          reply(200, { ok: true, data: { total: 100, questions: quizPayload(lang, 100, 20000).data.questions } });
          return;
        }
        reply(200, { ok: true, data: {} });
        return;
      }
      if (delayBudget > 0 && /\/i18n\/zh(?:-CN)?\.json/.test(url)) {
        delayBudget--;
        SLEEP(dictDelayMs).then(() => cdp.send('Fetch.continueRequest', { requestId }, sessionId).catch(() => {}));
        return;
      }
      cdp.send('Fetch.continueRequest', { requestId }, sessionId).catch(() => {});
    }
  });
  const patterns = [];
  if (mockApi) patterns.push({ urlPattern: '*/api/md/*', requestStage: 'Request' });
  if (dictDelayMs > 0) patterns.push({ urlPattern: '*/i18n/*.json*', requestStage: 'Request' });
  if (patterns.length) await cdp.send('Fetch.enable', { patterns }, sessionId);

  const evaluate = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails) throw new Error('Eval error: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result ? r.result.value : undefined;
  };
  const close = async () => {
    await cdp.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
  };
  return { sessionId, evaluate, net, close };
}

async function waitFor(evaluate, fnBody, timeoutMs, label) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await evaluate(fnBody).catch(() => false);
    if (v) return v;
    await SLEEP(80);
  }
  throw new Error('waitFor timeout (' + timeoutMs + 'ms): ' + label);
}

const RESULTS = [];
function report(group, name, ok, detail) {
  RESULTS.push({ group, name, ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)) : ''));
}

async function runLangColdStart(origin) {
  const chrome = await launchChrome();
  const cases = [
    { locale: 'zh-CN', lang: 'zh', re: /[一-龯]/, marker: '第' },
    { locale: 'ja', lang: 'ja', re: /[぀-ヿ]/, marker: '問' },
    { locale: 'es', lang: 'es', re: /[áéíóúñ¿]/i, marker: '¿' },
    { locale: 'fr', lang: 'fr', re: /le plus vaste océan/i, marker: 'Question' },
    { locale: 'de', lang: 'de', re: /[äöüß]|Welcher Ozean/i, marker: 'Welcher Ozean' },
  ];
  try {
    for (const c of cases) {
      const p = await openIsolatedPage(chrome.cdp, { locale: c.locale, viewport: { w: 390, h: 844 }, mockApi: true });
      try {
        await chrome.cdp.send('Page.navigate', { url: `${origin}/train?mode=ai` }, p.sessionId);
        await waitFor(p.evaluate, `(() => {
          const q = document.getElementById('battleQuestion');
          const opts = document.querySelectorAll('#battleOptions .battle-opt[data-idx]');
          return opts.length >= 4 && q && q.textContent.trim().length > 3 && !document.getElementById('battleCard').classList.contains('is-skeleton');
        })()`, 9000, `首题渲染 ${c.lang}`);
        const snap = await p.evaluate(`(() => ({
          text: (document.getElementById('battleQuestion').textContent || '').trim(),
          uiLang: window.i18n && window.i18n.getLang ? window.i18n.getLang() : '',
          htmlLang: document.documentElement.lang || '',
          navLang: navigator.language,
        }))()`);
        const errs = [];
        if (!c.re.test(snap.text) || !snap.text.includes(c.marker)) errs.push(`题面语言与 navigator.language 不一致或缺目标语言特征: navigator.language=${snap.navLang} 期望=${c.lang} 题面="${snap.text.slice(0, 60)}"`);
        if (/Which ocean is the largest|Which continent is the largest/.test(snap.text)) errs.push('题面回落英文: ' + snap.text.slice(0, 60));
        if (snap.uiLang !== c.lang) errs.push(`UI i18n 语言=${snap.uiLang} 期望=${c.lang}`);
        if (String(snap.htmlLang).toLowerCase().slice(0, 2) !== c.lang) errs.push(`<html lang>=${snap.htmlLang} 期望前缀=${c.lang}`);
        const badNet = p.net.quiz.filter((q) => q.lang !== c.lang);
        if (badNet.length) errs.push('出现非目标语言题目请求: ' + JSON.stringify(badNet.map((b) => b.kind + ':' + b.lang)));
        if (!p.net.quiz.length) errs.push('未捕获任何题目接口请求');
        report('lang-cold-start', `lang-cold-start:${c.locale}(/train?mode=ai 无 ?lang=)`, errs.length === 0, errs.length ? errs.join(' | ') : { firstText: snap.text.slice(0, 32), quizLangs: [...new Set(p.net.quiz.map((q) => q.lang))] });
      } finally { await p.close(); }
    }

    // 字典 3 秒延迟：前 2 秒不得出现英文题面，字典到达后渲染中文题
    try {
      const p = await openIsolatedPage(chrome.cdp, { locale: 'zh-CN', viewport: { w: 390, h: 844 }, dictDelayMs: 3000, mockApi: true });
      try {
        const t0 = Date.now();
        await chrome.cdp.send('Page.navigate', { url: `${origin}/train?mode=ai` }, p.sessionId);
        const waitMs = Math.max(0, 2000 - (Date.now() - t0));
        await SLEEP(waitMs);
        const at2s = await p.evaluate(`(() => ({
          text: (document.getElementById('battleQuestion')?.textContent || '').trim(),
          realOpts: document.querySelectorAll('#battleOptions .battle-opt[data-idx]').length,
          hasEnglish: /Which ocean|Which continent|Question \\d/i.test(document.getElementById('battleQuestion')?.textContent || ''),
        }))()`);
        await waitFor(p.evaluate, `(() => {
          const q = document.getElementById('battleQuestion');
          return document.querySelectorAll('#battleOptions .battle-opt[data-idx]').length >= 4 && q && q.textContent.includes('第');
        })()`, 9000, '字典 3s 延迟后中文题渲染');
        await waitFor(p.evaluate, `(() => document.documentElement.getAttribute('data-i18n-ready') === 'true' && window.i18n && window.i18n.getLang && window.i18n.getLang() === 'zh')()`, 9000, '3s 延迟字典真正就绪');
        await waitFor(p.evaluate, `(() => {
          const q = document.getElementById('battleQuestion');
          return document.querySelectorAll('#battleOptions .battle-opt[data-idx]').length >= 4 && q && /[一-龯]/.test(q.textContent || '') && !document.getElementById('battleCard').classList.contains('is-skeleton');
        })()`, 9000, '字典就绪后中文题渲染');
        const after = await p.evaluate(`({ text: document.getElementById('battleQuestion').textContent.trim(), uiLang: window.i18n?.getLang?.() || '', ready: document.documentElement.getAttribute('data-i18n-ready') })`);
        const errs = [];
        if (at2s.hasEnglish) errs.push('前 2 秒渲染了英文题面: ' + JSON.stringify(at2s));
        if (!/[一-龯]/.test(after.text) || after.uiLang !== 'zh' || after.ready !== 'true') errs.push('字典就绪后未渲染中文: ' + JSON.stringify(after));
        const badNet = p.net.quiz.filter((q) => q.lang !== 'zh');
        if (badNet.length) errs.push('延迟场景存在非 zh 拉题: ' + JSON.stringify(badNet.map((b) => b.lang)));
        report('lang-cold-start', 'lang-cold-start:i18n-dict-delay-3s(前2s零英文→后中文)', errs.length === 0, errs.length ? errs.join(' | ') : { at2sText: at2s.text.slice(0, 20) || '(骨架无文字)', afterText: after.text.slice(0, 24) });
      } finally { await p.close(); }
    } catch (e) {
      report('lang-cold-start', 'lang-cold-start:i18n-dict-delay-3s(前2s零英文→后中文)', false, 'exception: ' + (e && e.message ? e.message : String(e)));
    }

    // CTA 语言保持：大厅 #kbAiBtn href 带 lang=zh 或 /zh/ 前缀；/zh/train 路径语言首题中文
    {
      const p = await openIsolatedPage(chrome.cdp, { locale: 'zh-CN', viewport: { w: 390, h: 844 }, mockApi: true });
      try {
        await chrome.cdp.send('Page.navigate', { url: `${origin}/games/knowledge-duel/lobby/?lang=zh` }, p.sessionId);
        await waitFor(p.evaluate, `(() => {
          const a = document.getElementById('kbAiBtn');
          if (!a) return false;
          const h = a.getAttribute('href') || '';
          return h.includes('lang=zh') || h.startsWith('/zh/');
        })()`, 8000, '大厅 AI CTA href 携带中文语言');
        const href = await p.evaluate(`document.getElementById('kbAiBtn').getAttribute('href')`);
        await chrome.cdp.send('Page.navigate', { url: `${origin}/zh/train?mode=ai` }, p.sessionId);
        await waitFor(p.evaluate, `(() => document.querySelectorAll('#battleOptions .battle-opt[data-idx]').length >= 4 && (document.getElementById('battleQuestion')?.textContent || '').includes('第'))()`, 9000, '/zh/train 首题中文');
        report('lang-cold-start', 'lang-cold-start:cta-lang(大厅 CTA + /zh/train)', true, { ctaHref: href });
      } catch (e) {
        report('lang-cold-start', 'lang-cold-start:cta-lang(大厅 CTA + /zh/train)', false, e.message);
      } finally { await p.close(); }
    }
  } finally { await chrome.close(); }
}

async function runClsTrain(origin) {
  const chrome = await launchChrome();
  const clsScript = `
    window.__cls = { value: 0, entries: [], cardShifts: 0, skelCardH: 0, realCardH: 0, cardTopS: null, cardTopMaxDelta: 0 };
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (e.hadRecentInput) continue;
          window.__cls.value += e.value;
          const srcs = (e.sources || []).map((s) => ({ id: (s.node && s.node.id) || '', tag: (s.node && s.node.tagName) || '', cls: String((s.node && s.node.className) || '').slice(0, 60) }));
          if (srcs.some((s) => s.id === 'battleCard')) window.__cls.cardShifts++;
          if (window.__cls.entries.length < 20) window.__cls.entries.push({ t: Math.round(e.startTime), v: Number(e.value.toFixed(5)), srcs });
        }
      }).observe({ type: 'layout-shift', buffered: true });
    } catch (e) {}
    (function loop() {
      try {
        const card = document.getElementById('battleCard');
        const stage = document.getElementById('battleStage');
        if (card && stage && getComputedStyle(stage).display !== 'none') {
          const r = card.getBoundingClientRect();
          if (r.height > 0) {
            if (window.__cls.cardTopS === null) window.__cls.cardTopS = r.top;
            else window.__cls.cardTopMaxDelta = Math.max(window.__cls.cardTopMaxDelta, Math.abs(r.top - window.__cls.cardTopS));
            const real = document.querySelectorAll('#battleOptions .battle-opt[data-idx]').length >= 4 && !card.classList.contains('is-skeleton');
            if (real) { if (!window.__cls.realCardH) window.__cls.realCardH = r.height; }
            else window.__cls.skelCardH = r.height;
          }
        }
      } catch (e) {}
      requestAnimationFrame(loop);
    })();
  `;
  try {
    for (const vp of [{ w: 390, h: 844 }, { w: 360, h: 640 }]) {
      const p = await openIsolatedPage(chrome.cdp, { locale: 'zh-CN', viewport: vp, mockApi: true });
      try {
        await chrome.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: clsScript }, p.sessionId);
        const t0 = Date.now();
        await chrome.cdp.send('Page.navigate', { url: `${origin}/train?mode=ai` }, p.sessionId);
        await waitFor(p.evaluate, `(() => document.querySelectorAll('#battleOptions .battle-opt[data-idx]').length >= 4 && !document.getElementById('battleCard').classList.contains('is-skeleton'))()`, 8000, '首题可交互');
        const interactiveAtMs = Date.now() - t0;
        const remain = Math.max(0, 8000 - (Date.now() - t0));
        await SLEEP(remain);
        const m = await p.evaluate(`Object.assign({}, window.__cls, { htmlLang: document.documentElement.lang, qText: (document.getElementById('battleQuestion')?.textContent || '').slice(0, 24) })`);
        const diff = Math.abs((m.skelCardH || 0) - (m.realCardH || 0));
        const errs = [];
        if (!(m.value <= CLS_TRAIN_MAX)) errs.push(`CLS=${m.value.toFixed(4)} > ${CLS_TRAIN_MAX}`);
        if (!(m.realCardH > 0 && m.skelCardH > 0)) errs.push(`骨架/实卡高度采样缺失 skel=${m.skelCardH} real=${m.realCardH}`);
        else if (diff > 4) errs.push(`骨架与实卡高度差=${diff.toFixed(2)}px > 4px`);
        if (m.cardShifts > 0) errs.push(`layout-shift 来源含 #battleCard ${m.cardShifts} 次`);
        report('cls-train', `cls-train:${vp.w}x${vp.h}(无 ?lang= 中文冷启动)`, errs.length === 0, errs.length
          ? { errs, cls: Number(m.value.toFixed(5)), skelH: m.skelCardH, realH: m.realCardH, cardShifts: m.cardShifts, entries: m.entries }
          : { cls: Number(m.value.toFixed(5)), skelH: m.skelCardH, realH: m.realCardH, diff: Number(diff.toFixed(2)), cardShifts: m.cardShifts, interactiveAtMs });
      } finally { await p.close(); }
    }
  } finally { await chrome.close(); }
}

// ──────────────────────────────────────────────────────────────────────────
// E0-03 共享 cold-start-gate：每用例独立全新浏览器 + 全新临时 user-data-dir + 禁用缓存
// ──────────────────────────────────────────────────────────────────────────

function makeColdProbeScript() {
  return `
    window.__cls = { value: 0, entries: [] };
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (e.hadRecentInput) continue;
          window.__cls.value += e.value;
          if (window.__cls.entries.length < 20) {
            window.__cls.entries.push({ t: Math.round(e.startTime), v: Number(e.value.toFixed(5)) });
          }
        }
      }).observe({ type: 'layout-shift', buffered: true });
    } catch (e) {}
    window.__e2eStubInserted = false;
  `;
}

async function injectClsStub(p, anchorSel) {
  // 验收②测试桩：首屏就绪后由驱动侧下发——双 rAF 确保已越过首帧绘制，再延迟 200ms 插入 200px 高流内块。
  // 关闭浏览器 scroll anchoring 自动补偿，避免负向位移在合成帧间被滚动锚定抵消。
  const info = await p.evaluate(`(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await new Promise((r) => setTimeout(r, 200));
    const anchor = document.querySelector(${JSON.stringify(anchorSel)});
    if (!anchor || !anchor.parentElement) return { inserted: false, reason: 'anchor not found: ${anchorSel}' };
    const st = document.createElement('style');
    st.setAttribute('data-e2e-cls-stub-style', '1');
    st.textContent = '*, *::before, *::after { overflow-anchor: none !important; }';
    document.head.appendChild(st);
    const topBefore = anchor.getBoundingClientRect().top;
    const d = document.createElement('div');
    d.setAttribute('data-e2e-cls-stub', '1');
    d.style.cssText = 'height:200px;min-height:200px;flex:0 0 200px;display:block;width:100%;background:rgba(255,80,80,0.08);pointer-events:none;';
    anchor.parentElement.insertBefore(d, anchor);
    const topAfter = anchor.getBoundingClientRect().top;
    window.__e2eStubInserted = true;
    window.__e2eStubAnchor = anchor;
    window.__e2eStubInfo = { inserted: true, anchor: ${JSON.stringify(anchorSel)}, topBefore: Number(topBefore.toFixed(1)), topAfter: Number(topAfter.toFixed(1)), deltaTop: Number((topAfter - topBefore).toFixed(1)) };
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return window.__e2eStubInfo;
  })()`);
  if (!info || !info.inserted) throw new Error('CLS 测试桩插入失败: ' + JSON.stringify(info));
  return info;
}

function detectTextLang(t) {
  if (!t) return 'empty';
  if (/[぀-ヿ]/.test(t)) return 'ja';
  if (/[一-龯]/.test(t)) return 'zh';
  if (/[A-Za-z]/.test(t)) return 'en';
  return 'other';
}

function checkHotspots(items, minTarget, viewportH, requiredSels, minTotal) {
  const errs = [];
  const rects = items || [];
  for (const sel of requiredSels) {
    if (!rects.some((r) => r.sel === sel)) errs.push(`核心热区未渲染或不可见: ${sel}`);
  }
  if (rects.length < minTotal) errs.push(`可见核心按钮数量不足: ${rects.length} < ${minTotal}`);
  for (const r of rects) {
    if (!(r.w >= minTarget - TARGET_EPS && r.h >= minTarget - TARGET_EPS)) {
      errs.push(`热区小于 ${minTarget}x${minTarget}: ${r.sel} ${r.w}x${r.h} text="${(r.text || '').slice(0, 14)}"`);
    }
  }
  return errs;
}

const RECT_HELPERS_SRC = `
  function rectOf(el) {
    const b = el.getBoundingClientRect();
    return { w: Number(b.width.toFixed(1)), h: Number(b.height.toFixed(1)), top: Number(b.top.toFixed(1)), bottom: Number(b.bottom.toFixed(1)), text: (el.textContent || '').trim().slice(0, 30) };
  }
  function isVis(el) {
    const st = getComputedStyle(el);
    const b = el.getBoundingClientRect();
    return !el.hidden && st.display !== 'none' && st.visibility !== 'hidden' && b.width > 0 && b.height > 0;
  }
  function collectRects(sels) {
    const out = [];
    for (const s of sels) {
      for (const el of document.querySelectorAll(s)) {
        if (!isVis(el)) continue;
        out.push(Object.assign({ sel: el.getAttribute('data-dock-id') ? '[data-dock-id=' + el.getAttribute('data-dock-id') + ']' : s }, rectOf(el)));
      }
    }
    return out;
  }
`;

async function runColdGateCaseMd(origin, locale, lang, vp) {
  const chrome = await launchChrome();
  const name = `cold-start-gate:md /train?mode=ai locale=${locale} ${vp.w}x${vp.h} (无?lang=)`;
  const p = await openIsolatedPage(chrome.cdp, { locale, viewport: vp, mockApi: true });
  try {
    await chrome.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: makeColdProbeScript() }, p.sessionId);
    const url = `${origin}/train?mode=ai`;
    await chrome.cdp.send('Page.navigate', { url }, p.sessionId);
    await waitFor(p.evaluate, `(() => {
      const q = document.getElementById('battleQuestion');
      return document.querySelectorAll('#battleOptions .battle-opt[data-idx]').length >= 4
        && q && (q.textContent || '').trim().length > 3
        && !document.getElementById('battleCard').classList.contains('is-skeleton');
    })()`, 10000, `MD 首题可交互 ${locale}`);
    if (INJECT_CLS_STUB) await injectClsStub(p, '#battleCard');
    // 首题渲染后再观察 3s 吸收迟到的字体/字典/骨架切换位移
    await SLEEP(3000);
    const m = await p.evaluate(`(() => {
      ${RECT_HELPERS_SRC}
      const q = document.getElementById('battleQuestion');
      const rects = collectRects(['.battle-back', '#arenaSfxBtn', '#arenaMoreBtn', '.battle-opt[data-idx]']);
      return {
        navLang: navigator.language,
        uiLang: window.i18n && window.i18n.getLang ? window.i18n.getLang() : '',
        htmlLang: document.documentElement.lang || '',
        hasLangParam: new URLSearchParams(location.search).has('lang'),
        pathname: location.pathname,
        qText: q ? (q.textContent || '').trim() : '',
        cls: window.__cls ? window.__cls.value : -1,
        clsEntries: window.__cls ? window.__cls.entries : [],
        rects,
        stubInserted: !!window.__e2eStubInserted,
        stubInfo: window.__e2eStubInfo || null,
      };
    })()`);
    const errs = [];
    if (m.hasLangParam || m.pathname !== '/train') errs.push(`URL 携带了语言参数或路径非 /train: ${m.pathname} hasLangParam=${m.hasLangParam}`);
    if (m.navLang !== locale) errs.push(`navigator.language 覆盖未生效: ${m.navLang} != ${locale}`);
    if (m.uiLang !== lang) errs.push(`i18n.getLang()=${m.uiLang} != ${lang}`);
    if (!String(m.htmlLang).toLowerCase().startsWith(lang)) errs.push(`<html lang>=${m.htmlLang} 前缀!= ${lang}`);
    const textLang = detectTextLang(m.qText);
    const langReOk = lang === 'zh' ? /[一-龯]/.test(m.qText) : /[぀-ヿ]/.test(m.qText);
    if (!langReOk || textLang !== lang) {
      errs.push(`题面语言与 navigator.language 不一致: navigator.language=${m.navLang}(期望 ${lang})，题面检测语言=${textLang}，题面="${m.qText.slice(0, 56)}"`);
    }
    if (/Which ocean|Which continent|Question \d+:/i.test(m.qText) && lang !== 'en') errs.push('题面回落英文: ' + m.qText.slice(0, 50));
    const badNet = p.net.quiz.filter((q) => q.lang !== lang);
    if (badNet.length) errs.push('题目接口请求语言非目标语言: ' + JSON.stringify(badNet.map((b) => b.lang)));
    if (!(m.cls <= CLS_MAX)) errs.push(`CLS=${m.cls.toFixed(5)} > 阈值 ${CLS_MAX}`);
    if (INJECT_CLS_STUB && !m.stubInserted) errs.push('测试桩未插入（负向自证环境异常）');
    errs.push(...checkHotspots(m.rects, MIN_TARGET, vp.h, ['.battle-back', '#arenaSfxBtn', '#arenaMoreBtn'], 7));

    report('cold-start-gate', name, errs.length === 0, errs.length ? { errs, cls: Number(m.cls.toFixed(5)), qText: m.qText.slice(0, 40), entries: m.clsEntries, rects: m.rects.map((r) => `${r.sel}:${r.w}x${r.h}`) } : {
      navLang: m.navLang, uiLang: m.uiLang, qText: m.qText.slice(0, 24), cls: Number(m.cls.toFixed(5)), clsMax: CLS_MAX, minTarget: MIN_TARGET, hotspotCount: m.rects.length, ...(m.stubInfo ? { stubInfo: m.stubInfo } : {}), userDataDirFresh: true, cacheDisabled: true,
    });
  } catch (e) {
    report('cold-start-gate', name, false, 'exception: ' + (e && e.message ? e.message : String(e)));
  } finally {
    await p.close();
    await chrome.close();
  }
}

async function runColdGateCaseBd(origin, game, locale, lang, vp) {
  const chrome = await launchChrome();
  const route = `/games/${game}/?mode=ai`;
  const turnSel = game === 'chess' ? '#ch-turn' : '#go-turn';
  const modeSel = game === 'chess' ? '#ch-mode-v' : '#go-mode-v';
  const matchSel = game === 'chess' ? '#ch-match' : '#go-match';
  const name = `cold-start-gate:bd ${route} locale=${locale} ${vp.w}x${vp.h} (无?lang=)`;
  const p = await openIsolatedPage(chrome.cdp, { locale, viewport: vp, mockApi: false });
  try {
    await chrome.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: makeColdProbeScript() }, p.sessionId);
    await chrome.cdp.send('Page.navigate', { url: `${origin}${route}` }, p.sessionId);
    await waitFor(p.evaluate, `(() => {
      const ms = document.querySelector('${matchSel}');
      const hud = document.querySelector('.arena-hud');
      const pill = document.querySelector('.arena-hud-status-text');
      const dockVis = Array.from(document.querySelectorAll('.arena-dock-btn')).filter((b) => !b.hidden && getComputedStyle(b).display !== 'none' && b.getBoundingClientRect().width > 0);
      return document.documentElement.getAttribute('data-i18n-ready') === 'true'
        && ms && !ms.hidden && hud && !hud.hidden && pill && (pill.textContent || '').trim().length > 0 && dockVis.length >= 3
        && document.querySelector('#bd-board') && document.querySelector('#bd-board').children.length > 0;
    })()`, 12000, `BD ${game} 对局就绪 ${locale}`);
    if (INJECT_CLS_STUB) {
      // 等待 T5 沉浸外壳入场 opacity/transform 过渡彻底结束并稳定绘制后再注入（否则透明期位移不计 layout-shift）
      await SLEEP(2000);
      await injectClsStub(p, matchSel);
    }
    await SLEEP(3200);
    const m = await p.evaluate(`(() => {
      ${RECT_HELPERS_SRC}
      const turnEl = document.querySelector('${turnSel}');
      const modeEl = document.querySelector('${modeSel}');
      const pillEl = document.querySelector('.arena-hud-status-text');
      return {
        navLang: navigator.language,
        i18nLang: window.i18n && window.i18n.getLang ? window.i18n.getLang() : '',
        htmlLang: document.documentElement.lang || '',
        hasLangParam: new URLSearchParams(location.search).has('lang'),
        turnText: turnEl ? (turnEl.textContent || '').trim() : '',
        modeText: modeEl ? (modeEl.textContent || '').trim() : '',
        pillText: pillEl ? (pillEl.textContent || '').trim() : '',
        boardChildren: document.querySelector('#bd-board') ? document.querySelector('#bd-board').children.length : 0,
        cls: window.__cls ? window.__cls.value : -1,
        clsEntries: window.__cls ? window.__cls.entries : [],
        rects: collectRects(['.arena-hud-back', '.arena-hud-more', '.arena-dock-btn']),
        stubInserted: !!window.__e2eStubInserted,
        stubInfo: window.__e2eStubInfo ? Object.assign({}, window.__e2eStubInfo, { anchorTopFinal: window.__e2eStubAnchor ? Number(window.__e2eStubAnchor.getBoundingClientRect().top.toFixed(1)) : null }) : null,
      };
    })()`);
    const errs = [];
    if (m.hasLangParam) errs.push('URL 不应携带 ?lang=');
    if (m.navLang !== locale) errs.push(`navigator.language 覆盖未生效: ${m.navLang} != ${locale}`);
    if (m.i18nLang !== lang) errs.push(`window.i18n.getLang()=${m.i18nLang} != ${lang}`);
    if (!String(m.htmlLang).toLowerCase().startsWith(lang)) errs.push(`<html lang>=${m.htmlLang} 前缀!= ${lang}`);
    const turnOk = lang === 'zh' ? /[一-龯]/.test(m.turnText) : /[぀-ヿ]/.test(m.turnText);
    const pillOk = lang === 'zh' ? /[一-龯]/.test(m.pillText) : /[぀-ヿ]/.test(m.pillText);
    if (!turnOk || !pillOk || /You\s*·|vs engine/i.test(m.turnText + ' ' + m.pillText)) {
      errs.push(`对局状态语言与 navigator.language=${m.navLang} 不一致: turn="${m.turnText}" pill="${m.pillText}"`);
    }
    const modePrefix = lang === 'zh' ? '对战' : '対戦';
    if (!m.modeText.includes(modePrefix) || /^vs engine/i.test(m.modeText)) {
      errs.push(`模式行语言与 navigator.language=${m.navLang} 不一致（缺 "${modePrefix}"）: mode="${m.modeText}"`);
    }
    if (!(m.boardChildren > 0)) errs.push('棋盘未渲染子节点');
    if (!(m.cls <= CLS_MAX)) errs.push(`CLS=${m.cls.toFixed(5)} > 阈值 ${CLS_MAX}`);
    if (INJECT_CLS_STUB && !m.stubInserted) errs.push('测试桩未插入（负向自证环境异常）');
    errs.push(...checkHotspots(m.rects, MIN_TARGET, vp.h, ['.arena-hud-back', '.arena-hud-more'], 6));

    report('cold-start-gate', name, errs.length === 0, errs.length ? { errs, cls: Number(m.cls.toFixed(5)), turn: m.turnText, mode: m.modeText, entries: m.clsEntries, stubInfo: m.stubInfo, rects: m.rects.map((r) => `${r.sel}:${r.w}x${r.h}`) } : {
      navLang: m.navLang, i18nLang: m.i18nLang, turn: m.turnText, mode: m.modeText, cls: Number(m.cls.toFixed(5)), clsMax: CLS_MAX, minTarget: MIN_TARGET, hotspotCount: m.rects.length, ...(m.stubInfo ? { stubInfo: m.stubInfo } : {}), userDataDirFresh: true, cacheDisabled: true,
    });
  } catch (e) {
    report('cold-start-gate', name, false, 'exception: ' + (e && e.message ? e.message : String(e)));
  } finally {
    await p.close();
    await chrome.close();
  }
}

async function runColdStartGate(origin) {
  if (IS_MD) {
    for (const locale of ['zh-CN', 'ja-JP']) {
      const lang = locale.slice(0, 2);
      for (const vp of [{ w: 390, h: 844 }, { w: 360, h: 640 }]) {
        await runColdGateCaseMd(origin, locale, lang, vp);
      }
    }
  } else {
    for (const game of ['chess', 'gomoku']) {
      for (const locale of ['zh-CN', 'ja-JP']) {
        const lang = locale.slice(0, 2);
        for (const vp of [{ w: 390, h: 844 }, { w: 360, h: 640 }]) {
          await runColdGateCaseBd(origin, game, locale, lang, vp);
        }
      }
    }
  }
}

function writeReport(origin, fatal) {
  const failed = RESULTS.filter((r) => !r.ok);
  const payload = {
    schemaVersion: 1,
    card: 'E0-03',
    site: SITE,
    generatedAt: new Date().toISOString(),
    startedAt: STARTED_AT,
    durationMs: Date.now() - T0,
    baseUrl: origin || null,
    only: ONLY || (IS_MD ? ['lang-cold-start', 'cls-train', 'cold-start-gate'] : ['cold-start-gate']),
    injectClsStub: INJECT_CLS_STUB,
    thresholds: { clsMax: CLS_MAX, clsTrainMax: CLS_TRAIN_MAX, minTarget: MIN_TARGET },
    browser: findChrome(),
    pass: failed.length === 0 && !fatal,
    total: RESULTS.length,
    passed: RESULTS.length - failed.length,
    failedCount: failed.length,
    results: RESULTS,
    ...(fatal ? { fatal } : {}),
  };
  try {
    fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
    fs.writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    console.log('[arena-e2e] report written:', OUT_PATH);
  } catch (e) {
    console.error('[arena-e2e] failed to write report:', e && e.message ? e.message : e);
  }
}

async function main() {
  const distDir = args['dist-dir'] ? path.resolve(String(args['dist-dir'])) : path.join(ROOT, 'dist');
  let origin = args['base-url'] ? String(args['base-url']).replace(/\/$/, '') : (process.env.PREVIEW_BASE_URL ? String(process.env.PREVIEW_BASE_URL).replace(/\/$/, '') : '');
  let srv = null;
  let fatal = '';
  try {
    if (!origin) {
      if (!fs.existsSync(path.join(distDir, 'index.html'))) throw new Error(`缺少 ${path.join(distDir, 'index.html')}，请先 pnpm build，或传 --base-url=...`);
      srv = await startStaticServer(distDir);
      origin = srv.origin;
      console.log(`[arena-e2e] site=${SITE} static dist origin = ${origin} (动态空闲端口, cache-control=no-store)`);
    }
    const groups = ONLY || (IS_MD ? ['lang-cold-start', 'cls-train', 'cold-start-gate'] : ['cold-start-gate']);
    if (IS_MD && groups.includes('lang-cold-start')) await runLangColdStart(origin);
    if (IS_MD && groups.includes('cls-train')) await runClsTrain(origin);
    if (groups.includes('cold-start-gate')) await runColdStartGate(origin);
    const unknown = groups.filter((g) => !['lang-cold-start', 'cls-train', 'cold-start-gate'].includes(g) || (!IS_MD && g !== 'cold-start-gate'));
    if (unknown.length) throw new Error('未知或不适用本站的 --only 组名: ' + unknown.join(','));
  } catch (e) {
    fatal = e && e.stack ? e.stack : String(e);
    console.error('[arena-e2e] fatal:', e);
  } finally {
    if (srv) srv.server.close();
  }
  writeReport(origin, fatal);
  const failed = RESULTS.filter((r) => !r.ok);
  console.log(`\n[arena-e2e] ${RESULTS.length - failed.length}/${RESULTS.length} passed`);
  if (fatal || failed.length) {
    if (failed.length) console.log('FAILED_CASES ' + failed.map((f) => f.name).join(', '));
    process.exit(1);
  }
  console.log('ALL_ARENA_E2E_GREEN');
  process.exit(0);
}

if (args['suite'] === 'font-scale-landscape') {
  runFontScaleLandscapeCli({
    defaultSite: SITE,
    defaultDistDir: path.join(ROOT, 'dist'),
  }).then((code) => process.exit(code)).catch((e) => { console.error('[font-scale-landscape] fatal:', e); process.exit(1); });
} else if (args['check-touch-targets']) {
  runTouchTargetsCli({
    defaultSite: SITE,
    defaultDistDir: path.join(ROOT, 'dist'),
  }).then((code) => process.exit(code)).catch((e) => { console.error('[touch-targets] fatal:', e); process.exit(1); });
} else {
  main();
}
