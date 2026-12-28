/**
 * P1-1：AI 对决与本地降级练习编排（DOM / 定时器 / 网络副作用层）。
 * 所有纯状态迁移委托给 state.ts 的 battleReducer；计分与降级结算委托给 score.ts 纯函数。
 */
import { $id, T, zhOnly, getLang, awaitI18nLang, shuffleArr, escHtml } from './i18n.ts';
import { arenaEnabled, cat, params } from './config.ts';
import { playSfx } from '../shared/sfx.ts';
import { emitArenaFeedback } from '../shared/arena-feedback.ts';
import {
  TOTAL_ROUNDS, PER_QUESTION_MS, STREAK_FIRE_AT, streakStep, scoreAt, isFinalRound,
  localStreakBefore, computePracticeResult, FINAL_MULT,
} from './score.ts';
import { createBattleState, battleReducer, flushTiers, markTier, resetTiers } from './state.ts';
import { mdApi } from './net.ts';
import { renderOptionsHtml, bindOptionButtons, showError, showStreakToast, revealHeadFor } from './render.ts';
import { buildResultActionsHtml, bindResultActions, closeResultCardModal } from './result.ts';
import { botThinkingLabel, buildHintLabels } from './battle-visuals.ts';
import { setTrainPhase } from './phase.ts';
import type { BattleState, BotStep, QuestionItem, StartBattleCfg } from './types.ts';

let B: BattleState = createBattleState();
let battleTimer: ReturnType<typeof setInterval> | null = null;
let botThinkTimer: ReturnType<typeof setTimeout> | null = null;
let revealPending: Promise<unknown> | null = null;
let timerStart = 0;
/* E1-01：开局代际令牌，防止语言等待/补拉/重开时过期异步回调污染新一局 */
let battleGen = 0;
let currentCat = 'general';
let langRefilling = false;
let langRefillAttempts = 0;

export const SKELETON_QUESTION_HTML =
  '<span class="sk-qline"></span><span class="sk-qline"></span><span class="sk-qline sk-w60"></span>';
export const SKELETON_OPTIONS_HTML = [0, 1, 2, 3].map((i) =>
  '<button type="button" class="battle-opt sk-opt" disabled aria-hidden="true" tabindex="-1">' +
  '<span class="opt-letter sk-letter"></span><kbd class="opt-num" aria-hidden="true">' + (i + 1) + '</kbd><span class="sk-opt-text"></span></button>'
).join('');

function syncBotThinkingLabel(): void {
  const label = document.getElementById('battleBotThinkingText');
  if (!label) return;
  const next = botThinkingLabel(getLang());
  if (label.textContent !== next) label.textContent = next;
}

function setBotThinkingVisible(on: boolean): void {
  syncBotThinkingLabel();
  const el = document.getElementById('battleBotThinking');
  if (!el) return;
  // E2-02：仅切 class，由 CSS（arena visibility 轨道 / 非 arena display）接管显隐
  el.classList.toggle('is-on', on);
}

try {
  window.addEventListener('i18n:ready', syncBotThinkingLabel);
  window.addEventListener('i18n:change', syncBotThinkingLabel);
} catch (e) { /* ignore */ }

function markBotPick(opt: Element | undefined): void {
  if (!opt) return;
  opt.classList.add('bot-pick');
  if (!opt.querySelector('.bot-pick-tag')) {
    const tag = document.createElement('b');
    tag.className = 'bot-pick-tag';
    tag.setAttribute('aria-hidden', 'true');
    tag.textContent = 'AI';
    opt.insertBefore(tag, opt.firstChild);
  }
}

export function getBattleSnapshot(): BattleState {
  return B;
}

/* AI 难度档：三档改抢答延迟 + 正确率 + 抽题难度，与服务端 /duel/start 档位名一致 */
export const BOT_TIERS: Record<string, { min: number; max: number; acc: number; diff: number[] }> = {
  easy:   { min: 1600, max: 2600, acc: 0.55, diff: [1] },
  normal: { min: 900,  max: 1800, acc: 0.80, diff: [1, 2] },
  hard:   { min: 350,  max: 900,  acc: 0.95, diff: [2, 3] },
};

export let AI_DIFF = 'normal';
try {
  const _d = String(params.get('difficulty') || sessionStorage.getItem('md-ai-diff') || 'normal');
  if (BOT_TIERS[_d]) AI_DIFF = _d;
} catch (e) { /* ignore */ }

function botTier(): { min: number; max: number; acc: number; diff: number[] } {
  return BOT_TIERS[AI_DIFF] || BOT_TIERS.normal;
}

const BOT_NAMES_BY_LANG: Record<string, string[]> = (() => {
  const m: Record<string, string[]> = {};
  ['zh', 'en', 'ja', 'es', 'fr', 'de'].forEach((l) => {
    const v = T('train.bot_names', '');
    m[l] = v ? v.split(',') : [];
  });
  return m;
})();

function pickBotName(): string {
  const list = BOT_NAMES_BY_LANG[getLang()] || BOT_NAMES_BY_LANG.en;
  return list[Math.floor(Math.random() * list.length)];
}

/* P0-2：客户端重开前恢复 #battleCard 初始内部 DOM（结算 innerHTML 会销毁选项/计分节点）。
   module script 天然在 HTML 解析完成后执行，此处快照时机与原版内联脚本一致。 */
