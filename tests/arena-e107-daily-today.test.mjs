/* E1-07：daily-today.ts 纯函数单测 + Vite 收编产物契约（注册于 test:behavior） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadDailyBundle } from './helpers/daily-bundle.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tsPath = path.join(ROOT, 'src/pages/daily-today.ts');
const tsCode = fs.readFileSync(tsPath, 'utf8');
const stripped = stripTypeScriptTypes(tsCode, { mode: 'strip' });
const modUrl = 'data:text/javascript;base64,' + Buffer.from(stripped, 'utf8').toString('base64');
const M = await import(modUrl);

test('E1-07 唯一逻辑源：public/ 不再保留 23KB 裸内联脚本，模板引用 TS 模块且 src/pages/daily-today.ts 为唯一源', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'public/daily/index.html')), false, '旧 public/daily/index.html 已移除');
  assert.ok(fs.existsSync(tsPath), 'src/pages/daily-today.ts 存在');
  assert.ok(tsCode.includes('function boot()') && tsCode.includes('/api/md/kdaily/submit'), 'TS 源包含主状态机与 API');
  assert.ok(!tsCode.includes('daily-game'), '不引用已下线的 src/pages/daily-game.ts');

  const tpl = fs.readFileSync(path.join(ROOT, 'daily/index.html'), 'utf8');
  assert.ok(tpl.includes('<script type="module" src="/src/pages/daily-today.ts"></script>'), '模板声明 TS module 入口');
  assert.ok(!tpl.includes('function boot()'), '模板不再内联主逻辑');
  const inlineBodies = [...tpl.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    .filter((m) => !/\bsrc=/.test(m[1]) && !/application\/ld\+json/.test(m[1]))
    .map((m) => Buffer.byteLength(m[2], 'utf8'));
  assert.ok(Math.max(...inlineBodies) < 4000, '模板最大内联脚本小于 4KB（原主脚本 26KB 已收编）：' + inlineBodies.join(','));

  const viteCfg = fs.readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf8');
  assert.ok(/\bdaily:\s*resolve\(here,\s*'daily\/index\.html'\)/.test(viteCfg), 'vite.config.ts 注册 input.daily');
  assert.ok(fs.existsSync(path.join(ROOT, 'public/daily/archive/index.html')), 'public/daily/ 下归档静态页保留');
});

// 改造前内联脚本实际引用的全部 45 个 DOM id（固化为常量，避免依赖仓库外临时备份路径）
const ORIGINAL_DOM_IDS = [
  "kdBar",
  "kdBmLine",
  "kdBoard",
  "kdCard",
  "kdCardCanvas",
  "kdCardTxt",
  "kdCat",
  "kdChallenge",
  "kdChips",
  "kdCoins",
  "kdCountdown",
  "kdDate",
  "kdGrid",
  "kdIdx",
  "kdIntroErr",
  "kdNextNote",
  "kdNo",
  "kdOpts",
  "kdPlayersTxt",
  "kdPts",
  "kdQ",
  "kdRankChip",
  "kdRankTxt",
  "kdRestartBtn",
  "kdResumeBox",
  "kdResumeBtn",
  "kdResumeTxt",
  "kdRetry",
  "kdReview",
  "kdReviewWrap",
  "kdRingFg",
  "kdScore",
  "kdShare",
  "kdShareTxt",
  "kdSignup",
  "kdStart",
  "kdStreakChip",
  "kdStreakTxt",
  "kdSub",
  "kdSummary",
  "kdTotal",
  "kdVerdict",
  "viewIntro",
  "viewPlay",
  "viewResult"
];

test('E1-07 原内联逻辑引用的 DOM id 在模板中全部存在（防漏 id 初始化报错）', () => {
  const tpl = fs.readFileSync(path.join(ROOT, 'daily/index.html'), 'utf8');
  assert.equal(ORIGINAL_DOM_IDS.length, 45, '原始 DOM id 数量固定为 45');
  for (const id of ORIGINAL_DOM_IDS) assert.ok(tpl.includes('id="' + id + '"'), '模板存在 #' + id);
});

test('E1-07 日期纯函数分支：dayNo / fmtIsoDayUtc / nextUtcMidnightFrom / resolveResetAtMs / normalizeKdLang', () => {
  assert.equal(M.dayNo('2026-01-01'), 1);
  assert.equal(M.dayNo('2026-01-02'), 2);
  assert.equal(M.dayNo('2026-12-22'), 356);
  assert.equal(M.dayNo('2026-12-27'), 361);
  assert.equal(M.dayNo('bad'), 1);
  assert.equal(M.dayNo('2025-12-31'), 1, '早于 2026-01-01 被夹取为 1');

  assert.equal(M.fmtIsoDayUtc('2026-12-22'), '2026-12-22');
  assert.equal(M.fmtIsoDayUtc('not-a-date'), 'not-a-date');
  assert.equal(M.fmtIsoDayUtc(''), '');

  assert.equal(M.nextUtcMidnightFrom(Date.UTC(2026, 11, 27, 12, 34, 56)), Date.UTC(2026, 11, 28, 0, 0, 0));
  assert.equal(M.nextUtcMidnightFrom(Date.UTC(2026, 11, 27, 0, 0, 0)), Date.UTC(2026, 11, 28, 0, 0, 0));

  assert.equal(M.resolveResetAtMs({ resetAt: Date.UTC(2027, 0, 1) }), Date.UTC(2027, 0, 1));
  assert.equal(M.resolveResetAtMs({ nextAt: '2026-12-28T00:00:00.000Z' }), Date.UTC(2026, 11, 28));
  assert.equal(M.resolveResetAtMs({ date: '2026-12-22' }), Date.UTC(2026, 11, 23));
  assert.equal(M.resolveResetAtMs({ resetAt: 'invalid', date: 'bad' }), 0);
  assert.equal(M.resolveResetAtMs(null), 0);

  assert.equal(M.normalizeKdLang('zh-CN'), 'zh');
  assert.equal(M.normalizeKdLang('JA'), 'ja');
  assert.equal(M.normalizeKdLang('de'), 'de');
  assert.equal(M.normalizeKdLang('xx'), 'en');
  assert.equal(M.normalizeKdLang(null), 'en');
});

test('E1-07 状态/分数/进度与 localStorage 解析纯函数分支', () => {
  assert.equal(M.fmtPct(-5), 0);
  assert.equal(M.fmtPct(42), 42);
  assert.equal(M.fmtPct(120), 100);

  assert.equal(M.scoreProgressPct(150, 10), 1);
  assert.equal(M.scoreProgressPct(75, 10), 0.5);
  assert.equal(M.scoreProgressPct(999, 10), 1, '超出上限夹取为 1');
  assert.equal(M.scoreProgressPct(10, 0), 0, 'total=0 安全返回 0');

  const valid = { date: '2026-12-22', idx: 3, answers: [{ qid: 'q1', pick: 0 }] };
  assert.deepEqual(M.parseDailyDraftJson(JSON.stringify(valid)), valid);
  assert.equal(M.parseDailyDraftJson('{"idx":1,"answers":[]}'), null, '缺 date 拒绝');
  assert.equal(M.parseDailyDraftJson('{"date":"2026-12-22","answers":{},"idx":0}'), null, 'answers 非数组拒绝');
  assert.equal(M.parseDailyDraftJson('{"date":"2026-12-22","answers":[],"idx":-1}'), null, '负 idx 拒绝');
  assert.equal(M.parseDailyDraftJson('{broken'), null, '坏 JSON 不抛异常');
  assert.equal(M.parseDailyDraftJson(null), null);
  assert.equal(M.parseDailyDraftJson(''), null);
});

test('E1-07 构建产物契约：dist/daily/index.html 引用带 hash 外链 bundle，多语言页共用同一 bundle，dictVersion:95 不变', () => {
  const b = loadDailyBundle();
  assert.match(b.src, /^\/assets\/daily-[A-Za-z0-9_-]+\.js$/);
  assert.ok(b.code.length > 15000, '编译 bundle 含完整逻辑');
  assert.ok(b.html.includes('dictVersion:95,'), '产物 dictVersion:95 未变');
  assert.ok(!b.html.includes('function boot()'), '产物 HTML 无内联主函数');
  assert.ok(!/(?:^|\n)[^\n]*\bimport\s*[\"'{]/.test(b.code), 'JSDOM 执行代码已转为经典脚本无 import');
  assert.ok(b.rawCode.includes('/api/md/kdaily/submit'), '编译 bundle 保留提交 API 路径');
  for (const lg of ['zh', 'ja', 'de', 'es', 'fr']) {
    const p = path.join(ROOT, 'dist', lg, 'daily/index.html');
    assert.ok(fs.existsSync(p), '多语言产物存在: ' + lg);
    assert.ok(fs.readFileSync(p, 'utf8').includes('src="' + b.src + '"'), lg + ' 引用同一 hash bundle');
  }
});
