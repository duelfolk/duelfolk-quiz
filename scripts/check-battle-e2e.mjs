#!/usr/bin/env node
/**
 * E1-02 真实浏览器门禁：/battle 空态与入口收敛（Node >=22 内置 WebSocket + Chromium CDP）。
 *
 * 用法：
 *   node scripts/check-battle-e2e.mjs                                  # 本地静态预览 dist
 *   node scripts/check-battle-e2e.mjs --base-url=https://www.recallduel.com  # 线上生产裸 URL 验证
 *
 * 对 /api/md/* 做确定性拦截响应（题库 bundle 走真实 quiz-data.v9.js 解析管线），
 * i18n 字典、页面 bundle、CSS 均走真实静态文件。不修改线上数据。
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)(?:=(.*))?$/);
  return m ? [m[1], m[2] === undefined ? true : m[2]] : null;
}).filter(Boolean));

const SLEEP = (ms) => new Promise((r) => setTimeout(r, ms));
const RESULTS = [];
function report(name, ok, detail) {
  RESULTS.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} :: ${typeof detail === 'string' ? detail.slice(0, 500) : JSON.stringify(detail)?.slice(0, 500)}`);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.wav': 'audio/wav', '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
};

async function startStaticServer(distDir) {
  const server = http.createServer((req, res) => {
    try {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
      const tryPaths = [];
      if (!rel) tryPaths.push('index.html');
      else if (rel.endsWith('/')) tryPaths.push(rel + 'index.html');
      else tryPaths.push(rel, rel + '.html', rel + '/index.html');
      for (const p of tryPaths) {
        const abs = path.resolve(distDir, p);
        if (!abs.startsWith(distDir)) continue;
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          res.writeHead(200, { 'content-type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
          fs.createReadStream(abs).pipe(res);
          return;
        }
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
    } catch (e) {
      res.writeHead(500); res.end(String(e));
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

function findChrome() {
  const cands = [
    args.chrome,
    process.env.CHROME_BIN,
    process.env.CHROMIUM_PATH,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const c of cands) if (fs.existsSync(String(c))) return String(c);
  return 'chromium';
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
  const userDir = fs.mkdtempSync('/tmp/battle-e2e-chrome-');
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
  return { cdp, close: async () => { try { cdp.close(); } catch {} proc.kill('SIGKILL'); try { fs.rmSync(userDir, { recursive: true, force: true }); } catch {} } };
}

async function openIsolatedPage(cdp, { locale = 'zh-CN', viewport = { w: 390, h: 844 } } = {}) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext');
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Network.enable', {}, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: viewport.w, height: viewport.h, deviceScaleFactor: 2, mobile: true }, sessionId);
  const locSafe = JSON.stringify(locale);
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try{Object.defineProperty(navigator,'language',{get:function(){return ${locSafe}},configurable:true});Object.defineProperty(navigator,'languages',{get:function(){return [${locSafe},'en']},configurable:true});}catch(e){}`,
  }, sessionId);

  cdp.on((msg) => {
    if (msg.sessionId !== sessionId || msg.method !== 'Fetch.requestPaused') return;
    const { requestId } = msg.params;
    const url = msg.params.request.url || '';
    const reply = (status, obj) => cdp.send('Fetch.fulfillRequest', {
      requestId, responseCode: status,
      responseHeaders: [{ name: 'content-type', value: 'application/json; charset=utf-8' }, { name: 'access-control-allow-origin', value: '*' }],
      body: Buffer.from(JSON.stringify(obj)).toString('base64'),
    }, sessionId).catch(() => {});
    if (/\/api\/md\//.test(url)) {
      if (url.includes('/api/md/quiz/bundle')) {
        const u = new URL(url);
        const cat = u.searchParams.get('category') || 'general';
        const lang = u.searchParams.get('lang') || 'en';
        const questions = Array.from({ length: 60 }, (_, i) => ({
          qid: `bt-${cat}-${i}`, category: cat, difficulty: 1,
          q: `第${i + 1}题：${cat} 测试问题（${lang}）？`,
          options: ['选项甲', '选项乙', '选项丙', '选项丁'],
          correct_index: 0, explain: '解析',
        }));
        reply(200, { ok: true, data: { total: 100, questions } });
        return;
      }
      if (url.includes('/api/md/session')) { reply(200, { ok: true, data: { pid: 'bt-pid', token: 'bt-tok' } }); return; }
      reply(200, { ok: true, data: {} });
      return;
    }
    cdp.send('Fetch.continueRequest', { requestId }, sessionId).catch(() => {});
  });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/md/*', requestStage: 'Request' }] }, sessionId);

  const evaluate = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails) throw new Error('Eval error: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result ? r.result.value : undefined;
  };
  return {
    sessionId, evaluate, net: { sessionId },
    close: async () => {
      try { await cdp.send('Target.closeTarget', { targetId }); } catch {}
      try { await cdp.send('Target.disposeBrowserContext', { browserContextId }); } catch {}
    },
  };
}

async function waitFor(fn, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { const v = await fn(); if (v) return v; } catch { /* ignore */ }
    await SLEEP(80);
  }
  throw new Error('timeout waiting: ' + label);
}