const BATTLE_CARD_INITIAL_HTML = (document.getElementById('battleCard') as HTMLElement | null)?.innerHTML || '';

let advanceBtnTimer: ReturnType<typeof setTimeout> | null = null;

function clearBattleHandles(): void {
  if (battleTimer) { clearInterval(battleTimer); battleTimer = null; }
  if (botThinkTimer) { clearTimeout(botThinkTimer); botThinkTimer = null; }
  if (advanceBtnTimer) { clearTimeout(advanceBtnTimer); advanceBtnTimer = null; }
}

function startBattle(cfg: StartBattleCfg): void {
  if (!cfg || !cfg.questions || cfg.questions.length === 0) {
    showError('No questions available for this category.');
    return;
  }
  B = battleReducer(B, { type: 'START_BATTLE', cfg });
  // G1-2 后半段：AI/练习开局埋点（与 renderResult 的 finish_duel 同一 session_id 配对）
  if (typeof (window as any).MD_FUNNEL_TRACK === 'function') {
    (window as any).MD_FUNNEL_TRACK('start_duel', {
      surface: 'train', mode: B.practiceMode ? 'practice' : 'ai',
      entry: 'train_start', category: cfg.category || '',
    });
  }
  $id('battleStage').classList.add('active');
  $id('battleTotal').textContent = String(B.questions.length);
  $id('battleBotName').textContent = pickBotName();
  const youNameEl = $id('battleYouName');
  youNameEl.textContent = T('train.you_label', 'You');
  const pill = $id('battleTitle');
  const pillShortFallback = (kind: 'ai' | 'practice'): string => {
    const map: Record<string, { ai: string; practice: string }> = {
      zh: { ai: 'AI 对决', practice: '练习局' },
      en: { ai: 'AI Duel', practice: 'Practice' },
      ja: { ai: 'AI デュエル', practice: '練習' },
      es: { ai: 'Duelo IA', practice: 'Práctica' },
      fr: { ai: 'Duel IA', practice: 'Pratique' },
      de: { ai: 'KI-Duell', practice: 'Übung' },
    };
    return (map[getLang()] || map.en)[kind];
  };
  function applyPillText(): void {
    if (!pill) return;
    pill.textContent = B.practiceMode
      ? T('train.pill_practice', pillShortFallback('practice'))
      : T('home.value_ai', pillShortFallback('ai'));
  }
  applyPillText();
  /* P0-3：若开局早于字典就绪，pill 等 i18n:ready 后用目标语言重刷一次 */
  if (pill && document.documentElement.getAttribute('data-i18n-ready') !== 'true') {
    window.addEventListener('i18n:ready', function onPillI18nReady() {
      if (pill.textContent.indexOf('🌐') === 0) return; // 已切到在线房标题则不覆盖
      applyPillText();
      youNameEl.textContent = T('train.you_label', 'You');
    }, { once: true });
  }
  renderPracticeNotice();
  updateScores();
  if (arenaEnabled) playSfx('start');
  nextQuestion();
}

function renderPracticeNotice(): void {
  const card = document.getElementById('battleCard');
  if (!card) return;
  let el = document.getElementById('battlePracticeNote') as HTMLElement | null;
  if (!B.practiceMode) {
    if (el && el.parentNode) el.parentNode.removeChild(el);
    return;
  }
  if (!el) {
    el = document.createElement('div');
    el.id = 'battlePracticeNote';
    el.className = 'battle-practice-note';
    el.setAttribute('role', 'note');
    el.style.cssText = 'text-align:center;margin:6px auto 2px;max-width:100%;display:flex;justify-content:center;';
    const chip = document.createElement('span');
    chip.className = 'res-chip';
    el.appendChild(chip);
    const scores = card.querySelector('.battle-scores');
    if (scores && scores.nextSibling) card.insertBefore(el, scores.nextSibling);
    else card.insertBefore(el, card.firstChild);
  }
  const chip = el.querySelector('.res-chip') || el;
  chip.textContent = T('duel.practice_note', 'Practice mode · no rank or coins');
}

function updateScores(): void {
  $id('battleYouScore').textContent = String(B.youScore);
  $id('battleBotScore').textContent = String(B.botScore);
  $id('battleCur').textContent = String(B.idx + 1);
}

export function hasQuestionLang(q: QuestionItem | undefined, lang: string): boolean {
  if (!q) return false;
  const hasOpts = (arr: string[] | undefined): boolean => Array.isArray(arr) && arr.length > 0;
  if (q._rawLang && q._rawLang === lang && q.q) return hasOpts(q.options) || hasOpts(q.op && q.op[lang]);
  if (q.qn && q.qn[lang] && String(q.qn[lang]).trim()) return hasOpts(q.op && q.op[lang]) || hasOpts(q.options);
  if (lang === 'en' && q.q) return true;
  return false;
}

/* 本地练习池或测试桩返回的裸 {q, options}（未带 _rawLang/qn）：
   其语言等于当前题库语言 curLang，入库前显式标注来源语言，避免被 hasQuestionLang 误判为异语言而丢弃。 */
function withSourceLang(q: QuestionItem, lang: string): QuestionItem {
  if (!q) return q;
  if (q._rawLang || (q.qn && Object.keys(q.qn).length)) return q;
  if (!q.q || !String(q.q).trim()) return q;
  return { ...q, _rawLang: lang, qn: { [lang]: q.q }, op: { ...(q.op || {}), [lang]: q.options || [] } };
}

