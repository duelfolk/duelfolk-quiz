/* E8-05：kdaily 六语副标题镜像 + /start 计时锚点顺序保证 + 交卷错误精准分流（注册于 test:behavior） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';
import { loadDailyBundle, dailyJsdomeHtml } from './helpers/daily-bundle.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LANGS = ['en', 'zh', 'ja', 'es', 'fr', 'de'];
const DICTS = Object.fromEntries(LANGS.map((l) => [l, JSON.parse(fs.readFileSync(path.join(ROOT, `public/i18n/${l}.json`), 'utf8'))]));

const tsCode = fs.readFileSync(path.join(ROOT, 'src/pages/daily-today.ts'), 'utf8');
const stripped = stripTypeScriptTypes(tsCode, { mode: 'strip' });
const M = await import('data:text/javascript;base64,' + Buffer.from(stripped, 'utf8').toString('base64'));

const OLD_SUB_PHRASES = {
  zh: ['全世界', '同一套题'],
  en: ['Everyone in the world', 'same set today'],
  ja: ['世界中の全員', '同じ問題セットに挑みます'],
  es: ['Todo el mundo recibe', 'mismo set hoy'],
  fr: ['Tout le monde reçoit', 'même série aujourd'],
  de: ['Alle auf der Welt', 'dasselbe Set'],
};

const QUESTIONS = Array.from({ length: 10 }, (_, i) => ({
  qid: `q${i + 1}`, cat: 'science', q: `Q${i + 1}?`,
  options: ['A', 'B', 'C', 'D'], answer: 0, explain: `e${i + 1}`,
}));
const SUBMIT_OK = {
  ok: true,
  data: {
    score: 88, correct: 8, ms: 12000,
    marks: QUESTIONS.map((_, i) => ({ pick: 0, answer: 0, ok: i < 8, explain: 'e' })),
    streak: 2, players: 4, rank: 2, coins: 10, top: [], replayed: false,
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000, step = 15) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await sleep(step); }
  return false;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('E8-05 KD_SUB_COPY 与六语 JSON daily.sub 逐字一致，静态 kdSub 同步且去除“全世界同题”旧文案', () => {
  const tpl = fs.readFileSync(path.join(ROOT, 'daily/index.html'), 'utf8');
  const m = tpl.match(/<p[^>]*id="kdSub"[^>]*>([^<]*)<\/p>/);
  assert.ok(m, 'daily/index.html 存在 #kdSub 静态段落');
  assert.equal(m[1], DICTS.en.daily.sub, '静态 kdSub 与英文 daily.sub 逐字一致');
  assert.match(m[0], /class="kd-sub" id="kdSub" data-i18n-static="daily\.sub"/, '保留 kdSub class/id/data-i18n-static 防 CLS');

  for (const lang of LANGS) {
    assert.equal(M.KD_SUB_COPY[lang], DICTS[lang].daily.sub, `${lang} KD_SUB_COPY 与词典逐字一致`);
    for (const phrase of OLD_SUB_PHRASES[lang]) {
      assert.ok(!DICTS[lang].daily.sub.includes(phrase), `${lang} daily.sub 不含旧表述 ${phrase}`);
      assert.ok(!M.KD_SUB_COPY[lang].includes(phrase), `${lang} 镜像不含旧表述 ${phrase}`);
    }
  }
});

test('E8-05 六语 daily 命名空间含 wall_clock_mismatch / invalid_ms 且 key 集合完全对齐，dictVersion=95 全站一致', () => {
  const enDailyKeys = Object.keys(DICTS.en.daily).sort();
  for (const lang of LANGS) {
    const d = DICTS[lang].daily;
    for (const key of ['wall_clock_mismatch', 'invalid_ms']) {
      assert.equal(typeof d[key], 'string', `${lang} daily.${key} 存在`);
      assert.ok(d[key].trim().length > 5, `${lang} daily.${key} 非空`);
      assert.notEqual(d[key], 'daily.' + key, `${lang} daily.${key} 不是裸 key`);
      if (lang !== 'en') assert.notEqual(d[key], DICTS.en.daily[key], `${lang} daily.${key} 非英文照抄`);
    }
    assert.deepEqual(Object.keys(d).sort(), enDailyKeys, `${lang} daily key 集合与 en 完全一致`);
  }
  assert.equal(fs.readFileSync(path.join(ROOT, 'public/i18n/VERSION'), 'utf8').trim(), '95');

  const htmlVersions = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', '.git', 'dist'].includes(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.html')) {
        const src = fs.readFileSync(p, 'utf8');
        for (const hit of src.matchAll(/dictVersion\s*:\s*(\d+)/g)) htmlVersions.push({ p, v: Number(hit[1]) });
      }
    }
  })(ROOT);
  assert.ok(htmlVersions.length >= 16, '扫描到全站 HTML dictVersion（Wave2 清理后 16 个存活 HTML）');
  assert.deepEqual([...new Set(htmlVersions.map((x) => x.v))], [95], '全部源码 HTML dictVersion 均为 95');
});

test('E8-05 纯函数：requestDailyStart 吞掉网络/同步异常返回 null，不阻塞开局', async () => {
  const calls = [];
  const ok = await M.requestDailyStart((method, url, body) => { calls.push({ method, url, body }); return Promise.resolve({ startedAt: 123 }); }, 'ja');
  assert.equal(ok.startedAt, 123);
  assert.deepEqual(calls, [{ method: 'POST', url: '/api/md/kdaily/start', body: { lang: 'ja' } }]);
  assert.equal(await M.requestDailyStart(() => Promise.reject(new Error('offline')), 'en'), null);
  assert.equal(await M.requestDailyStart(() => { throw new Error('sync throw'); }, 'en'), null);
});

test('E8-05 纯函数：submitDailyWithStart 严格在 /start 完成后 submit；首次 /start 失败先补调成功再 submit', async () => {
  // 正常 startRun 场景：S.startPromise 记录真实 start 调用，submit 排在其后
  const gate2 = deferred();
  const order2 = [];
  const api2 = (method, url, body) => {
    if (url.endsWith('/start')) { order2.push('start:' + body.lang); return gate2.promise; }
    order2.push('submit:' + body.lang);
    return Promise.resolve(SUBMIT_OK.data);
  };
  const s2 = M.requestDailyStart(api2, 'en');
  const f2 = M.submitDailyWithStart(api2, 'en', [{ qid: 'q1', ms: 100 }], s2);
  await sleep(20);
  assert.deepEqual(order2, ['start:en'], 'start 挂起时 submit 未发出');
  gate2.resolve({ ok: true, startedAt: 99 });
  await f2;
  assert.deepEqual(order2, ['start:en', 'submit:en'], '调用顺序 start → submit');

  // 首次 start 失败（startPromise resolve null）→ finish 内补调一次 start 并等其完成再 submit
  const gateRetry = deferred();
  let startAttempt = 0;
  const order3 = [];
  const api3 = (method, url) => {
    if (url.endsWith('/start')) {
      startAttempt++;
      order3.push('start#' + startAttempt);
      return startAttempt === 1 ? Promise.reject(new Error('start network fail')) : gateRetry.promise;
    }
    order3.push('submit');
    return Promise.resolve(SUBMIT_OK.data);
  };
  const firstStart3 = M.requestDailyStart(api3, 'fr');
  const f3 = M.submitDailyWithStart(api3, 'fr', [{ qid: 'q1' }], firstStart3);
  await sleep(20);
  assert.deepEqual(order3, ['start#1', 'start#2'], '首次 start 失败时补调 start#2 且仍在等其完成，未发 submit');
  gateRetry.resolve({ startedAt: 77 });
  await f3;
  assert.deepEqual(order3, ['start#1', 'start#2', 'submit'], '补调 start 成功后才 submit');
  assert.equal(startAttempt, 2, '补调只发生一次');
});

test('E8-05 JSDOM 真实 bundle：开局即发 /start，慢 /start 未完成时 finish 等其落库后再 /submit', { timeout: 20000 }, async () => {
  const BUNDLE = loadDailyBundle();
  const events = [];
  let startResolve;
  const startGate = new Promise((r) => { startResolve = r; });
  setTimeout(() => startResolve({ ok: true, data: { ok: true, date: '2026-12-28', lang: 'zh', startedAt: Date.now() - 1000 } }), 350);

  const dom = new JSDOM(dailyJsdomeHtml(BUNDLE), {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://www.recallduel.com/daily/?lang=zh',
    virtualConsole: new VirtualConsole(),
    beforeParse(window) {
      window.scrollTo = () => {};
      window.fetch = async (url) => {
        const u = String(url);
        if (u.includes('/api/md/session')) return { ok: true, status: 200, json: async () => ({ ok: true, data: { pid: 'p', token: 't' } }) };
        if (u.includes('/api/md/kdaily/today')) return { ok: true, status: 200, json: async () => ({ ok: true, data: { date: '2026-12-28', questions: QUESTIONS, windowMs: 15000, streak: 0, players: 1, top: [] } }) };
        if (u.includes('/api/md/kdaily/start')) {
          events.push('start:send');
          const data = await startGate;
          events.push('start:resolved');
          return { ok: true, status: 200, json: async () => data };
        }
        if (u.includes('/api/md/kdaily/submit')) {
          events.push('submit:send');
          return { ok: true, status: 200, json: async () => SUBMIT_OK };
        }
        throw new Error('unexpected ' + u);
      };
      const realST = window.setTimeout.bind(window);
      window.setTimeout = (fn, ms, ...a) => realST(fn, ms >= 200 ? 5 : ms, ...a);
    },
  });
  const doc = dom.window.document;
  try {
    assert.ok(await until(() => doc.getElementById('kdDate').textContent === '2026-12-28'));
    doc.getElementById('kdStart').click();
    assert.ok(await until(() => events.includes('start:send')), 'startRun 同步发起 /start');
    for (let i = 0; i < 10; i++) {
      assert.ok(await until(() => !doc.getElementById('viewPlay').hidden && doc.getElementById('kdIdx').textContent === String(i + 1) && doc.getElementById('kdOpts').children.length === 4));
      doc.getElementById('kdOpts').children[0].click();
    }
    assert.ok(await until(() => events.includes('submit:send'), 4000));
    assert.ok(events.indexOf('start:send') < events.indexOf('start:resolved') && events.indexOf('start:resolved') < events.indexOf('submit:send'),
      '顺序严格为 start:send → start:resolved → submit:send，实际 ' + events.join(','));
    assert.ok(await until(() => doc.getElementById('kdScore').textContent === '88'));
    assert.equal(doc.defaultView.localStorage.getItem('md_kdaily_draft'), null, '成功后草稿已清');
  } finally {
    dom.window.close();
  }
});

async function runErrorScenario({ lang, onStart, onSubmit }) {
  const BUNDLE = loadDailyBundle();
  const calls = [];
  const jsdomErrors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => jsdomErrors.push(e.message));
  const dom = new JSDOM(dailyJsdomeHtml(BUNDLE), {
    runScripts: 'dangerously', pretendToBeVisual: true, url: `https://www.recallduel.com/daily/?lang=${lang}`,
    virtualConsole: vc,
    beforeParse(window) {
      window.scrollTo = () => {};
      window.t = (key, vars, lg, fb) => {
        const l = lg || lang;
        const short = key.startsWith('daily.') ? key.slice(6) : key;
        const v = DICTS[l] && DICTS[l].daily ? DICTS[l].daily[short] : undefined;
        return typeof v === 'string' ? v : (fb || key);
      };
      window.fetch = async (url, opt = {}) => {
        const u = String(url);
        const method = opt.method || 'GET';
        const body = opt.body ? JSON.parse(opt.body) : null;
        if (u.includes('/api/md/session')) return { ok: true, status: 200, json: async () => ({ ok: true, data: { pid: 'p', token: 't' } }) };
        if (u.includes('/api/md/kdaily/today')) return { ok: true, status: 200, json: async () => ({ ok: true, data: { date: '2026-12-28', questions: QUESTIONS, windowMs: 15000, streak: 1, players: 3, top: [] } }) };
        if (u.includes('/api/md/kdaily/start')) {
          const n = calls.filter((c) => c.kind === 'start').length + 1;
          calls.push({ kind: 'start', n, method, body });
          const r = await onStart(n);
          if (r instanceof Error) throw r;
          return { ok: r.ok !== false, status: r.ok === false ? 400 : 200, json: async () => r };
        }
        if (u.includes('/api/md/kdaily/submit')) {
          const n = calls.filter((c) => c.kind === 'submit').length + 1;
          calls.push({ kind: 'submit', n, method, body });
          const r = await onSubmit(n);
          if (r instanceof Error) throw r;
          return { ok: r.ok !== false, status: r.ok === false ? 400 : 200, json: async () => r };
        }
        throw new Error('unexpected fetch ' + u);
      };
      const realST = window.setTimeout.bind(window);
      window.setTimeout = (fn, ms, ...a) => realST(fn, ms >= 200 ? 5 : ms, ...a);
    },
  });
  const w = dom.window;
  const doc = w.document;
  const $ = (id) => doc.getElementById(id);
  assert.ok(await until(() => $('kdDate').textContent === '2026-12-28'), 'boot 完成');
  $('kdStart').click();
  assert.ok(await until(() => calls.some((c) => c.kind === 'start')), '开局已调 /start');
  for (let i = 0; i < 10; i++) {
    assert.ok(await until(() => !$('viewPlay').hidden && $('kdIdx').textContent === String(i + 1) && $('kdOpts').children.length === 4), `第 ${i + 1} 题就绪`);
    $('kdOpts').children[0].click();
  }
  return { dom, w, doc, $, calls, jsdomErrors, close: () => w.close() };
}

test('E8-05 JSDOM wall_clock_mismatch：专门六语提示 + 保留草稿与 kdRetry，稍后重试可成功', { timeout: 20000 }, async () => {
  let submitCount = 0;
  const h = await runErrorScenario({
    lang: 'zh',
    onStart: async () => ({ ok: true, data: { ok: true, startedAt: Date.now() - 500 } }),
    onSubmit: async (n) => {
      submitCount = n;
      if (n === 1) return { ok: false, error: { code: 'BAD_PARAM', msg: 'wall_clock_mismatch' } };
      return SUBMIT_OK;
    },
  });
  try {
    assert.ok(await until(() => h.$('kdScore').textContent === '!'), '首次交卷进入错误态');
    assert.equal(h.$('kdSummary').textContent, DICTS.zh.daily.wall_clock_mismatch, '显示中文 wall_clock_mismatch 文案');
    assert.equal(h.$('kdRetry').hidden, false, '重试按钮显示');
    const draft = JSON.parse(h.w.localStorage.getItem('md_kdaily_draft') || 'null');
    assert.ok(draft && draft.answers.length === 10, '草稿 10 题完整保留在 localStorage');
    assert.equal(h.jsdomErrors.length, 0, '无白屏或未捕获 jsdomError');

    await sleep(30);
    h.$('kdRetry').click();
    assert.ok(await until(() => h.$('kdScore').textContent === '88'), '稍后点击重试可成功结算');
    assert.equal(submitCount, 2, 'submit 重试共 2 次');
    assert.equal(h.calls.filter((c) => c.kind === 'start').length, 1, '首次 /start 已成功，重试不重复 start');
    assert.equal(h.w.localStorage.getItem('md_kdaily_draft'), null, '重试成功后草稿清除');
  } finally { h.close(); }
});

test('E8-05 JSDOM 首次 /start 网络失败：finish 补调 /start 成功后再交卷', { timeout: 20000 }, async () => {
  const h = await runErrorScenario({
    lang: 'en',
    onStart: async (n) => {
      if (n === 1) return new Error('network down');
      return { ok: true, data: { ok: true, startedAt: Date.now() - 100 } };
    },
    onSubmit: async () => SUBMIT_OK,
  });
  try {
    assert.ok(await until(() => h.$('kdScore').textContent === '88', 8000), '补调 start 后交卷成功');
    const kinds = h.calls.map((c) => c.kind);
    assert.deepEqual(kinds.slice(0, 3), ['start', 'start', 'submit'], '调用序列严格为 start(fail) → start(retry ok) → submit，实际 ' + kinds.join(','));
    assert.equal(h.calls.filter((c) => c.kind === 'start').length, 2, '首次失败后只补调一次 start');
  } finally { h.close(); }
});

test('E8-05 JSDOM invalid_ms、UNAUTHORIZED 与默认网络错误各自文案不串线且保留草稿/重试', { timeout: 30000 }, async () => {
  const cases = [
    { lang: 'ja', submit: async () => ({ ok: false, error: { code: 'BAD_PARAM', msg: 'invalid_ms' } }), key: 'invalid_ms' },
    { lang: 'fr', submit: async () => ({ ok: false, error: { code: 'UNAUTHORIZED', msg: 'bad_token' } }), key: 'session_expired' },
    { lang: 'es', submit: async () => new Error('socket closed'), key: 'net_err_saved' },
  ];
  for (const c of cases) {
    const h = await runErrorScenario({
      lang: c.lang,
      onStart: async () => ({ ok: true, data: { ok: true, startedAt: Date.now() - 1000 } }),
      onSubmit: c.submit,
    });
    try {
      assert.ok(await until(() => h.$('kdScore').textContent === '!'), `${c.key} 进入错误态`);
      assert.equal(h.$('kdSummary').textContent, DICTS[c.lang].daily[c.key], `${c.lang} ${c.key} 文案精准`);
      assert.equal(h.$('kdRetry').hidden, false, `${c.key} 保留重试按钮`);
      assert.ok(h.w.localStorage.getItem('md_kdaily_draft'), `${c.key} 草稿保留`);
      assert.equal(h.jsdomErrors.length, 0, `${c.key} 零未捕获 jsdomError`);
    } finally { h.close(); }
  }
});