const VISIBLE_CTA_EXPR = `(() => {
  const el = document.getElementById('bd-empty-lobby');
  if (!el) return null;
  const sec = document.getElementById('bd-empty');
  if (!sec || sec.hidden) return null;
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  if (cs.display === 'none' || cs.visibility === 'hidden' || r.width <= 0 || r.height <= 0) return null;
  return { href: el.getAttribute('href'), text: (el.textContent || '').trim(), w: r.width, h: r.height };
})()`;

const ACTIVE_SPINNER_EXPR = `Array.from(document.querySelectorAll('.bd-spinner, [class*="spinner"], [class*="loading-spin"]')).filter((el) => {
  if (el.closest('[hidden]')) return false;
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  const anims = (cs.animationName || 'none') !== 'none' && (cs.animationPlayState || 'running') === 'running';
  return anims;
}).length`;

async function runEmptyEntry(origin) {
  const chrome = await launchChrome();
  try {
    for (const pathName of ['/battle', '/battle.html']) {
      const p = await openIsolatedPage(chrome.cdp, { locale: 'zh-CN', viewport: { w: 390, h: 844 } });
      try {
        const t0 = Date.now();
        await chrome.cdp.send('Page.navigate', { url: `${origin}${pathName}` }, p.sessionId);
        const found = await waitFor(() => p.evaluate(VISIBLE_CTA_EXPR), 5000, `${pathName} 可见主 CTA`);
        const ctaMs = Date.now() - t0;
        const info = await p.evaluate(`({
          spinners: ${ACTIVE_SPINNER_EXPR},
          loadingHidden: document.getElementById('bd-loading')?.hidden,
          emptyBg: getComputedStyle(document.getElementById('bd-empty')).backgroundColor,
          title: (document.getElementById('bd-empty-title')?.textContent || '').trim(),
          themeInsideMeta: Boolean(document.querySelector('.bd-meta > .md-theme')),
          strayBodyTheme: Array.from(document.body.children).filter((n) => n.classList && n.classList.contains('md-theme')).length,
        })`);
        const errs = [];
        if (ctaMs > 5000) errs.push(`主 CTA 出现耗时 ${ctaMs}ms > 5000ms`);
        if (info.spinners > 0) errs.push(`仍有 ${info.spinners} 个活动旋转动画 loading 指示器`);
        if (!info.loadingHidden) errs.push('#bd-loading 未隐藏');
        if (info.strayBodyTheme > 0) errs.push('body 首层仍被塞入游离主题按钮');

        // 点击主 CTA 到达知识对战大厅
        await p.evaluate(`document.getElementById('bd-empty-lobby').click()`);
        await waitFor(() => p.evaluate(`location.pathname.includes('/games/knowledge-duel/lobby')`), 8000, '点击主 CTA 跳转大厅');
        const landed = await p.evaluate(`location.pathname`);
        if (!landed.startsWith('/games/knowledge-duel/lobby')) errs.push('未到达大厅: ' + landed);
        report(`empty-cta:${pathName}`, errs.length === 0, errs.length ? { errs, ctaMs, info } : { ctaMs, landed, ...info });
      } catch (e) {
        report(`empty-cta:${pathName}`, false, e.message);
      } finally { await p.close(); }
    }

    // 无效房号 ?room=ZZZZZZ → 错误空态 → 返回大厅链接点击到达大厅
    {
      const p = await openIsolatedPage(chrome.cdp, { locale: 'zh-CN', viewport: { w: 390, h: 844 } });
      try {
        const t0 = Date.now();
        await chrome.cdp.send('Page.navigate', { url: `${origin}/battle?room=ZZZZZZ` }, p.sessionId);
        await waitFor(() => p.evaluate(VISIBLE_CTA_EXPR), 5000, '?room= 错误空态主 CTA');
        const ctaMs = Date.now() - t0;
        const spinners = await p.evaluate(ACTIVE_SPINNER_EXPR);
        const desc = await p.evaluate(`(document.getElementById('bd-empty-desc')?.textContent || '') + ' | ' + (document.getElementById('bd-empty-title')?.textContent || '')`);
        await p.evaluate(`document.getElementById('bd-empty-lobby').click()`);
        await waitFor(() => p.evaluate(`location.pathname.startsWith('/games/knowledge-duel/lobby')`), 8000, '错误空态返回大厅');
        const landed = await p.evaluate(`location.pathname`);
        const ok = ctaMs < 5000 && spinners === 0 && landed.startsWith('/games/knowledge-duel/lobby');
        report('empty-room-param:/battle?room=ZZZZZZ', ok, { ctaMs, spinners, desc: desc.slice(0, 80), landed });
      } catch (e) {
        report('empty-room-param:/battle?room=ZZZZZZ', false, e.message);
      } finally { await p.close(); }
    }

    // 历史有效课堂邀请链接（?c=ABC123&tid=1）仍进入课堂流程（跳过代号弹窗后出首题）
    {
      const p = await openIsolatedPage(chrome.cdp, { locale: 'zh-CN', viewport: { w: 390, h: 844 } });
      try {
        await chrome.cdp.send('Page.navigate', { url: `${origin}/battle?c=ABC123&tid=1` }, p.sessionId);
        await SLEEP(1200);
        await p.evaluate(`(() => { const s = document.getElementById('mdclsSkip'); if (s) s.click(); return true; })()`);
        await waitFor(() => p.evaluate(`(() => {
          const st = document.getElementById('bd-stage');
          return st && !st.hidden && document.querySelectorAll('#bd-options button, #bd-options .bd-opt, #bd-options > *').length >= 4;
        })()`), 10000, '有效 ?c= 课堂链接进入答题舞台');
        const state = await p.evaluate(`({
          code: document.getElementById('bd-code')?.textContent,
          q: (document.getElementById('bd-question')?.textContent || '').slice(0, 40),
          emptyHidden: document.getElementById('bd-empty')?.hidden,
        })`);
        report('classroom-link:/battle?c=ABC123&tid=1', state.emptyHidden === true && state.code === 'ABC123', state);
      } catch (e) {
        report('classroom-link:/battle?c=ABC123&tid=1', false, e.message);
      } finally { await p.close(); }
    }

    // 全站渲染后 DOM 无指向 /battle.html 且无房号参数的 <a>
    {
      const p = await openIsolatedPage(chrome.cdp, { locale: 'zh-CN', viewport: { w: 390, h: 844 } });
      try {
        const pages = ['/', '/games/knowledge-duel/lobby/', '/train?mode=ai', '/daily/', '/quiz/', '/how-to-play/', '/battle'];
        const bad = [];
        for (const pg of pages) {
          await chrome.cdp.send('Page.navigate', { url: `${origin}${pg}` }, p.sessionId);
          await SLEEP(2200);
          const links = await p.evaluate(`Array.from(document.querySelectorAll('a[href]')).map((a) => a.getAttribute('href') || '')`);
          for (const h of links) {
            try {
              const u = new URL(h, origin);
              if (u.origin !== new URL(origin).origin) continue;
              if (u.pathname === '/battle.html' && !u.searchParams.get('c') && !u.searchParams.get('room')) {
                bad.push({ page: pg, href: h });
              }
            } catch { /* ignore */ }
          }
        }
        report('site-dom:no-roomless-battle-html-links', bad.length === 0, bad.length ? bad : { pagesChecked: pages.length });
      } catch (e) {
        report('site-dom:no-roomless-battle-html-links', false, e.message);
      } finally { await p.close(); }
    }
  } finally { await chrome.close(); }
}