function questionTextAndOptions(q: QuestionItem, lang: string): { text: string; options: string[] } {
  // Prefer raw q/options when the bundle was fetched for this UI lang (_rawLang).
  // E1-01：非 en 绝不静默回落 qn.en；无目标语言文本时由调用方先切换/补拉。
  if (q._rawLang && q._rawLang === lang && q.q) {
    return { text: q.q, options: q.options || (q.op && q.op[lang]) || [] };
  }
  if (q.qn && q.qn[lang]) {
    const opts = (q.op && q.op[lang]) || (q._rawLang === lang ? q.options : undefined) || (lang === 'en' ? q.options : undefined) || [];
    return { text: q.qn[lang], options: opts };
  }
  if (lang === 'en') return { text: q.q || '', options: q.options || [] };
  return { text: '', options: [] };
}

function renderSkeletonIntoCard(): void {
  setTrainPhase('loading');
  const card = document.getElementById('battleCard');
  if (card) { card.classList.add('is-skeleton'); card.setAttribute('aria-busy', 'true'); }
  $id('battleQuestion').innerHTML = SKELETON_QUESTION_HTML;
  $id('battleOptions').innerHTML = SKELETON_OPTIONS_HTML;
  $id('battleExplain').classList.remove('show');
  $id('battleExplain').innerHTML = '';
  setBotThinkingVisible(false);
  $id('battleActions').innerHTML = '';
}

function makeFallbackBotStep(): BotStep {
  const tier = botTier();
  return { thinkMs: Math.round(tier.min + Math.random() * (tier.max - tier.min)), option: -1, gained: 0, correct: false, streak: 0 };
}

/* 后台补拉目标语言题库并替换未作答队列尾部；绝不因重拉造成 B.idx 越界或覆盖已作答复盘历史 */
async function refillLangQueue(targetLang: string): Promise<void> {
  const Q = (window as any).MemoryDuelQuiz;
  if (!Q || !Q.fetchBundle || langRefilling) return;
  if (langRefillAttempts >= 4) return;
  langRefillAttempts++;
  langRefilling = true;
  try { if (Q.setLang) Q.setLang(targetLang); } catch (e) { /* ignore */ }
  const curItem = B.questions[B.idx];
  const catId = String((curItem && (curItem.cn as string)) || currentCat || 'general');
  const seenIdx = B.idx;
  try {
    const arr = await Q.fetchBundle(catId, 1) as QuestionItem[];
    if (!Array.isArray(arr) || !arr.length) return;
    if (B.phase !== 'question' || B.idx !== seenIdx) return; // 过期回调直接丢弃
    const fresh = arr.filter((q) => hasQuestionLang(q, targetLang));
    if (!fresh.length) return;

    if (Q.QUESTIONS && Array.isArray(Q.QUESTIONS)) {
      const have = new Set((Q.QUESTIONS as QuestionItem[]).map((q) => q._qid).filter(Boolean));
      for (const q of fresh) {
        if (!q._qid || !have.has(q._qid)) { Q.QUESTIONS.push(q); if (q._qid) have.add(q._qid); }
      }
    }

    const head = B.questions.slice(0, B.idx);
    const keepCur = B.answered ? [B.questions[B.idx]] : [];
    const poolTail = B.questions.slice(B.idx + (B.answered ? 1 : 0)).filter((q) => hasQuestionLang(q, targetLang));
    const seenQid = new Set<string>();
    const seenRef = new Set<QuestionItem>();
    for (const q of head.concat(keepCur)) { seenRef.add(q); if (q._qid) seenQid.add(q._qid); }
    const tail: QuestionItem[] = [];
    for (const q of fresh.concat(poolTail)) {
      if (seenRef.has(q) || (q._qid && seenQid.has(q._qid))) continue;
      seenRef.add(q); if (q._qid) seenQid.add(q._qid);
      tail.push(q);
    }
    const targetLen = Math.max(TOTAL_ROUNDS, B.questions.length);
    const merged = head.concat(keepCur, tail).slice(0, Math.max(B.idx + 1, targetLen));
    if (merged.length <= B.idx) return;
    const oldPlan = B.botPlan;
    const oldAns = B.answers;
    B.questions = merged;
    B.botPlan = merged.map((_, i) => oldPlan[i] || makeFallbackBotStep());
    B.answers = merged.map((_, i) => oldAns[i]);
    langRefillAttempts = 0;
    $id('battleTotal').textContent = String(merged.length);
    if (!B.answered) {
      clearBattleHandles();
      nextQuestion();
    }
  } catch (e) {
    console.warn('[MD lang refill]', (e as Error)?.message || e);
  } finally {
    langRefilling = false;
  }
}

