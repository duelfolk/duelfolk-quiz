/**
 * E7-08：AI 对决作答前泄题/提前加分修复、揭晓幂等、连击口径与 ensureSession 自愈 REAL 测试。
 * 1) 纯状态机：BOT_ANSWER(gained:0) 不加分；APPLY_REVEAL 加 botGained 且同 round 幂等。
 * 2) 纯计分：scoreAt 传入 step.streak 后实加分与揭晓展示 step.mult 严格一致；computePracticeResult 同口径。
 * 3) net.ts ensureSession 首次 reject 后清空缓存 Promise，第二次重新 fetch 并成功。
 * 4) 压缩 bundle JSDOM E2E（服务端 AI 局）：bot thinkMs=120ms 过后玩家未作答时无 .bot-pick、botScore=0；
 *    作答后以服务端 reveal 的 botOption/botGained 同时揭晓且只加一次（忽略 botPlan 里的陈旧 option/gained）。
 * 5) 压缩 bundle JSDOM E2E（/duel/start 503 降级本地练习）：显示既有 practice_note，作答前无 bot-pick/0 分，
 *    作答后同帧亮 AI 选项并累加练习局 bot 得分。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM, VirtualConsole } from 'jsdom';
import * as M from '../public/js/duel-result.mjs';
import { createBattleState, battleReducer } from '../src/train/state.ts';
import { scoreAt, streakStep, computePracticeResult } from '../src/train/score.ts';
import { loadTrainBundle, trainHtmlWithoutScripts } from './helpers/train-bundle.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000, step = 20) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(step); }
  return null;
}

function makeQuestions(n = 10) {
  return Array.from({ length: n }, (_, i) => ({
    qid: `e708-q${i}`, q: `Question ${i + 1}?`, options: ['A0', 'B1', 'C2', 'D3'], difficulty: 'medium',
  }));
}

test('E7-08 reducer：BOT_ANSWER(gained:0) 只锁流程位；APPLY_REVEAL 加 botGained 且同 round 幂等', () => {
  const qs = makeQuestions(10).map((q) => ({ ...q, ans: 0 }));
  let st = createBattleState();
  st = battleReducer(st, { type: 'START_BATTLE', cfg: { questions: qs, bot: qs.map(() => ({ thinkMs: 120, option: 2, gained: 15 })), duelId: 'd1' } });
  st = battleReducer(st, { type: 'BOT_ANSWER', gained: 0 });
  assert.equal(st.botAnswered, true);
  assert.equal(st.botScore, 0, 'botThinkTimer 到点后 botScore 仍为 0');

  const rev0 = { round: 0, yourOption: 0, correctOption: 0, correct: true, yourGained: 14, botOption: 2, botGained: 11 };
  st = battleReducer(st, { type: 'APPLY_REVEAL', reveal: rev0 });
  assert.equal(st.botScore, 11, '揭晓后 botScore 加上 botGained');
  assert.equal(st.youScore, 14);

  st = battleReducer(st, { type: 'APPLY_REVEAL', reveal: { ...rev0, botGained: 99, yourGained: 99, replayed: true } });
  assert.equal(st.botScore, 11, '同 round 重复 reveal 不重复加 botScore');
  assert.equal(st.youScore, 14, '同 round 重复 reveal 不重复加 youScore');

  st = battleReducer(st, { type: 'NEXT_ROUND' });
  st = battleReducer(st, { type: 'BOT_ANSWER', gained: 0 });
  assert.equal(st.botScore, 11);
  st = battleReducer(st, { type: 'APPLY_REVEAL', reveal: { round: 1, yourGained: 0, botGained: 7 } });
  assert.equal(st.botScore, 18, '第 2 轮正常累加 botGained');
});

test('E7-08 连击口径：调用方传 step.streak 后 scoreAt 实加分与 step.mult 展示倍率一致', () => {
  const mults = [1, 1.2, 1.5, 1.5];
  let before = 0;
  for (let i = 0; i < 4; i++) {
    const step = streakStep(before, true);
    before = step.streak;
    const gained = scoreAt(true, 0, i, 10, step.streak);
    assert.equal(step.mult, mults[i]);
    assert.equal(gained, Math.round(15 * step.mult), `第 ${i + 1} 连对实加分 = 15 × ${step.mult}`);
  }
  // 旧口径（误传 before）在第 2 连对只给 15 却显示 ×1.2 —— 回归锁死该 off-by-one
  assert.equal(scoreAt(true, 0, 1, 10, 1), 15, '显式 1 仍按 streakMult(1)=1 计算（参数语义为当前连对数）');

  const qs = Array.from({ length: 10 }, () => ({ q: 'Q', options: ['A', 'B'], ans: 0 }));
  const bot = qs.map(() => ({ thinkMs: 500, option: 1, gained: 0 }));
  const r = computePracticeResult(qs, bot, qs.map(() => ({ option: 0, ms: 0 })));
  assert.equal(r.perQuestion[1].streakMult, 1.2);
  assert.equal(r.perQuestion[1].yourGained, Math.round(15 * 1.2), 'computePracticeResult 第 2 连对得分与展示倍率一致');
  assert.equal(r.perQuestion[2].streakMult, 1.5);
  assert.equal(r.perQuestion[2].yourGained, Math.round(15 * 1.5));
});

test('E7-08 net.ensureSession：首次 fetch reject 后第二次重新发起 fetch 并成功', async () => {
  const mod = await import('../src/train/net.ts?e708-session-reset=' + Date.now());
  const prevWindow = globalThis.window;
  const prevLs = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const store = new Map();
  globalThis.window = { API_BASE: '' };
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    if (fetchCalls === 1) throw new Error('simulated network failure / rate limit');
    return { json: async () => ({ ok: true, data: { pid: 'pid-after-retry', token: 'tok2' } }) };
  };
  try {
    await assert.rejects(mod.ensureSession(), /simulated network failure/);
    assert.equal(fetchCalls, 1);
    const s = await mod.ensureSession();
    assert.equal(s.pid, 'pid-after-retry');
    assert.equal(fetchCalls, 2, '第二次 ensureSession 重新调用 fetch 而非复用 rejected Promise');
  } finally {
    globalThis.window = prevWindow;
    globalThis.localStorage = prevLs;
    globalThis.fetch = prevFetch;
  }
});

function mkDom({ search, fetchImpl, quiz }) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push(e.message));
  const dom = new JSDOM(trainHtmlWithoutScripts(BUNDLE.html), {
    runScripts: 'outside-only', pretendToBeVisual: true,
    url: 'https://www.recallduel.com/train' + search,
    virtualConsole: vc,
    beforeParse(window) {
      window.MDDuelResult = M;
      window.alert = () => {};
      window.confirm = () => false;
      window.i18n = { t: (k, _a, _b, fb) => fb || k, getLang: () => 'en' };
      if (quiz) window.MemoryDuelQuiz = quiz;
      try { window.localStorage.setItem('md_session', JSON.stringify({ pid: 'e708-pid', token: 'tok' })); } catch (e) {}
      window.fetch = fetchImpl;
    },
  });
  return { dom, errors };
}

const BUNDLE = loadTrainBundle();

test('E7-08 E2E 服务端 AI 局：作答前 350ms（>bot thinkMs 120ms）无 bot-pick 且 botScore=0；作答后按 reveal botOption/botGained 揭晓', { timeout: 45000 }, async () => {
  let startBot = [];
  const fetchImpl = async (uIn, opt = {}) => {
    const u = String(uIn);
    const body = opt.body ? JSON.parse(opt.body) : null;
    let data = null;
    if (u.includes('/api/md/session')) data = { ok: true, data: { pid: 'e708-pid', token: 'tok' } };
    else if (u.includes('/api/md/duel/start')) {
      const qs = makeQuestions(10);
      // 故意在 plan 放陈旧/诱导 option=1,gained=99；前端必须忽略它、采用 reveal 的 botOption=2/botGained=11
      startBot = qs.map(() => ({ thinkMs: 120, option: 1, gained: 99 }));
      data = { ok: true, data: { duelId: 'e708-duel', questions: qs, bot: startBot, hint: { maxPerDuel: 2, cost: 20 } } };
    } else if (u.includes('/api/md/duel/reveal')) {
      const botOpt = body.round === 1 ? -1 : 2;
      data = { ok: true, data: { round: body.round, yourOption: body.option, correctOption: 0, correct: body.option === 0, yourGained: 14, mult: 1, botOption: botOpt, botCorrect: botOpt === 0, botGained: botOpt === 2 ? 11 : 0, explain: 'ex' } };
    } else if (u.includes('/api/md/duel/result')) {
      data = { ok: true, data: { youScore: 28, botScore: 11, outcome: 'win', rating: null, practice: true, perQuestion: [] } };
    } else {
      throw new Error('unexpected fetch ' + u);
    }
    return { ok: true, status: 200, json: async () => data };
  };
  const { dom, errors } = mkDom({ search: '?mode=ai&cat=general&lang=en', fetchImpl });
  const doc = dom.window.document;
  const $ = (id) => doc.getElementById(id);
  try {
    dom.window.eval(BUNDLE.code);
    assert.ok(await until(() => {
      const b = doc.querySelector('#battleOptions .battle-opt[data-idx]');
      return b && !b.disabled;
    }), '首题选项渲染');
    assert.ok(startBot.length === 10);

    await sleep(350); // 已超过 bot thinkMs=120ms，玩家仍未作答
    assert.equal(doc.querySelectorAll('.battle-opt.bot-pick').length, 0, 'bot thinkMs 跑完后仍未作答，DOM 不得出现任何 .bot-pick');
    assert.equal($('battleBotScore').textContent, '0', '未揭晓时 #battleBotScore 仍为 0');

    // 第 1 题：玩家点正确项 0，reveal 返回 botOption=2 botGained=11
    doc.querySelector('#battleOptions .battle-opt[data-idx="0"]').click();
    assert.ok(await until(() => doc.querySelector('.battle-opt.bot-pick') && $('battleBotScore').textContent === '11'), '作答后 AI 选择徽章与比分同帧揭晓');
    const botPick = doc.querySelector('.battle-opt.bot-pick');
    assert.equal(botPick.getAttribute('data-idx'), '2', '亮的是服务端 reveal.botOption=2 而非 botPlan 的 1');
    assert.ok(botPick.querySelector('.bot-pick-tag') && botPick.querySelector('.bot-pick-tag').textContent === 'AI');
    assert.equal($('battleYouScore').textContent, '14');
    assert.equal($('battleBotScore').textContent, '11');

    // 第 2 题：botOption=-1 不亮徽章，累计 botScore 保持 11
    assert.ok(await until(() => $('battleNext'), 4000), 'Next 按钮出现');
    $('battleNext').click();
    assert.ok(await until(() => {
      const b = doc.querySelector('#battleOptions .battle-opt[data-idx="0"]');
      return b && !b.disabled;
    }), '第 2 题渲染');
    assert.equal(doc.querySelectorAll('.battle-opt.bot-pick').length, 0, '翻到新题后上一题 bot-pick 不残留');
    doc.querySelector('#battleOptions .battle-opt[data-idx="0"]').click();
    assert.ok(await until(() => $('battleExplain').classList.contains('show'), 4000), '第 2 题揭晓');
    await sleep(30);
    assert.equal(doc.querySelectorAll('.battle-opt.bot-pick').length, 0, 'botOption=-1 不标记任何选项');
    assert.equal($('battleBotScore').textContent, '11');
    assert.deepEqual(errors, [], '零 jsdomError');
  } finally {
    dom.window.close();
  }
});

test('E7-08 E2E 降级练习局：/duel/start 503 落入本地练习显示 practice_note，且作答后才亮 AI 选项并加分', { timeout: 45000 }, async () => {
  const pool = Array.from({ length: 14 }, (_, i) => ({
    qid: `lp-${i}`, q: `Practice question ${i}?`, options: ['P0', 'P1', 'P2', 'P3'], ans: 0, diff: 1, _rawLang: 'en', qn: { en: `Practice question ${i}?` }, op: { en: ['P0', 'P1', 'P2', 'P3'] }, cn: 'general',
  }));
  const quiz = {
    QUESTIONS: pool.slice(),
    byCategory: () => pool.slice(),
    setLang: () => {}, getLang: () => 'en',
    fetchBundle: async () => pool.slice(),
  };
  const fetchImpl = async (uIn) => {
    const u = String(uIn);
    if (u.includes('/api/md/session')) return { ok: true, status: 200, json: async () => ({ ok: true, data: { pid: 'e708-pid', token: 'tok' } }) };
    if (u.includes('/api/md/duel/start')) return { ok: false, status: 503, json: async () => ({ ok: false, error: { code: 'RATE_LIMIT', msg: 'too many requests' } }) };
    throw new Error('unexpected fetch ' + u);
  };
  const { dom, errors } = mkDom({ search: '?mode=ai&cat=general&lang=en&difficulty=hard', fetchImpl, quiz });
  const doc = dom.window.document;
  const $ = (id) => doc.getElementById(id);
  try {
    dom.window.eval(BUNDLE.code);
    assert.ok(await until(() => {
      const b = doc.querySelector('#battleOptions .battle-opt[data-idx]');
      return b && !b.disabled && !b.classList.contains('sk-opt');
    }), '降级后本地练习题渲染');

    const note = $('battlePracticeNote');
    assert.ok(note, '练习模式标识节点存在');
    assert.ok(note.textContent.includes('Practice mode') && note.textContent.includes('no rank or coins'), '展示既有 duel.practice_note 词条文案');
    assert.equal(doc.querySelectorAll('.battle-opt.bot-pick').length, 0);
    assert.equal($('battleBotScore').textContent, '0');

    doc.querySelector('#battleOptions .battle-opt[data-idx="0"]').click();
    assert.ok(await until(() => $('battleExplain').classList.contains('show') && doc.querySelector('.battle-opt.bot-pick'), 3000), '练习作答后同帧出现对错与 AI 选择');
    assert.equal(doc.querySelectorAll('.battle-opt.bot-pick').length, 1);
    const bp = doc.querySelector('.battle-opt.bot-pick');
    assert.ok(Number(bp.getAttribute('data-idx')) >= 0);
    assert.match($('battleBotScore').textContent, /^\d+$/);
    assert.equal($('battleYouScore').textContent, '15', '练习秒答首题基础分 15（无连击倍率放大）');
    assert.deepEqual(errors, [], '零 jsdomError');
  } finally {
    dom.window.close();
  }
});
