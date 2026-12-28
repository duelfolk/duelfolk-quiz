/**
 * E1-07：/daily/ 每日挑战主逻辑 TypeScript 唯一构建源（由 public/daily/index.html 原 26KB 内联 IIFE 零行为等价收编）。
 *
 * - 页面入口：浏览器模块加载时自动执行原 IIFE（DOM 环境守卫使 Node 单测可安全导入纯函数而不触发 DOM 副作用）。
 * - 纯函数：dayNo / fmtIsoDayUtc / nextUtcMidnightFrom / resolveResetAtMs / normalizeKdLang / fmtPct /
 *   parseDailyDraftJson / scoreProgressPct 在模块顶层导出，供 node:test 直接单测。
 * - 构建：vite.config.ts 注册 daily/index.html MPA 入口，产出带内容 hash 的外链 module bundle（CSP script-src 'self' 合规）。
 */
declare global {
  interface Window {
    i18n?: any;
    t?: any;
    MD_FUNNEL_TRACK?: any;
    MD_BENCHMARK?: any;
    ShareCard?: any;
    MD_CHALLENGE?: any;
    __paintKdBenchmark?: any;
    __kdPlatformData?: any;
    __kdCopyText?: any;
  }
}

/* ─── E8-05：kdSub 六语原文镜像（与 public/i18n/*.json 的 daily.sub 逐字一致，
     用于字典延迟/未就绪或 ?lang=xx 根页时防英文兜底；随词典同步升 dictVersion） ─── */
export const KD_SUB_COPY: Record<string, string> = {
  zh: '十道题。每天一次机会。按所选语言出题，同语言榜排名。',
  en: 'Ten questions. One attempt a day. Questions and rankings match your chosen language.',
  ja: '10問。挑戦は1日1回。選んだ言語の問題で、同じ言語のランキングに参加します。',
  es: 'Diez preguntas. Un intento al día. Las preguntas y la clasificación son en el idioma que elijas.',
  fr: 'Dix questions. Une tentative par jour. Les questions et le classement correspondent à la langue choisie.',
  de: 'Zehn Fragen. Ein Versuch pro Tag. Fragen und Rangliste richten sich nach deiner gewählten Sprache.'
};

/**
 * 上报开局计时锚点：失败不阻塞玩家看题作答，resolve(null) 交由交卷前补调兜底。
 */
export function requestDailyStart(apiFn: any, lang: any): Promise<any> {
  try {
    return Promise.resolve(apiFn('POST', '/api/md/kdaily/start', { lang: lang }))
      .catch(function () { return null; });
  } catch (e) {
    return Promise.resolve(null);
  }
}

/**
 * 交卷顺序保证：先等开局 /start 完成；若首次 /start 失败（null），补调一次 /start 并等其完成，
 * 最后才发 /submit。避免 2 秒快交卷时补调的 serverElapsed 偏小而触发 wall_clock_mismatch。
 */
export function submitDailyWithStart(apiFn: any, lang: any, answers: any[], startPromise: any): Promise<any> {
  var first = startPromise
    ? Promise.resolve(startPromise).catch(function () { return null; })
    : requestDailyStart(apiFn, lang);
  return first.then(function (started: any) {
    if (started) return started;
    return requestDailyStart(apiFn, lang);
  }).then(function () {
    return apiFn('POST', '/api/md/kdaily/submit', { answers: answers, lang: lang });
  });
}

export function classifyDailySubmitError(e: any): string {
  if (e && e.code === 'BAD_PARAM' && e.message === 'wall_clock_mismatch') return 'wall_clock_mismatch';
  if (e && e.code === 'BAD_PARAM' && e.message === 'invalid_ms') return 'invalid_ms';
  if (e && e.code === 'UNAUTHORIZED') return 'session_expired';
  return 'net_err_saved';
}

export function fmtPct(n: any) { return Math.max(0, Math.min(100, n)); }

export function dayNo(dateStr: any) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
  if (!m) return 1;
  var d = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  var base = Date.UTC(2026, 0, 1);
  return Math.max(1, Math.round((d - base) / 86400000) + 1);
}

export function normalizeKdLang(l: any) {
  var s = String(l || '').toLowerCase().slice(0, 2);
  return (s === 'zh' || s === 'ja' || s === 'es' || s === 'fr' || s === 'de') ? s : 'en';
}