function nextQuestion(): void {
  if (B.idx >= B.questions.length) { submitResult(); return; }

  const lang = getLang();
  let matchIdx = -1;
  for (let i = B.idx; i < B.questions.length; i++) {
    if (hasQuestionLang(B.questions[i], lang)) { matchIdx = i; break; }
  }
  if (matchIdx === -1) {
    /* 非 en 队列耗尽也不展示英文：保持同高骨架（零英文题面），后台拉对语言后原地刷新本题 */
    clearBattleHandles();
    renderSkeletonIntoCard();
    void refillLangQueue(lang);
    return;
  }
  if (matchIdx > B.idx) {
    const tmp = B.questions[B.idx];
    B.questions[B.idx] = B.questions[matchIdx];
    B.questions[matchIdx] = tmp;
    void refillLangQueue(lang);
  }

  setTrainPhase('question');
  const q = B.questions[B.idx];
  const { text, options } = questionTextAndOptions(q, lang);
  const card = document.getElementById('battleCard');
  if (card) { card.classList.remove('is-skeleton'); card.setAttribute('aria-busy', 'false'); }
  $id('battleQuestion').textContent = text;
  $id('battleExplain').classList.remove('show');
  $id('battleExplain').innerHTML = '';
  setBotThinkingVisible(false);
  $id('battleActions').innerHTML = '';
  const finalBadge = document.getElementById('battleFinalBadge');
  if (finalBadge) finalBadge.classList.toggle('on', isFinalRound(B.idx, B.questions.length));

  $id('battleOptions').innerHTML = renderOptionsHtml(options);
  bindOptionButtons(onUserAnswer);
  if (card) { card.classList.remove('q-swap'); void card.offsetWidth; card.classList.add('q-swap'); }

  startTimer();
  scheduleBotAnswer();   // bot 按服务端预生成的节奏独立作答，不受玩家点击影响
  renderHintButton();
}

function startTimer(): void {
  timerStart = Date.now();
  if (battleTimer) clearInterval(battleTimer);
  const fill = $id('battleTimerFill');
  const val = $id('battleTimerVal');
  battleTimer = setInterval(() => {
    const elapsed = Date.now() - timerStart;
    const left = Math.max(0, PER_QUESTION_MS - elapsed);
    const pct = (left / PER_QUESTION_MS) * 100;
    fill.style.setProperty('--progress', pct + '%');
    val.textContent = String(Math.ceil(left / 1000));
    if (left <= 0) {
      if (battleTimer) clearInterval(battleTimer);
      battleTimer = null;
      if (!B.answered) onUserTimeout();
    }
  }, 100);
}

function scheduleBotAnswer(): void {
  if (botThinkTimer) clearTimeout(botThinkTimer);
  const plan = B.botPlan[B.idx] || { thinkMs: 1200, option: -1, gained: 0 };
  setBotThinkingVisible(true);
  botThinkTimer = setTimeout(() => {
    botThinkTimer = null;
    setBotThinkingVisible(false);
    /* E7-08：到点只锁定 botAnswered 流程位；选项徽章与 bot 得分统一留到 paintReveal 揭晓，杜绝作答前泄题 */
    B = battleReducer(B, { type: 'BOT_ANSWER', gained: 0 });
    updateScores();
    maybeAdvance();
  }, plan.thinkMs);
}

function maybeAdvance(): void {
  if (!B.answered || !B.botAnswered) return;  // 等双方都落子才进下一题
  if (B.advanceScheduled) return;             // 双方谁后落子都可能触发，只排一次
  B = battleReducer(B, { type: 'SCHEDULE_ADVANCE' });
  // 揭晓请求没回来就先等它：保证玩家一定看到对错与解释
  const pending = revealPending || Promise.resolve();
  pending.then(() => {
    if (advanceBtnTimer) clearTimeout(advanceBtnTimer);
    advanceBtnTimer = setTimeout(() => { advanceBtnTimer = null; showNextButton(); }, 450);
  }, () => {
    if (advanceBtnTimer) clearTimeout(advanceBtnTimer);
    advanceBtnTimer = setTimeout(() => { advanceBtnTimer = null; showNextButton(); }, 450);
  });
}

function revealRound(option: number, ms: number): void {
  const round = B.idx;
  if (B.practiceMode || !B.duelId) { revealLocal(round, option, ms); return; }
  const p = mdApi('POST', '/api/md/duel/reveal', {
    duelId: B.duelId, round, option, ms,
  }).then((r) => {
    paintReveal(r);
    return r;
  }).catch((e: any) => {
    /* 揭晓失败不阻塞对局：结算时 /duel/result 仍会给出完整结果 */
    console.warn('[duel reveal]', e && (e.msg || e.message));
  });
  revealPending = p;
}

/* 练习模式（无服务端对局）用本地题库的 ans 判分，公式与服务端一致 */
function revealLocal(round: number, option: number, ms: number): void {
  const q = B.questions[round];
  if (!q || typeof q.ans !== 'number' || q.ans < 0) return;
  const correct = option === q.ans;
  const before = localStreakBefore(B.questions, B.answers, round);
  const step = streakStep(before, correct);
  const roundM = isFinalRound(round, B.questions.length) ? FINAL_MULT : 1;
  const gained = scoreAt(correct, ms, round, B.questions.length, step.streak);
  const plan = B.botPlan[round] || ({ thinkMs: PER_QUESTION_MS, option: -1, gained: 0 } as BotStep);
  const botOption = Number.isInteger(Number(plan.option)) ? Number(plan.option) : -1;
  const botCorrect = botOption >= 0 && botOption === q.ans;
  /* botPlan 生成时已按 bot 自身连击与 thinkMs 算出 gained（与 computePracticeResult 同源）；缺失时按 scoreAt 补齐 */
  const botGained = plan.gained != null && Number.isFinite(Number(plan.gained))
    ? Number(plan.gained)
    : scoreAt(botCorrect, Number(plan.thinkMs) || 0, round, B.questions.length, Number(plan.streak) || 0);
  paintReveal({
    round, yourOption: option, correctOption: q.ans, correct,
    yourGained: gained, mult: roundM,
    streak: step.streak, streakMult: step.mult, totalMult: roundM * step.mult,
    botOption, botCorrect, botGained,
    explain: q.explain || q.ex || null,
  });
}