async function runRedirects(origin, isRemote) {
  // 决策 1 甲 / 4 乙：RecallDuel 撤除 /j/* 302 与 7 条记忆游戏 301；
  // 站内只保留 /how-to-play/、/membership/、/play/、/games/knowledge-duel/、/en/* 等规范收敛，绝不 301 裸 /battle。
  const redirectsSrc = fs.readFileSync(path.join(ROOT, 'public/_redirects'), 'utf8');
  const noLegacy = !/^\s*\/j\/\*/m.test(redirectsSrc)
    && !/^\s*\/games\/(?:color-recall|daily-challenge|emoji-ghost|number-recall|sequence-memory|chimp-test|word-recall)\*/m.test(redirectsSrc)
    && !/^\s*\/how-to-play\/memory-match/m.test(redirectsSrc);
  if (!isRemote) {
    report('redirects:no /j/* or memory-game 301 and no bare-battle 301', noLegacy && !/^\s*\/battle\s+\S+\s+301/m.test(redirectsSrc), { noLegacy });
    return;
  }
  try {
    const res = await fetch(`${origin}/j/ABC123`, { redirect: 'manual' });
    const ok = res.status === 404;
    report('redirects:live /j/ABC123 returns 404 (no /j/* 302)', ok, { status: res.status });
  } catch (e) {
    report('redirects:live /j/ABC123 returns 302 → /train?room=', false, e.message);
  }
}

async function main() {
  const distDir = path.join(ROOT, 'dist');
  let origin = args['base-url'] ? String(args['base-url']).replace(/\/$/, '') : '';
  let srv = null;
  const isRemote = Boolean(origin);
  if (!origin) {
    if (!fs.existsSync(path.join(distDir, 'index.html'))) throw new Error('缺少 dist/index.html，请先 pnpm build，或传 --base-url=...');
    srv = await startStaticServer(distDir);
    origin = srv.origin;
    console.log('[battle-e2e] static origin =', origin);
  }
  try {
    await runEmptyEntry(origin);
    await runRedirects(origin, isRemote);
  } finally {
    if (srv) srv.server.close();
  }
  const failed = RESULTS.filter((r) => !r.ok);
  console.log(`\n[battle-e2e] ${RESULTS.length - failed.length}/${RESULTS.length} passed`);
  if (failed.length) { console.log('FAILED_CASES ' + failed.map((f) => f.name).join(', ')); process.exit(1); }
  console.log('ALL_BATTLE_E2E_GREEN');
  setTimeout(() => process.exit(0), 50);
}

main().catch((e) => { console.error('[battle-e2e] fatal:', e); process.exit(1); });
