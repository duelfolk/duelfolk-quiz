/**
 * E2-06：MD /train 视觉净化门禁
 *  1) 纯函数：六语 botThinkingLabel 无 🤖/💡、buildHintLabels 主副标签与 aria 结构；
 *  2) 静态契约：.av.ai 内联 SVG、botThinking 去 data-i18n、dictVersion=95 与 arena-train.css?v=t7-1 不动、
 *     提示槽仍预留 48px 高度且无 bottom 贴底规则；
 *  3) 真实压缩 bundle JSDOM E2E：可见头像/思考提示/提示按钮/选项无 🤖💡 且含 SVG；
 *     点击提示按钮发起扣费请求、排除 2 项、副标签剩余次数刷新；bot-pick 带 AI 角标与玩家选中分离。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';
import * as M from '../public/js/duel-result.mjs';
import { botThinkingLabel, buildHintLabels } from '../src/train/battle-visuals.ts';
import { loadTrainBundle, trainHtmlWithoutScripts } from './helpers/train-bundle.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000, step = 15) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await sleep(step); }
  return false;
}

test('E2-06 纯函数：六语思考文案无 emoji、提示主/副/aria 标签完整', () => {
  for (const lang of ['zh', 'en', 'ja', 'es', 'fr', 'de']) {
    const s = botThinkingLabel(lang);
    assert.ok(s && s.length >= 4, `${lang} 思考文案非空`);
    assert.ok(!s.includes('🤖') && !s.includes('💡'), `${lang} 思考文案不含 emoji`);
  }
  assert.equal(botThinkingLabel('zh-CN'), '机器人思考中…');
  assert.equal(botThinkingLabel('xx'), 'Bot is thinking…');
  const l = buildHintLabels('提示', '金币', 20, 2);
  assert.equal(l.main, '提示');
  assert.equal(l.sub, '−20 金币 (2)');
  assert.ok(l.aria.includes('提示') && l.aria.includes('20'));
});

test('E2-06 静态契约：SVG 头像/无 🤖、提示槽防 CLS 与 ?v=t7-1 / dictVersion=95 红线', () => {
  const th = read('public/train.html');
  assert.ok(th.includes('dictVersion:95,'), 'dictVersion 保持95');
  assert.ok(th.includes('/css/arena-train.css?v=t7-1'), 'arena CSS query 保持 t7-1');
  const avMatch = th.match(/<span class="av ai"[^>]*>([\s\S]*?)<\/span>/);
  assert.ok(avMatch, '.av.ai 节点存在');
  assert.ok(avMatch[1].includes('<svg') && !avMatch[1].includes('🤖'), '.av.ai 为内联 SVG 且无 🤖');
  const thinkMatch = th.match(/<div class="battle-bot-thinking"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(thinkMatch, '#battleBotThinking 节点存在');
  assert.ok(!thinkMatch[0].includes('data-i18n') && !thinkMatch[0].includes('🤖'), '思考节点无 data-i18n/🤖（防词典回刷）');
  assert.ok(thinkMatch[1].includes('bot-think-dot'), '思考节点带脉冲圆点');

  const css = read('public/css/arena-train.css');
  assert.ok(css.includes('height: 48px !important'), '提示槽保留 48px 固定高度（E3-01 CLS）');
  assert.ok(css.includes('min-height: 44px !important'), '提示按钮 min-height ≥44px');
  const slotRules = css.match(/[^{}]*#arenaHintSlot[^{}]*\{[^}]*\}/g) || [];
  assert.ok(slotRules.length > 0 && slotRules.every((r) => !/(?<![-\w])bottom\s*:/.test(r)), '提示槽无 bottom 贴底规则');

  const ai = read('src/train/ai.ts');
  assert.ok(ai.includes('stroke-width="1.75"') && !ai.includes("'💡 ' +"), 'ai.ts 保持 1.75 线性 SVG 提示图标');
});

const BUNDLE = loadTrainBundle();

test('E2-06 E2E bundle：SVG 净化、bot-pick AI 角标、提示扣金币回归与重开不回流 emoji', { timeout: 45000 }, async () => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push(e.message));
  const hintCalls = [];
  const dom = new JSDOM(trainHtmlWithoutScripts(BUNDLE.html), {
    runScripts: 'outside-only', pretendToBeVisual: true,
    url: 'https://www.recallduel.com/train?mode=ai&cat=science&lang=zh',
    virtualConsole: vc,
    beforeParse(window) {
      window.MDDuelResult = M;
      window.alert = () => {};
      window.prompt = () => null;
      window.confirm = () => { throw new Error('禁止调用原生 confirm'); };
      try {
        window.localStorage.setItem('md_session', JSON.stringify({ pid: 'e206-pid', token: 'tok' }));
      } catch (e) {}
      const realST = window.setTimeout.bind(window);
      window.setTimeout = (fn, ms, ...a) => realST(fn, Number(ms) >= 200 ? 5 : Number(ms), ...a);
      window.fetch = async (uIn, opt = {}) => {
        const u = String(uIn);
        const body = opt.body ? JSON.parse(opt.body) : null;
        let data = null;
        if (u.includes('/api/md/session')) data = { ok: true, data: { pid: 'e206-pid', token: 'tok' } };
        else if (u.includes('/api/md/duel/start')) {
          const qs = Array.from({ length: 10 }, (_, i) => ({
            qid: `e206-${i}`, q: `第 ${i + 1} 题`, options: [`A${i}`, `B${i}`, `C${i}`, `D${i}`], difficulty: 'easy',
          }));
          data = { ok: true, data: { duelId: 'e206-duel', questions: qs, bot: qs.map(() => ({ thinkMs: 60, option: 2, gained: 8 })), hint: { maxPerDuel: 2, cost: 20 } } };
        } else if (u.includes('/api/md/duel/hint')) {
          hintCalls.push(body);
          data = { ok: true, data: { exclude: [1, 3], hintsUsed: 1 } };
        } else if (u.includes('/api/md/duel/reveal')) {
          data = { ok: true, data: { round: body.round, yourOption: body.option, correctOption: 0, correct: body.option === 0, yourGained: 15, mult: 1, streakMult: 1, streak: 1, botOption: 2, botGained: 8, explain: 'ex' } };
        } else if (u.includes('/api/md/duel/result')) {
          data = { ok: true, data: { youScore: 10, botScore: 8, outcome: 'win', rating: 1000, ratingDelta: 5, coinsEarned: 10, perQuestion: [] } };
        } else {
          throw new Error('unexpected fetch ' + u);
        }
        return { ok: true, status: 200, json: async () => data };
      };
    },
  });
  const window = dom.window;
  const doc = window.document;
  const $ = (id) => doc.getElementById(id);
  try {
    window.eval(BUNDLE.code);
    assert.ok(await until(() => doc.querySelectorAll('#battleOptions .battle-opt[data-idx]').length === 4 && !!$('battleOptions') && !$('battleOptions').querySelector('.battle-opt').disabled), '首题渲染');
    assert.ok(await until(() => $('battleBotThinking').classList.contains('is-on') || doc.querySelector('.battle-opt.bot-pick')), 'AI 思考或落子出现');

    // AI 思考标签无 🤖（即使 i18n 词典带 🤖 也不回刷）
    assert.equal($('battleBotThinking').getAttribute('data-i18n'), null);
    assert.ok($('battleBotThinkingText').textContent.includes('思考') || $('battleBotThinkingText').textContent.includes('Bot'), '思考文案由六语 map 驱动');
    assert.ok(!doc.querySelector('.score-card.bot').textContent.includes('🤖'), '对手卡无 🤖');

    // 提示按钮 SVG + 主副标签 + aria + 槽内位置
    assert.ok(await until(() => doc.querySelector('#arenaHintSlot .battle-hint'), 4000), '提示按钮在预留槽内渲染');
    const slot = $('arenaHintSlot');
    const hintBtn = slot.querySelector('.battle-hint');
    assert.ok(hintBtn.querySelector('svg'), '提示按钮含内联 SVG');
    assert.ok(!hintBtn.textContent.includes('💡') && !hintBtn.textContent.includes('🤖'), '提示按钮无 💡/🤖');
    assert.ok(hintBtn.querySelector('.battle-hint-main').textContent.length > 0, '主标签非空');
    assert.ok(hintBtn.querySelector('.battle-hint-sub').textContent.includes('20'), '副标签含扣金币数');
    assert.ok((hintBtn.getAttribute('aria-label') || '').includes('20'), 'aria-label 含扣费说明');
    assert.ok(!slot.closest('#battleCard'), '提示槽仍在卡片外');

    // E7-08：玩家作答揭晓前绝不出现 bot-pick 徽章、bot 比分不提前加
    assert.equal(doc.querySelector('.battle-opt.bot-pick'), null, '作答前无 bot-pick 泄题徽章');
    assert.equal($('battleBotScore').textContent, '0', '作答前 botScore 保持 0');

    // 点击提示：扣费请求发出、排除 2 项、剩余次数刷新
    hintBtn.click();
    assert.ok(await until(() => doc.querySelectorAll('#battleOptions .battle-opt.hint-excluded').length === 2, 3000), '提示排除 2 项生效');
    assert.equal(hintCalls.length, 1, '提示接口调用一次');
    assert.equal(hintCalls[0].duelId, 'e206-duel');
    assert.ok(await until(() => {
      const sub = slot.querySelector('.battle-hint-sub');
      return sub && sub.textContent.includes('(1)');
    }, 3000), '用一次后副标签剩余次数刷新为 1');
    assert.ok(slot.querySelector('.battle-hint svg'), '重绘后提示按钮仍带 SVG');

    // 玩家选中后提示槽收起，无残留提示按钮
    doc.querySelector('#battleOptions .battle-opt[data-idx="0"]').click();
    assert.equal(slot.hidden, true, '作答后提示槽收起');
    assert.equal(doc.querySelector('.battle-hint'), null, '作答后无残留提示按钮');
    assert.ok(doc.querySelector('#battleOptions .battle-opt[data-idx="0"]').classList.contains('picked'), '玩家选项有 picked 态');

    // 揭晓后 bot-pick 亮在服务端 botOption=2 且带 AI 角标，botScore 一次性加 botGained=8
    assert.ok(await until(() => doc.querySelector('.battle-opt.bot-pick'), 3000), '揭晓后 bot-pick 出现');
    const botOpt = doc.querySelector('.battle-opt.bot-pick');
    assert.equal(botOpt.getAttribute('data-idx'), '2', 'bot-pick 指向服务端 botOption');
    const tag = botOpt.querySelector('.bot-pick-tag');
    assert.ok(tag && tag.tagName === 'B' && tag.textContent === 'AI', 'bot-pick 有 AI 角标');
    assert.equal($('battleBotScore').textContent, '8', '揭晓后 botScore 累加 botGained');

    // 可见对局区域整体无 🤖 / 💡
    const stageText = $('battleCard').textContent + slot.textContent;
    assert.ok(!stageText.includes('🤖') && !stageText.includes('💡'), '对局卡片与提示槽文本无 🤖/💡');
    assert.deepEqual(errors, [], '零 jsdomError');
  } finally {
    window.close();
  }
});