function paintReveal(r: any): void {
  /* P1-9：这里是对错唯一落点 —— 服务端揭晓与本地练习降级都汇到 paintReveal */
  if (!r || typeof r.round !== 'number') return;
  if (Object.prototype.hasOwnProperty.call(B.revealCache, r.round)) return; // E7-08：同轮重复揭晓不重复渲染/计分
  markTier(r && r.round, r && r.correct);
  B = battleReducer(B, { type: 'APPLY_REVEAL', reveal: r });
  if (arenaEnabled) {
    const okAns = Boolean(r && r.correct);
    const streakNow = Number(r && (r as { streak?: unknown }).streak) || 0;
    emitArenaFeedback(!okAns ? 'error' : (streakNow >= 2 ? 'combo' : 'success'), { combo: streakNow, targetEl: document.getElementById('battleCard') });
  }
  const btns = document.querySelectorAll('.battle-opt');
  const ci = Number(r.correctOption);
  const yi = Number(r.yourOption);
  if (btns[ci] && ci >= 0) btns[ci].classList.add('correct');
  if (yi >= 0 && !r.correct && btns[yi]) btns[yi].classList.add('wrong');
  /* E7-08：只在揭晓时刻亮 AI 选项徽章；优先服务端 r.botOption，缺省回退本地 botPlan，-1 不选 */
  const botOptRaw = (r.botOption !== undefined && r.botOption !== null)
    ? Number(r.botOption)
    : Number(B.botPlan[r.round] && B.botPlan[r.round].option);
  const botIdx = Number.isInteger(botOptRaw) ? botOptRaw : -1;
  if (botIdx >= 0) markBotPick(btns[botIdx]);

  updateScores();

  const roundQ = B.questions[r.round];
  const roundOpts: string[] = (roundQ && (roundQ.options as string[])) || [];
  const head = revealHeadFor(r, roundOpts);
  const ex = $id('battleExplain');
  ex.innerHTML = head + (r.explain
    ? '<div class="ex-text">' + escHtml(String(r.explain)) + '</div>' : '');
  ex.classList.add('show');
  setTrainPhase('reveal');

  /* P1-10：连对 3 题起飘火，服务端揭晓与本地降级共用同一入口 */
  const stk = Number(r.streak) || 0;
  if (r.correct && stk >= STREAK_FIRE_AT) showStreakToast(stk);
}


/* T7：提示按钮移出 #battleActions（紧邻 2×2 选项区易误触），改挂 #battleCard 外的 #arenaHintSlot。
   #arenaHintSlot 不在 #battleCard 内，restartAiBattle 还原 innerHTML 与 nextQuestion 清空 battleActions 都不会误伤它；
   同时必须由 clearTrainHintSlot 在作答/超时/交卷时显式收起，防留场误点。 */
function clearTrainHintSlot(): void {
  const slot = document.getElementById('arenaHintSlot') as HTMLElement | null;
  if (slot) { slot.hidden = true; slot.innerHTML = ''; }
}

function renderHintButton(): void {
  const slot = arenaEnabled ? document.getElementById('arenaHintSlot') as HTMLElement | null : null;
  const host = slot || document.getElementById('battleActions');
  if (!host) return;
  host.innerHTML = '';
  if (slot) slot.hidden = true;
  if (B.practiceMode || B.hintUsed >= B.hintMax || B.phase !== 'question' || B.answered) return;
  const btn = document.createElement('button');
  btn.className = 'btn battle-hint';
  btn.setAttribute('type', 'button');
  // E2-02：布局（inline-flex / 居中 / 8px 间距）统一由 CSS .battle-hint.btn 提供
  btn.innerHTML = '<svg class="hint-svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/></svg>';
  const labels = buildHintLabels(T('duel.hint', 'Hint'), T('duel.coins', 'coins'), Number(B.hintCost) || 0, Math.max(0, B.hintMax - B.hintUsed));
  btn.setAttribute('aria-label', labels.aria);
  btn.title = labels.aria;
  const copyWrap = document.createElement('span');
  copyWrap.className = 'battle-hint-copy';
  const mainLabel = document.createElement('span');
  mainLabel.className = 'battle-hint-main';
  mainLabel.textContent = labels.main;
  const subLabel = document.createElement('span');
  subLabel.className = 'battle-hint-sub';
  subLabel.textContent = labels.sub;
  copyWrap.appendChild(mainLabel);
  copyWrap.appendChild(subLabel);
  btn.appendChild(copyWrap);
  btn.addEventListener('click', () => {
    if (B.answered || B.phase !== 'question' || btn.disabled || !B.duelId) return;
    btn.disabled = true;
    mdApi('POST', '/api/md/duel/hint', { duelId: B.duelId, round: B.idx })
      .then((r) => {
        B = battleReducer(B, { type: 'USE_HINT', hintsUsed: Number(r.hintsUsed) });
        /* 用户在提示请求在途时已作答/翻题：只记账提示次数，不覆盖已揭晓解析、不把按钮复活 */
        if (B.answered || B.phase !== 'question') { renderHintButton(); return; }
        (r.exclude || []).forEach((i: number) => {
          const b = document.querySelector('.battle-opt[data-idx="' + i + '"]') as HTMLButtonElement | null;
          if (b) { b.classList.add('hint-excluded'); b.disabled = true; }
        });
        const ex = $id('battleExplain');
        ex.innerHTML = T('duel.hint_ok', 'Two wrong answers removed. Choose quickly!');
        ex.classList.add('show');
        renderHintButton();
      })
      .catch((e: any) => {
        if (B.answered || B.phase !== 'question') { renderHintButton(); return; }
        btn.disabled = false;
        const msg = (e && e.msg) || '';
        const text = msg === 'login_required' ? T('duel.hint_login', 'Sign in to use hints.') :
                     msg === 'insufficient_coins' ? T('duel.hint_no_coins', 'Not enough coins.') :
                     (T('duel.hint_fail', 'Hint unavailable. ') + escHtml(e && e.message));
        const ex = $id('battleExplain');
        ex.innerHTML = text;
        ex.classList.add('show');
      });
  });
  host.appendChild(btn);
  if (slot) slot.hidden = false;
}