export function fmtIsoDayUtc(iso: any) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return iso || '';
  try {
    var parts = new Intl.DateTimeFormat('en', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date(iso + 'T00:00:00.000Z'));
    var o: Record<string, string> = {};
    for (var i = 0; i < parts.length; i++) o[parts[i].type] = parts[i].value;
    if (o.year && o.month && o.day) return o.year + '-' + o.month + '-' + o.day;
  } catch (e) {}
  return iso;
}

export function nextUtcMidnightFrom(nowMs: any) {
  var d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

export function resolveResetAtMs(d: any) {
  var cand = d && (d.resetAt || d.nextAt);
  if (cand) {
    var t = typeof cand === 'number' ? cand : Date.parse(cand);
    if (typeof t === 'number' && isFinite(t) && t > 0) return t;
  }
  if (d && d.date && /^\d{4}-\d{2}-\d{2}$/.test(d.date)) {
    var base = Date.parse(d.date + 'T00:00:00.000Z');
    if (isFinite(base)) return base + 86400000;
  }
  return 0;
}

/**
 * 纯函数：解析本地草稿 JSON（readDraft 的唯一解析源，便于 Node 单测覆盖坏数据分支）。
 */
export function parseDailyDraftJson(raw: string | null): any {
  try {
    var d = JSON.parse(raw || 'null');
    if (d && d.date && Array.isArray(d.answers) && d.idx >= 0) return d;
  } catch (e) {}
  return null;
}

/**
 * 纯函数：结算环形进度比例（0..1），与原 paintResult 公式完全一致。
 */
export function scoreProgressPct(score: number, total: number): number {
  var maxScore = 15 * total;
  return maxScore > 0 ? Math.min(1, score / maxScore) : 0;
}

/* ─── 浏览器页面逻辑（原内联 IIFE；非 TS 语句逐行保持不变，仅补充类型注解） ─── */
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
(function () {
  'use strict';

  /* ─── 文案：六语统一走 i18n 词典 daily.*（2026-12-19 Step 2）
       本页此前只有 zh 内联表、其余语言回落英文；现在六语都由词典提供，
       静态标签由生成器按语言预渲染，动态文案用 K(key, en) 走 window.t()。
       K 仍保留 en 兜底，词典未就绪时绝不显示裸 key。 ─── */
  function curLang() {
    try {
      if (window.i18n && window.i18n.getLang && window.i18n.getLang()) return window.i18n.getLang();
    } catch (e) {}
    var pm = (location.pathname || '').match(/^\/(zh|ja|de|es|fr)(\/|$)/);
    if (pm) return pm[1];
    var m = /[?&]lang=([a-z]{2})/.exec(location.search);
    if (m) return m[1];
    try { return (localStorage.getItem('memoryduel_lang') || localStorage.getItem('lang') || document.documentElement.lang || 'en').slice(0, 2); } catch (e) { return 'en'; }
  }
  var lang = curLang();
  function K(key: any, en: any) {
    try {
      if (window.t) {
        var v = window.t('daily.' + key, null, lang, en);
        if (v && v !== 'daily.' + key) return v;
      }
    } catch (e) {}
    return en;
  }

  /* ─── API + 会话（沿用 train.html 的 md_session 契约，绝不另起身份键）─── */
  var sessionPromise: any = null;
  function ensureSession() {
    if (sessionPromise) return sessionPromise;
    sessionPromise = (function () {
      var s: any = null;
      try { s = JSON.parse(localStorage.getItem('md_session') || 'null'); } catch (e) {}
      if (s && s.pid && s.token) return Promise.resolve(s);
      return fetch('/api/md/session', { method: 'POST', headers: { 'Content-Type': 'application/json' } })
        .then(function (r: any) { noteServerDate(r); return r.json(); })
        .then(function (j: any) {
          if (!j || !j.ok || !j.data || !j.data.pid) throw new Error('session');
          var n = { pid: j.data.pid, token: j.data.token };
          try { localStorage.setItem('md_session', JSON.stringify(n)); } catch (e) {}
          return n;
        });
    })();
    return sessionPromise;
  }
  function api(method: any, path: any, body?: any) {
    return ensureSession().then(function (s: any) {
      var opt: any = { method: method, headers: { 'X-Player-ID': s.pid, 'X-Player-Token': s.token, 'X-Lang': lang } };
      if (body) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
      return fetch(path, opt).then(function (r: any) { noteServerDate(r); return r.json(); }).then(function (j: any) {
        if (!j || !j.ok) {
          var e: any = new Error((j && j.error && j.error.msg) || 'api_error');
          e.code = (j && j.error && j.error.code) || '';
          throw e;
        }
        return j.data;
      });
    });
  }

  /* ─── DOM ─── */
  var $ = function (id: string): any { return document.getElementById(id); };
  var V: Record<string, any> = { intro: $('viewIntro'), play: $('viewPlay'), result: $('viewResult') };
  var S: Record<string, any> = {
    date: '', no: 1, questions: [], idx: 0, answers: [], timer: null, t0: 0, elapsed: 0,
    busy: false, result: null, windowMs: 15000, streak: 0, players: 0, rank: null, pendingDraft: null, benchmark: null, startPromise: null
  };
  var DRAFT_KEY = 'md_kdaily_draft';

  function show(which: any) {
    Object.keys(V).forEach(function (k: any) { V[k].hidden = (k !== which); });
  }
  function esc(s: any) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c: any) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c];
    });
  }

  /* 第几天：以 2026-01-01 为 #1，纯展示用（服务端只给日期，不给编号） */

  var serverOffsetMs = 0;
  function noteServerDate(r: any) {
    try {
      if (r && r.headers && typeof r.headers.get === 'function') {
        var h = r.headers.get('date') || r.headers.get('Date');
        if (h) {
          var t = Date.parse(h);
          if (isFinite(t)) serverOffsetMs = t - Date.now();
        }
      }
    } catch (e) {}
  }
  function renderKdHeader() {
    lang = normalizeKdLang(curLang());
    var dEl = $('kdDate');
    if (dEl && S.date) dEl.textContent = fmtIsoDayUtc(S.date);
    var nEl = $('kdNo');
    if (nEl && S.date) nEl.textContent = '#' + dayNo(S.date);
    var subEl = $('kdSub');
    if (subEl) subEl.textContent = KD_SUB_COPY[lang] || KD_SUB_COPY.en;
  }

  /* ─── 草稿（只在本地，交卷成功后清掉）─── */
  function readDraft() {
    try { return parseDailyDraftJson(localStorage.getItem(DRAFT_KEY)); } catch (e) { return null; }
  }
  function saveDraft() {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ date: S.date, idx: S.idx, answers: S.answers }));
    } catch (e) {}
  }
  function clearDraft() { try { localStorage.removeItem(DRAFT_KEY); } catch (e) {} }

  /* W5-1 + E1-06：UTC 00:00 倒计时（API resetAt/date 权威边界 + HTTP Date 头校准时钟偏移） */
  function paintCountdown() {
    var el = $('kdCountdown');
    if (!el) return;
    var nowMs = Date.now() + serverOffsetMs;
    var next = S.resetAtMs || nextUtcMidnightFrom(nowMs);
    while (next - nowMs <= 0) next += 86400000;
    var left = Math.max(0, next - nowMs);
    var h = Math.floor(left / 3600000);
    var m = Math.floor((left % 3600000) / 60000);
    var sec = Math.floor((left % 60000) / 1000);
    el.textContent = [h, m, sec].map(function (n: any) { return String(n).padStart(2, '0'); }).join(':');
  }
  function startCountdown() {
    paintCountdown();
    setInterval(paintCountdown, 1000);
  }

  /* ══════════ 引导 ══════════ */
  function boot() {
    startCountdown();
    api('GET', '/api/md/kdaily/today').then(function (d: any) {
      S.date = d.date;
      S.no = dayNo(d.date);
      S.resetAtMs = resolveResetAtMs(d);
      paintCountdown();
      S.questions = d.questions || [];
      S.windowMs = d.windowMs || 15000;
      S.streak = d.streak || 0;
      S.players = d.players || 0;
      S.rank = d.rank;
      $('kdTotal').textContent = S.questions.length || 10;

      renderKdHeader();

      paintChips();
      paintBoard(d.top || []);

      if (d.played) {
        S.result = {
          score: d.played.score, correct: d.played.correct, total: S.questions.length,
          ms: d.played.ms, marks: d.played.marks || [], replayed: true,
          coins: d.played.coins || 0, coinsGuest: !!d.coinsGuest
        };
        paintResult(S.result, d);
        show('result');
        return;
      }

      var draft = readDraft();
      if (draft && draft.date === d.date && draft.answers.length) {
        $('kdResumeBox').hidden = false;
        $('kdResumeTxt').textContent = K('resume', 'You have an unfinished run.') + ' (' + draft.answers.length + '/' + S.questions.length + ')';
        S.pendingDraft = draft;
      }
      show('intro');
    }).catch(function (e: any) {
      renderKdHeader();
      show('intro');
      $('kdIntroErr').hidden = false;
      $('kdIntroErr').textContent = (e && e.code === 'RATE_LIMITED')
        ? K('rate_limited', 'Too many requests — wait a few seconds and reload.')
        : K('net_err', 'Network hiccup. Please reload and try again.');
      paintBoard([]);
      $('kdStart').disabled = true;
    });
  }

  function paintChips() {
    $('kdChips').hidden = false;
    $('kdStreakChip').hidden = !(S.streak > 0);
    $('kdStreakTxt').textContent = S.streak + ' ' + (S.streak > 1 ? K('days', 'days') : K('day', 'day'));
    if (S.rank) {
      $('kdRankChip').hidden = false;
      $('kdRankTxt').textContent = '#' + S.rank;
    }
    $('kdPlayersTxt').textContent = S.players;
  }

  function paintBoard(rows: any) {
    var box = $('kdBoard');
    if (!rows || !rows.length) {
      box.innerHTML = '<div class="kd-empty">' + esc(K('board_empty', 'Nobody on the board yet today — be the first.')) + '</div>';
      return;
    }
    box.innerHTML = rows.map(function (r: any) {
      return '<div class="kd-row' + (r.me ? ' me' : '') + '">'
        + '<span class="rk">' + r.rank + '</span>'
        + '<span class="nm">' + esc(r.name) + '</span>'
        + '<span class="cr">' + r.correct + '/' + S.questions.length + '</span>'
        + '<span class="sc">' + r.score + '</span>'
        + '</div>';
    }).join('');
  }

  /* ══════════ 开局 ══════════ */
  function startRun(resumeFrom: any) {
    if (!S.questions.length) return;
    /* E8-05：开局第一时间上报计时锚点（服务端首写胜出，草稿续玩重复调用无副作用） */
    S.startPromise = requestDailyStart(api, lang);
    /* G1-2 后半段：每日挑战真实开局埋点（此前只有 finish_duel 没有 start_duel，漏斗断裂） */
    if (typeof window.MD_FUNNEL_TRACK === 'function') {
      window.MD_FUNNEL_TRACK('start_duel', {
        surface: 'daily', mode: 'daily',
        entry: resumeFrom ? 'daily_resume' : 'daily_start', date: S.date || ''
      });
    }
    S.answers = [];
    S.idx = 0;
    if (resumeFrom) {
      S.answers = resumeFrom.answers.slice();
      S.idx = Math.min(resumeFrom.idx || resumeFrom.answers.length, S.questions.length - 1);
    }
    clearDraft();
    show('play');
    renderQuestion();
  }

  function renderQuestion() {
    var q = S.questions[S.idx];
    if (!q) return;
    $('kdIdx').textContent = (S.idx + 1);
    $('kdCat').textContent = q.cat || 'general';
    $('kdQ').textContent = q.q;

    var letters = 'ABCD';
    $('kdOpts').innerHTML = q.options.map(function (o: any, i: any) {
      return '<button class="kd-opt" type="button" data-i="' + i + '">'
        + '<span class="l">' + letters[i] + '</span><span>' + esc(o) + '</span></button>';
    }).join('');
    Array.prototype.forEach.call($('kdOpts').children, function (btn: any) {
      btn.addEventListener('click', function () { pick(Number(btn.getAttribute('data-i'))); });
    });

    startTimer();
  }

  function startTimer() {
    stopTimer();
    S.t0 = Date.now();
    S.elapsed = 0;
    paintTimer(0);
    S.timer = setInterval(function () {
      S.elapsed = Date.now() - S.t0;
      paintTimer(S.elapsed);
      if (S.elapsed >= S.windowMs) {
        stopTimer();
        pick(-1);
      }
    }, 80);
  }
  function stopTimer() { if (S.timer) { clearInterval(S.timer); S.timer = null; } }

  function paintTimer(ms: any) {
    var left = Math.max(0, S.windowMs - ms);
    var pct = left / S.windowMs;
    var bar = $('kdBar');
    bar.style.transform = 'scaleX(' + pct.toFixed(4) + ')';
    bar.className = 'kd-bar' + (pct <= 0.2 ? ' danger' : pct <= 0.45 ? ' warn' : '');
  }

  function pick(i: any) {
    if (S.busy) return;
    S.busy = true;
    stopTimer();
    var q = S.questions[S.idx];
    var ms = Math.max(0, Math.min(S.windowMs, S.elapsed || (Date.now() - S.t0)));
    S.answers[S.idx] = { qid: q.qid, pick: i, ms: ms };

    Array.prototype.forEach.call($('kdOpts').children, function (btn: any) {
      btn.disabled = true;
      if (Number(btn.getAttribute('data-i')) === i) btn.classList.add('on');
    });
    saveDraft();

    setTimeout(function () {
      S.busy = false;
      S.idx++;
      if (S.idx >= S.questions.length) {
        finish();
      } else {
        saveDraft();
        renderQuestion();
      }
    }, i === -1 ? 220 : 320);
  }

  /* ══════════ 交卷 ══════════ */
  function finish() {
    stopTimer();
    show('play');
    $('kdQ').textContent = K('submitting', 'Submitting…');
    $('kdOpts').innerHTML = '<div class="kd-skel" style="width:100%"></div><div class="kd-skel" style="width:80%"></div>';
    $('kdBar').style.transform = 'scaleX(0)';

    var payload = { answers: S.answers.filter(Boolean), lang: lang };
    submitDailyWithStart(api, lang, payload.answers, S.startPromise).then(function (d: any) {
      /* W1-1：每日完局漏斗事件（daily_done + finish_duel，复用 /api/md/track） */
      if (typeof window.MD_FUNNEL_TRACK === 'function') {
        window.MD_FUNNEL_TRACK('daily_done', {
          score: Number(d.score) || 0, correct: Number(d.correct) || 0,
          total: S.questions.length || 10, streak: Number(d.streak) || 0, ms: Number(d.ms) || 0,
        });
        window.MD_FUNNEL_TRACK('finish_duel', {
          surface: 'daily', mode: 'daily', score: Number(d.score) || 0,
          total: S.questions.length || 10, correct: Number(d.correct) || 0, duration_ms: Number(d.ms) || 0,
        });
      }
      clearDraft();
      S.result = d;
      S.streak = d.streak || 0;
      S.players = d.players || 0;
      S.rank = d.rank;
      paintChips();
      paintResult(d, d);
      paintBoard(d.top || []);
      show('result');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }).catch(function (e: any) {
      show('result');
      $('kdScore').textContent = '!';
      $('kdVerdict').textContent = K('submit_failed', 'Could not submit');
      var errKind = classifyDailySubmitError(e);
      $('kdSummary').textContent = errKind === 'session_expired'
        ? K('session_expired', 'Your session expired. Reload the page and try again.')
        : errKind === 'wall_clock_mismatch'
          ? K('wall_clock_mismatch', "Time check didn't pass yet. Your answers are saved on this device — wait a few seconds and tap Retry submit.")
          : errKind === 'invalid_ms'
            ? K('invalid_ms', 'Timing data looks off. Please refresh the page and try again.')
            : K('net_err_saved', 'Network hiccup. Your answers are still saved in this browser — reload and submit again.');
      saveDraft();
      $('kdGrid').innerHTML = '';
      $('kdCoins').hidden = true;
      if ($('kdSignup')) $('kdSignup').hidden = true;
      $('kdReviewWrap').hidden = true;
      $('kdShare').disabled = true;
      $('kdCard').disabled = true;
      // 答案还在 localStorage 草稿里，重试不需要重做整局
      $('kdRetry').hidden = false;
    });
  }

  /* ══════════ 结果渲染 ══════════ */
  function paintBenchmark() {
    var el = $('kdBmLine');
    if (!el) return;
    var api = window.MD_BENCHMARK;
    var line = (api && S.benchmark) ? api.benchmarkLine(S.benchmark) : '';
    el.textContent = line ? ('🏆 ' + line) : '';
    el.hidden = !line;
  }
  window.__paintKdBenchmark = paintBenchmark;
  function paintResult(r: any, full: any) {
    S.benchmark = (full && full.benchmark) || (r && r.benchmark) || null;
    var total = (full && full.total) || S.questions.length || 10;
    var correct = r.correct || 0;
    var score = r.score || 0;

    $('kdScore').textContent = score;
    $('kdPts').textContent = K('pts', 'pts');
    $('kdVerdict').textContent = verdictOf(correct, total);
    var mins = Math.floor((r.ms || 0) / 60000);
    var secs = Math.round(((r.ms || 0) % 60000) / 1000);
    $('kdSummary').innerHTML = K('correct_n', 'Correct') + ' <b>' + correct + '</b> ' + K('of', '/') + ' ' + total
      + ' &nbsp;·&nbsp; ' + (mins > 0 ? mins + 'm ' : '') + secs + 's'
      + (S.rank ? ' &nbsp;·&nbsp; ' + K('rank', 'Rank') + ' <b>#' + S.rank + '</b>' : '');

    // 环形进度
    var C = 2 * Math.PI * 52;
    var pct = scoreProgressPct(score, total);
    var ring = $('kdRingFg');
    ring.setAttribute('stroke-dasharray', C.toFixed(1));
    ring.setAttribute('stroke-dashoffset', C.toFixed(1));
    setTimeout(function () { ring.setAttribute('stroke-dashoffset', (C * (1 - pct)).toFixed(1)); }, 60);

    // 十格战绩
    var marks = r.marks || [];
    $('kdGrid').innerHTML = marks.map(function (m: any) {
      var cls = m.pick === -1 || m.pick == null ? 'skip' : (m.ok ? 'ok' : 'no');
      return '<i class="' + cls + '"></i>';
    }).join('');

    // 复盘
    if (marks.length) {
      $('kdReviewWrap').hidden = false;
      $('kdReview').innerHTML = S.questions.map(function (q: any, i: any) {
        var m = marks[i] || {};
        var yours = (m.pick == null || m.pick === -1) ? K('no_answer', 'No answer') : q.options[m.pick];
        var right = q.options[m.answer];
        return '<div class="kd-rv">'
          + '<div class="q">' + (i + 1) + '. ' + esc(q.q) + '</div>'
          + '<div class="a"><span class="' + (m.ok ? '' : 'bad') + '">' + K('your_answer', 'Your pick') + ': <b>' + esc(yours) + '</b></span>'
          + (m.ok ? '' : '<span>' + K('right_answer', 'Correct') + ': <b>' + esc(right) + '</b></span>')
          + '</div>'
          + (m.explain ? '<div class="ex">' + esc(m.explain) + '</div>' : '')
          + '</div>';
      }).join('');
    } else {
      $('kdReviewWrap').hidden = true;
    }

    $('kdShare').disabled = false;
    $('kdShareTxt').textContent = K('share', 'Share result');
    $('kdCard').disabled = false;
    $('kdCardTxt').textContent = K('card', 'Share card');
    paintBenchmark();
    paintCoins(r);
    var signup = $('kdSignup');
    if (signup) signup.hidden = !r.coinsGuest;
    $('kdNextNote').textContent = r.replayed ? K('done_today', 'Already submitted today. See you tomorrow.')
      : K('next', 'New set at 00:00 UTC — come back to keep the streak.');
  }

  /* 金币行三种形态：
       · 游客      → 登录引导（游客没有钱包，见后端 isGuestPid）
       · 已发 >0   → +N coins 药丸
       · 已发 =0   → 日闸打满提示（不是「没发」，是「今天不能再发了」）
     刷新后 coins 从 today.played 回来，所以这里只看结果不区分首交/replay。 */
  function paintCoins(r: any) {
    var el = $('kdCoins');
    var n = Number(r.coins) || 0;
    if (r.coinsGuest) {
      el.hidden = false;
      el.className = 'kd-coin-hint';
      el.innerHTML = '<a href="/me/">' + K('signin', 'Sign in') + '</a> ' + K('coins_hint', 'to save your daily streak.');
      return;
    }
    if (n > 0) {
      el.hidden = false;
      el.className = 'kd-coin';
      el.textContent = '+' + n + ' ' + K('coins', 'coins');
      return;
    }
    // 0 金币：只有「登录账号 + 已交卷」才会走到这里，说明当日 250 上限已经打满
    el.hidden = false;
    el.className = 'kd-coin-hint';
    el.textContent = K('coins_cap', 'Daily coin limit reached — no coins for this run.');
  }

  function verdictOf(correct: any, total: any) {
    var p = total ? correct / total : 0;
    if (p === 1) return K('v_perfect', 'Flawless');
    if (p >= 0.8) return K('v_great', 'Sharp');
    if (p >= 0.6) return K('v_good', 'Solid');
    if (p >= 0.4) return K('v_meh', 'Decent');
    return K('v_low', 'Tomorrow is another day');
  }

  /* ══════════ 分享（Wordle 式方阵，无剧透）══════════ */
  function shareText() {
    var r = S.result || {};
    var marks = r.marks || [];
    var cells = marks.map(function (m: any) {
      if (m.pick === -1 || m.pick == null) return '⬜';
      return m.ok ? '🟩' : '🟥';
    });
    var rows = [];
    for (var i = 0; i < cells.length; i += 5) rows.push(cells.slice(i, i + 5).join(''));
    return 'RecallDuel Daily #' + S.no + ' · ' + (r.correct || 0) + '/' + (S.questions.length || 10)
      + ' · ' + (r.score || 0) + ' ' + K('pts', 'pts')
      + (S.streak ? ' · 🔥' + S.streak : '') + '\n'
      + rows.join('\n') + '\n'
      + ((window.MD_BENCHMARK && S.benchmark && window.MD_BENCHMARK.benchmarkLine(S.benchmark)) ? window.MD_BENCHMARK.benchmarkLine(S.benchmark) + '\n' : '')
      + 'https://www.recallduel.com/daily/?ref=share';
  }

  /* 分享卡（PNG 1200x630，复用 /shared/share-card.js 引擎） */
  function buildShareCard() {
    var r = S.result || {};
    var total = S.questions.length || 10;
    var correct = r.correct || 0;
    var score = r.score || 0;
    var lines = [];
    if (S.streak > 0) lines.push('🔥 ' + S.streak + ' ' + K('streak_days', 'day streak'));
    lines.push('⭐ ' + score + ' ' + K('pts', 'pts'));
    if (S.no) lines.push('#' + S.no + (S.date ? ' · ' + S.date : ''));
    var bmLine = (window.MD_BENCHMARK && S.benchmark) ? window.MD_BENCHMARK.benchmarkCardLine(S.benchmark) : '';
    if (bmLine) lines.unshift(bmLine);
    var bmBadge = (window.MD_BENCHMARK && S.benchmark) ? window.MD_BENCHMARK.benchmarkBadge(S.benchmark) : null;
    return {
      game: 'daily-challenge',
      icon: '🧠',
      gameName: K('card_game', 'Daily Challenge'),
      title: correct + ' / ' + total,
      subtitle: K('card_sub', 'RecallDuel Daily'),
      badge: bmBadge || (S.streak > 0 ? { icon: '🔥', text: S.streak + ' ' + K('badge_streak', 'DAY STREAK') } : null),
      cta: K('card_cta', 'Same ten questions for everyone — can you beat your streak?'),
      metaLines: lines,
      url: 'www.recallduel.com/daily/'
    };
  }
  function doCard() {
    if (!window.ShareCard) { doShare(); return; }
    try {
      var cv = $('kdCardCanvas');
      window.ShareCard.renderCard(cv, buildShareCard(), 'memory');
      window.ShareCard.downloadCard(cv, 'memoryduel-daily-' + (S.no || 'today') + '.png', 'memory');
      if (typeof window.MD_FUNNEL_TRACK === 'function') window.MD_FUNNEL_TRACK('share', { surface: 'daily', type: 'card' });
      $('kdCardTxt').textContent = K('card_done', 'Saved');
      setTimeout(function () { $('kdCardTxt').textContent = K('card', 'Share card'); }, 1800);
    } catch (e) { doShare(); }
  }

  function doShare() {
    var text = shareText();
    var done = function () {
      if (typeof window.MD_FUNNEL_TRACK === 'function') window.MD_FUNNEL_TRACK('share', { surface: 'daily', type: 'text' });
      $('kdShareTxt').textContent = K('share_done', 'Copied');
      setTimeout(function () { $('kdShareTxt').textContent = K('share', 'Share result'); }, 1800);
    };
    if (navigator.share) {
      navigator.share({ text: text, url: 'https://www.recallduel.com/daily/?ref=share' }).then(done).catch(function () {
        copyFallback(text, done);
      });
      return;
    }
    copyFallback(text, done);
  }
  function copyFallback(text: any, done: any) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () { legacyCopy(text, done); });
    } else {
      legacyCopy(text, done);
    }
  }
  function legacyCopy(text: any, done: any) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { window.prompt(K('share_copy_prompt', 'Copy your result:'), text); }
    document.body.removeChild(ta);
  }

  /* ══════════ 事件 ══════════ */
  $('kdStart').addEventListener('click', function () {
    $('kdStart').disabled = true;
    startRun(null);
  });
  $('kdResumeBtn').addEventListener('click', function () { startRun(S.pendingDraft || null); });
  $('kdRestartBtn').addEventListener('click', function () {
    clearDraft();
    $('kdResumeBox').hidden = true;
    startRun(null);
  });
  $('kdShare').addEventListener('click', doShare);
  $('kdCard').addEventListener('click', doCard);
  /* G1-2 后半段：多平台分享文案实时上下文与复制兜底（供模块绑定器调用） */
  window.__kdPlatformData = function () {
    var r = S.result || {};
    return {
      surface: 'daily',
      score: Number(r.score) || 0,
      total: S.questions.length || 10,
      correct: Number(r.correct) || 0,
      streak: S.streak || 0,
      dayNo: S.no,
      marks: r.marks || [],
      benchmark: S.benchmark || null,
      streakUnit: K('streak_days', 'day streak'),
      baseUrl: 'https://www.recallduel.com/daily/',
      lang: lang
    };
  };
  window.__kdCopyText = function (text: any, done: any) { copyFallback(text, done); };
  /* W3-4：完局后「发起战书」入口（固化 10 题 → /r/<id> 公开战报页） */
  $('kdChallenge')?.addEventListener('click', function () {
    var ch = window.MD_CHALLENGE;
    if (ch && typeof ch.createChallengeAndGo === 'function') ch.createChallengeAndGo({ lang: window.localStorage.getItem('memoryduel_lang') || 'en' });
  });
  $('kdRetry').addEventListener('click', function () {
    $('kdRetry').hidden = true;
    finish();
  });

  // 键盘：1-4 / A-D 选项，避免手机外接键盘用户点不到
  document.addEventListener('keydown', function (e: any) {
    if (V.play.hidden) return;
    var k = e.key.toLowerCase();
    var idx = -1;
    if (/^[1-4]$/.test(k)) idx = Number(k) - 1;
    else if (/^[a-d]$/.test(k)) idx = k.charCodeAt(0) - 97;
    if (idx >= 0) {
      var btn = $('kdOpts').children[idx];
      if (btn && !btn.disabled) btn.click();
    }
  });

  // 页面隐藏时停表（不是暂停——回来后按真实流逝时间继续，避免「切标签页白嫖时间」）
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { stopTimer(); }
    else if (!V.play.hidden && !S.busy && S.t0) {
      S.elapsed = Date.now() - S.t0;
      paintTimer(S.elapsed);
      if (S.elapsed >= S.windowMs) { pick(-1); } else { startTimerFrom(S.elapsed); }
    }
  });
  function startTimerFrom(offset: any) {
    stopTimer();
    var t0 = Date.now() - offset;
    S.t0 = t0;
    S.timer = setInterval(function () {
      S.elapsed = Date.now() - t0;
      paintTimer(S.elapsed);
      if (S.elapsed >= S.windowMs) { stopTimer(); pick(-1); }
    }, 80);
  }

  /* i18n 词典异步加载：等 i18n:ready 再 boot，避免首屏动态文案落到英文兜底；
     最多等 1.5s，词典挂了也照常开局（K 有英文兜底）。 */
  var _booted = false;
  function startBoot() {
    if (_booted) return;
    _booted = true;
    lang = curLang();
    boot();
  }
  renderKdHeader();
  window.addEventListener('i18n:ready', renderKdHeader);
  window.addEventListener('i18n:change', renderKdHeader);
  if (document.documentElement.getAttribute('data-i18n-ready') === 'true' || !window.i18n) {
    startBoot();
  } else {
    var _bootEvt = false;
    window.addEventListener('i18n:ready', function () { if (_bootEvt) return; _bootEvt = true; startBoot(); }, { once: true });
    setTimeout(function () { if (!_bootEvt) { _bootEvt = true; startBoot(); } }, 1500);
  }
})();
}
