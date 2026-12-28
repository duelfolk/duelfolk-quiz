import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHomeRankLoader, RANK_LOGIN_COPY } from '../src/pages/home-rank.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEEKLY_URL = '/api/md/leaderboard/weekly?scope=global&limit=6';

function makeTranslate(langRef, translateKey) {
  return (key, fallback) => {
    if (translateKey) return translateKey(langRef.lang, key) || fallback;
    const dict = JSON.parse(fs.readFileSync(path.join(ROOT, `public/i18n/${langRef.lang}.json`), 'utf8'));
    const parts = key.split('.');
    let cur = dict;
    for (const p of parts) cur = cur && typeof cur === 'object' ? cur[p] : undefined;
    return typeof cur === 'string' && cur ? cur : fallback;
  };
}

function makeHarness({ session = null, responses = [], lang = 'zh', retryBackoffMs = 0 } = {}) {
  const calls = [];
  const views = [];
  const sleeps = [];
  const langRef = { lang };
  let storedSession = session;
  let cleared = 0;
  const respQueue = [...responses];

  const harness = {
    deps: {
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), headers: (init && init.headers) || {} });
        if (!respQueue.length) throw new Error('unexpected extra fetch: ' + url);
        const next = respQueue.shift();
        if (next instanceof Error) throw next;
        if (typeof next === 'function') return next();
        const status = next.status || 200;
        return new Response(JSON.stringify(next.body), { status, headers: { 'content-type': 'application/json' } });
      },
      readSession: () => storedSession,
      clearSession: () => { cleared++; storedSession = null; },
      sleep: async (ms) => { sleeps.push(ms); },
      translate: makeTranslate(langRef),
      lang: () => langRef.lang,
      render: (v) => { views.push(v); },
      onBoardLabel: () => {},
      weeklyUrl: WEEKLY_URL,
      retryBackoffMs,
    },
    calls, views, sleeps, langRef,
    get cleared() { return cleared; },
  };
  harness.loader = createHomeRankLoader(harness.deps);
  return harness;
}

const autoBody = { ok: true, data: { entries: [
  { name: 'Player3149', points: 100 }, { name: 'Player1054', points: 90 },
  { name: 'Player6251', points: 80 }, { name: 'Player2210', points: 70 },
  { name: '玩家1234', points: 60 }, { name: 'Player9988', points: 50 },
] } };

test('E1-08 行为：匿名访客只读公开周榜，即使全是系统昵称也绝不请求 /api/md/rank，401 次数为 0', async () => {
  const h = makeHarness({ session: null, responses: [{ body: autoBody }] });
  await Promise.all([h.loader.load(), h.loader.load(), h.loader.load()]);
  assert.equal(h.views.at(-1).kind, 'rows', '公开周榜条目应直接渲染');
  assert.equal(h.views.at(-1).rows.length, 6);
  const rankCalls = h.calls.filter(c => c.url.includes('/api/md/rank'));
  const weeklyCalls = h.calls.filter(c => c.url.includes('/leaderboard/weekly'));
  assert.equal(rankCalls.length, 0, '匿名绝不请求 /api/md/rank');
  assert.equal(weeklyCalls.length, 1, '单飞去重后周榜只请求 1 次');
  assert.ok(!h.calls.some(c => c.headers['X-Player-Token']), '匿名请求不得携带 token 头');
});

test('E1-08 行为：周榜 401/403 视为需登录语义，展示六语登录引导且不请求 /api/md/rank、不重试', async () => {
  for (const [lang, expectText] of Object.entries(RANK_LOGIN_COPY)) {
    const h = makeHarness({ session: null, lang, responses: [{ status: 401, body: { ok: false, error: 'session_required' } }] });
    await h.loader.load();
    const last = h.views.at(-1);
    assert.equal(last.kind, 'login');
    assert.equal(last.text, expectText, `${lang} 登录引导应本地化`);
    assert.ok(h.calls.length === 1 && h.calls[0].url.includes('/leaderboard/weekly'), `${lang} 401 不应重试或回退`);
  }
});

test('E1-08 行为：模拟接口返回 500（及网络异常）退避重试 1 次后展示当前语言错误文案，六语均不出现英文硬编码', async () => {
  for (const lang of ['zh', 'en', 'ja', 'es', 'fr', 'de']) {
    const dict = JSON.parse(fs.readFileSync(path.join(ROOT, `public/i18n/${lang}.json`), 'utf8'));
    const h = makeHarness({ session: null, lang, responses: [{ status: 500 }, new Error('network down')] });
    await h.loader.load();
    const last = h.views.at(-1);
    assert.equal(last.kind, 'error');
    assert.equal(last.text, dict.leaderboard.err, `${lang} 错误文案应取词典 leaderboard.err`);
    assert.notEqual(last.text, 'Rankings unavailable right now.');
    assert.ok(!last.text.includes('Rankings unavailable right now'));
    assert.equal(h.calls.length, 2, '非 401 仅重试 1 次');
    assert.deepEqual(h.sleeps, [0], '重试前应经过一次退避');
    assert.equal(h.calls.filter(c => c.url.includes('/api/md/rank')).length, 0);
  }
});

test('E1-08 行为：已登录状态正常渲染排行榜、携带鉴权头、同接口不超过 1 次，切语言重绘文案不重发请求', async () => {
  const body = { ok: true, data: { entries: [
    { name: 'AliceW', points: 220 }, { name: 'BruceK', points: 180 },
  ] } };
  const h = makeHarness({ session: { pid: 'p1', token: 'tok-valid' }, lang: 'zh', responses: [{ body }] });
  await h.loader.load();
  const last = h.views.at(-1);
  assert.equal(last.kind, 'rows');
  assert.deepEqual(last.rows.map(r => r.name), ['AliceW', 'BruceK']);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].headers['X-Player-ID'], 'p1');
  assert.equal(h.calls[0].headers['X-Player-Token'], 'tok-valid');
  h.langRef.lang = 'ja';
  h.loader.rerenderLocalized();
  assert.equal(h.calls.length, 1, '语言切换重渲染不得再次请求接口');
});

test('E1-08 行为：本地缓存 token 失效返回 401 时清除失效 session 并展示登录引导，不无限重试', async () => {
  const h = makeHarness({ session: { pid: 'p-old', token: 'expired' }, responses: [{ status: 401 }] });
  await h.loader.load();
  assert.equal(h.cleared, 1, '失效缓存 session 应清除一次');
  assert.equal(h.views.at(-1).kind, 'login');
  assert.equal(h.calls.length, 1);
});

test('E1-08 静态契约：home.ts 挂载控制器、保留 G0-4 兼容字面量、无英文硬编码兜底与 session 创建', () => {
  const ts = fs.readFileSync(path.join(ROOT, 'src/pages/home.ts'), 'utf8');
  assert.ok(ts.includes("from './home-rank.ts'"), 'home.ts 应从 ./home-rank.ts 导入控制器');
  assert.ok(ts.includes('/api/md/leaderboard/weekly?scope=global&limit=6'), '保留周榜 URL 字面量（g0-4 静态契约）');
  assert.ok(ts.includes('readCachedSession()'), '保留只读缓存会话读取');
  assert.ok(!ts.includes("fetch('/api/md/session'"), '不得为访客新建 session');
  assert.ok(!ts.includes('Rankings unavailable right now.'), 'home.ts 不得再硬编码英文兜底文案');
  assert.ok(ts.includes("addEventListener('i18n:change'"), '应监听 i18n:change 重绘本地化文案');
});