function onUserAnswer(idx: number): void {
  if (B.answered) return;
  const ms = Math.max(0, Date.now() - timerStart);
  B = battleReducer(B, { type: 'USER_ANSWER', option: idx, ms });
  if (battleTimer) { clearInterval(battleTimer); battleTimer = null; }
  const btns = document.querySelectorAll('.battle-opt');
  if (btns[idx]) btns[idx].classList.add('picked');
  Array.prototype.forEach.call(btns, (b: HTMLButtonElement) => { b.disabled = true; });
  $id('battleActions').innerHTML = '';
  clearTrainHintSlot();
  if (arenaEnabled) playSfx('place');
  revealRound(idx, ms);
  maybeAdvance();
}

function onUserTimeout(): void {
  if (B.answered) return;
  B = battleReducer(B, { type: 'USER_ANSWER', option: -1, ms: PER_QUESTION_MS });
  const btns = document.querySelectorAll('.battle-opt');
  Array.prototype.forEach.call(btns, (b: HTMLButtonElement) => { b.disabled = true; });
  $id('battleActions').innerHTML = '';
  clearTrainHintSlot();
  revealRound(-1, PER_QUESTION_MS);
  maybeAdvance();   // bot 定时器照常跑完，不因玩家超时被取消
}

/* 键盘 Enter 抢先于 450ms 按钮动画计时：只允许把已排程的 Next 提前刷出，仍走同一按钮 click 业务路径 */
export function hasPendingAiNextButton(): boolean {
  return !!(B.answered && B.advanceScheduled && B.phase === 'question');
}

export function flushPendingNextButton(): HTMLButtonElement | null {
  if (!hasPendingAiNextButton()) return null;
  showNextButton();
  return document.getElementById('battleNext') as HTMLButtonElement | null;
}

function showNextButton(): void {
  if (advanceBtnTimer) { clearTimeout(advanceBtnTimer); advanceBtnTimer = null; }
  if (!B.answered || B.phase !== 'question') return;
  const isLast = B.idx >= B.questions.length - 1;
  const label = isLast ? T('battle.see_result', 'See Result') : T('battle.next', 'Next →');
  $id('battleActions').innerHTML =
    '<button class="btn" id="battleNext">' + label + '</button>';
  $id('battleNext').addEventListener('click', () => {
    if (isLast) { submitResult(); return; }
    B = battleReducer(B, { type: 'NEXT_ROUND' });
    updateScores();
    nextQuestion();
  });
}

function submitResult(): void {
  if (B.submitting) return;
  B = battleReducer(B, { type: 'SUBMIT_START' });
  clearTrainHintSlot();
  /* P1-9：题已答满先落段位（localStorage 同步写，不存在竞态） */
  flushTiers();
  clearBattleHandles();
  const answers = [];
  for (let i = 0; i < B.questions.length; i++) {
    const a = B.answers[i];
    answers.push(a ? { option: a.option, ms: a.ms } : { option: -1, ms: PER_QUESTION_MS });
  }
  if (B.practiceMode) { renderResult(localPracticeResult(answers)); return; }
  const card = $id('battleCard');
  card.innerHTML = '<div class="battle-result"><h2>' + T('duel.settling', 'Settling…') + '</h2>' +
    '<p>' + T('duel.settling_sub', 'Saving practice result (no rating or coins).') + '</p></div>';
  mdApi('POST', '/api/md/duel/result', { duelId: B.duelId, answers })
    .then((r) => { renderResult(r); })
    .catch((e: any) => {
      B = battleReducer(B, { type: 'SUBMIT_FAIL' });
      card.innerHTML = '<div class="battle-result"><h2>😕 ' + T('duel.settle_failed', 'Could not save this duel') + '</h2>' +
        '<p>' + escHtml(e && e.message) + '</p><div class="battle-actions">' +
        '<button class="btn" id="battleRetry">' + T('duel.retry', 'Retry') + '</button>' +
        '<button class="btn ghost" id="battleReload">🔁 ' + T('train.battle_retry', 'Play again') + '</button>' +
        '</div></div>';
      const rb = document.getElementById('battleRetry');
      if (rb) rb.addEventListener('click', submitResult);
      const rl = document.getElementById('battleReload');
      // P1-1：重开也走客户端状态机 reset，不整页刷新
      if (rl) rl.addEventListener('click', restartAiBattle);
    });
}

function localPracticeResult(answers: Array<{ option: number; ms: number }>): ReturnType<typeof computePracticeResult> {
  return computePracticeResult(B.questions, B.botPlan, answers);
}

function renderResult(r: any): void {
  const outcome = r.outcome || 'draw';
  if (arenaEnabled && outcome === 'win') emitArenaFeedback('win', { targetEl: document.getElementById('battleCard') });
  // W1-1：完局漏斗事件（训练/AI 对局主引擎）
  if (typeof (window as any).MD_FUNNEL_TRACK === 'function') {
    (window as any).MD_FUNNEL_TRACK('finish_duel', {
      surface: 'train', mode: B.practiceMode ? 'practice' : 'ai',
      score: Number(r.youScore) || 0, total: (B.questions || []).length,
      outcome: outcome,
      duration_ms: (B.answers || []).reduce((a, x) => a + (Number(x && x.ms) || 0), 0),
    });
  }
  B = battleReducer(B, { type: 'SHOW_RESULT' });
  setTrainPhase('result');
  const title = outcome === 'win' ? T('battle.you_win', '🎉 You win!') :
                outcome === 'lose' ? T('battle.you_lose', '😔 You lose. Try again!') :
                T('battle.draw', '🤝 Draw!');
  let chips = '';
  if (r.practice) {
    chips = '<span class="res-chip">' + T('duel.practice_note', 'Practice mode · no rank or coins') + '</span>';
  } else {
    chips += '<span class="res-chip">' + T('duel.rating', 'Rating') + ' ' +
      (r.rating != null ? r.rating : '—') +
      (r.ratingDelta ? ' (' + (r.ratingDelta > 0 ? '+' : '') + r.ratingDelta + ')' : '') + '</span>';
    if (r.tier) chips += '<span class="res-chip">' + escHtml(String(r.tier)) + '</span>';
    if (r.coinsEarned) chips += '<span class="res-chip">+' + r.coinsEarned + ' ' + T('duel.coins', 'coins') + '</span>';
  }
  const youVal = r.youScore, botVal = r.botScore;
  $id('battleCard').innerHTML =
    '<div class="battle-result ' + outcome + '">' +
      '<h2>' + title + '</h2>' +
      '<div class="score-big">' + youVal + ' : ' + botVal + '</div>' +
      '<p>' + T('duel.score_note', zhOnly('答对 5~15 分（越快越高），第 10 题双倍。',
        'Correct = 5–15 pts by speed · final question ×2.')) + '</p>' +
      '<div class="res-meta">' + chips + '</div>' +
      '<div id="resReviewSlot"></div>' +
      '<div class="battle-actions">' + buildResultActionsHtml(true) + '</div>' +
      '<p class="res-share-note" id="resShareNote" role="status" aria-live="polite"></p>' +
    '</div>';
  bindResultActions({
    ai: true, questions: B.questions, revealCache: B.revealCache,
    perQuestion: r.perQuestion || null, answers: B.answers,
    youScore: Number(youVal) || 0, botScore: Number(botVal) || 0,
    category: cat || 'general', totalRounds: B.questions.length,
  }, { onPlayAgain: restartAiBattle, getRoomCode: () => '' });
}

export function restartAiBattle(): void {
  clearBattleHandles();
  revealPending = null;
  B = battleReducer(B, { type: 'RESET_FOR_RESTART' });
  resetTiers();
  const card = document.getElementById('battleCard');
  if (card && BATTLE_CARD_INITIAL_HTML) card.innerHTML = BATTLE_CARD_INITIAL_HTML;
  const fb = document.getElementById('battleFinalBadge');
  if (fb) fb.classList.remove('on');
  const tf = document.getElementById('battleTimerFill');
  if (tf) tf.style.setProperty('--progress', '100%');
  const tv = document.getElementById('battleTimerVal');
  if (tv) tv.textContent = String(Math.ceil(PER_QUESTION_MS / 1000));
  setBotThinkingVisible(false);
  const be = document.getElementById('battleExplain');
  if (be) { be.classList.remove('show'); be.innerHTML = ''; }
  closeResultCardModal();
  startAiBattle(cat);
}

export function startAiBattle(category: string): void {
  const gen = ++battleGen;
  currentCat = category || 'general';
  langRefillAttempts = 0;
  awaitI18nLang(1500).then((lang) => {
    if (gen !== battleGen) return;
    try { const Q = (window as any).MemoryDuelQuiz; if (Q && Q.setLang) Q.setLang(lang); } catch (e) { /* ignore */ }
    mdApi('POST', '/api/md/duel/start', {
      category, difficulty: AI_DIFF, lang,
    }).then((d) => {
      if (gen !== battleGen) return;
      if (!d || !d.duelId || !d.questions || d.questions.length < TOTAL_ROUNDS) {
        throw new Error('bad start payload');
      }
      const questions: QuestionItem[] = d.questions
        .filter((q: any) => q && q.q && Array.isArray(q.options) && q.options.length)
        .map((q: any) => ({
          q: q.q, options: q.options, _qid: q.qid, _rawLang: lang, cn: category,
          diff: ({ easy: 1, medium: 2, hard: 3 } as Record<string, number>)[q.difficulty] || 2,
          ans: -1, ex: null, explain: '',
        }));
      startBattle({
        questions, bot: d.bot as BotStep[], duelId: d.duelId, practice: false,
        hintMax: (d.hint && d.hint.maxPerDuel) || 2,
        hintCost: (d.hint && d.hint.cost) || 20,
      });
    }).catch((err: any) => {
      if (gen !== battleGen) return;
      /* 降级路径：后端不可用绝不白屏，改成明确的「练习模式 · 不计战绩」，且沿用已确认的语言 */
      console.warn('[MD duel] 服务端开局失败，降级练习模式：', err && err.message);
      startPracticeBattle(category, lang);
    });
  }).catch((e: any) => {
    if (gen !== battleGen) return;
    console.warn('[MD duel] 语言等待异常，转练习模式：', e && e.message);
    startPracticeBattle(category);
  });
}

export function startPracticeBattle(category: string, presetLang?: string): void {
  const gen = ++battleGen;
  currentCat = category || 'general';
  langRefillAttempts = 0;
  const Q = (window as any).MemoryDuelQuiz;
  function build(rawPool: QuestionItem[], curLang: string): void {
    const pool0 = rawPool.filter((q) => hasQuestionLang(q, curLang));
    if (!pool0.length) return;
    let pool = pool0;
    const tier = botTier();
    const filtered = pool.filter((q) => !q.diff || tier.diff.indexOf(q.diff) >= 0);
    if (filtered.length >= TOTAL_ROUNDS) pool = filtered;
    pool = shuffleArr(pool.slice()).slice(0, TOTAL_ROUNDS);
    // P1-10：bot 按自己的答题序列推进连击，与服务端 botAnswerFor 同口径
    let botStreak = 0;
    const bot: BotStep[] = pool.map((q, qi) => {
      const n = (q.options || []).length || 4;
      const correct = Math.random() < tier.acc;
      let option = q.ans as number;
      const wrong: number[] = [];
      if (!correct) {
        for (let i = 0; i < n; i++) if (i !== q.ans) wrong.push(i);
        option = wrong.length ? wrong[Math.floor(Math.random() * wrong.length)] : (q.ans as number);
      }
      const thinkMs = Math.round(tier.min + Math.random() * (tier.max - tier.min));
      const before = botStreak;
      const step = streakStep(before, correct);
      botStreak = step.streak;
      const gained = scoreAt(correct, thinkMs, qi, pool.length, step.streak);
      return { thinkMs, option, correct, streak: step.streak, gained };
    });
    startBattle({ questions: pool, bot, practice: true });
  }
  if (!Q || !Q.fetchBundle) {
    window.addEventListener('memoryduel-quiz-ready', function once() {
      if (gen !== battleGen) return;
      startPracticeBattle(category, presetLang);
    }, { once: true });
    return;
  }

  awaitI18nLang(1500).then((lang) => {
    if (gen !== battleGen) return;
    const curLang = presetLang || lang || getLang();
    try { if (Q.setLang) Q.setLang(curLang); } catch (e) { /* ignore */ }
    const pool = (((Q.byCategory && Q.byCategory(category)) || []) as QuestionItem[])
      .map((q) => withSourceLang(q, curLang))
      .filter((q: QuestionItem) => hasQuestionLang(q, curLang));
    if (pool.length >= TOTAL_ROUNDS) { build(pool, curLang); return; }
    Q.fetchBundle(category, 1).then((arr: QuestionItem[]) => {
      if (gen !== battleGen) return; // 语言或开局已切换，丢弃过期拉题结果
      if (Q.getLang && Q.getLang() !== curLang) return;
      const taggedArr = (arr || []).map((q) => withSourceLang(q, curLang));
      if (taggedArr.length && Q.QUESTIONS) {
        const have = new Set((Q.QUESTIONS as QuestionItem[]).map((q) => q._qid).filter(Boolean));
        for (let i = 0; i < taggedArr.length; i++) {
          const q = taggedArr[i];
          if (!q._qid || !have.has(q._qid)) { Q.QUESTIONS.push(q); if (q._qid) have.add(q._qid); }
        }
      }
      const byCatNow = (((Q.byCategory && Q.byCategory(category)) || []) as QuestionItem[])
        .map((q) => withSourceLang(q, curLang))
        .filter((q: QuestionItem) => hasQuestionLang(q, curLang));
      const p2 = byCatNow.length ? byCatNow : taggedArr.filter((q: QuestionItem) => hasQuestionLang(q, curLang));
      if (p2.length) build(p2, curLang);
      else if (curLang !== 'en') { renderSkeletonIntoCard(); void refillLangQueue(curLang); }
      else showError('"' + category + '" ' + T('battle.quiz_empty_inline', 'Quiz bank is empty. Please choose another category.'));
    }).catch((e: any) => {
      if (gen !== battleGen) return;
      console.error('[MD fetchBundle catch]', e);
      showError(T('battle.load_failed', 'Failed to load quiz data. Please refresh and try again.'));
    });
  });
}

/* E1-01：i18n:ready 后若发现当前对局题面语言与最终 UI 语言不一致，setLang 重拉并原地替换当前题 */
if (typeof window !== 'undefined') {
  window.addEventListener('i18n:ready', () => {
    try {
      const fl = getLang();
      renderPracticeNotice();
      const Q = (window as any).MemoryDuelQuiz;
      if (Q && Q.setLang) Q.setLang(fl);
      if (B.phase !== 'question' || !B.questions.length || B.idx >= B.questions.length) return;
      if (hasQuestionLang(B.questions[B.idx], fl)) return;
      void refillLangQueue(fl);
    } catch (e) { /* ignore */ }
  });
}
