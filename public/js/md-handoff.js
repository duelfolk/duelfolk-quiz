/*! md-handoff.js — `#mdh=` 一次性跨域身份移交「消费端」（RecallDuel，Wave 2）
 * ════════════════════════════════════════════════════════════════════════════
 *  背景（03-decisions-wave0.md 决策 3 甲 / ADR-005）：
 *    源站（MemoryDuel）用户主动点击后，`POST /api/md/handoff/issue` 拿到一个
 *    90 秒 TTL 的一次性 code，形如 https://www.recallduel.com/#mdh=<48 hex>。
 *    fragment 不进 HTTP 请求行、不进 Referer，只在浏览器里；本脚本负责把它
 *    换成 RecallDuel 自己的身份（localStorage.md_session = {pid, token}）。
 *
 *  必须做到的四件事（顺序不能换）：
 *    ① 同步读 location.hash → 立刻 history.replaceState 抹掉（地址栏/历史/截图不留码）；
 *    ② 在读 hash 的同一拍就挂上 window.__mdHandoffPromise（identity.js 的
 *       ensureSession 会先等它，否则会抢先 POST /api/md/session 签发空 pid，
 *       把用户带过来的身份当场顶掉）；
 *    ③ POST /api/md/handoff/consume {code} → 成功写 md_session；响应里带
 *       sso_token（源站当时已登录账号）时再 POST /api/auth/sso/consume，
 *       把账号登录态也接过来；
 *    ④ 任何失败（过期 / 已被用过 / 网络断 / 5xx）都只是静默 resolve(null)，
 *       __mdHandoffPromise 绝不 reject、绝不长挂 —— 页面回落正常 ensureSession。
 *
 *  安全：
 *    · code 192-bit 随机、服务端只存 SHA-256、单次消费 + 90s TTL；
 *    · 本脚本不打印 code、不写日志、不上报埋点；
 *    · 只用 same-origin fetch，不读 cookie。
 *  @version 1
 * ════════════════════════════════════════════════════════════════════════════ */
(function (w, d) {
  'use strict';

  var HASH_RE = /^#mdh=([A-Za-z0-9_-]{40,60})$/;
  var SESSION_KEY = 'md_session';        // 全站唯一身份键（identity.js / train / daily 同源）
  var PREV_KEY = 'md_prev_session';      // 切换前身份备份（冲突时不被静默丢弃）
  var STATUS_KEY = 'mdh_status_v1';      // sessionStorage：给后续 UI 提示用（可选消费）
  var TIMEOUT_MS = 6000;                 // 网络挂死也不能卡住 ensureSession

  function resolveOnce(v) { return Promise.resolve(v); }

  var hash = '';
  try { hash = String(w.location.hash || ''); } catch (e) { hash = ''; }
  var m = HASH_RE.exec(hash);

  /* 没有 #mdh=（99.9% 的页面访问）：只挂一个已 resolve 的哨兵，零网络、零延迟。 */
  if (!m) {
    if (!w.__mdHandoffPromise) w.__mdHandoffPromise = resolveOnce(null);
    return;
  }

  var code = m[1];

  /* ① 立刻抹掉 fragment（同步，早于任何 await / 任何第三方脚本）。 */
  try {
    w.history.replaceState(null, '', w.location.pathname + w.location.search);
  } catch (e) { /* 抹不掉也不阻断消费 */ }

  function readJSON(key, store) {
    try { return JSON.parse((store || w.localStorage).getItem(key) || 'null'); } catch (e) { return null; }
  }
  function setStatus(st) {
    try { w.__mdhStatus = st; } catch (e) {}
    try { w.sessionStorage.setItem(STATUS_KEY, JSON.stringify(st)); } catch (e) {}
  }
  function emit(name, detail) {
    try {
      var ev;
      if (typeof w.CustomEvent === 'function') ev = new w.CustomEvent(name, { detail: detail });
      else { ev = d.createEvent('CustomEvent'); ev.initCustomEvent(name, false, false, detail); }
      w.dispatchEvent(ev);
    } catch (e) { /* 事件只是通知，失败不影响身份落地 */ }
  }
  function withTimeout(p, ms) {
    return new Promise(function (resolve) {
      var done = false;
      var t = setTimeout(function () { if (!done) { done = true; resolve(null); } }, ms);
      try {
        p.then(function (v) { if (done) return; done = true; clearTimeout(t); resolve(v); },
               function () { if (done) return; done = true; clearTimeout(t); resolve(null); });
      } catch (e) { if (!done) { done = true; clearTimeout(t); resolve(null); } }
    });
  }

  if (typeof w.fetch !== 'function') {
    setStatus({ ok: false, reason: 'no_fetch', ts: Date.now() });
    w.__mdHandoffPromise = resolveOnce(null);
    return;
  }

  /* ③ 消费：只发一次；任何时候都 resolve（不 reject / 不挂起）。 */
  var work = fetch('/api/md/handoff/consume', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: code })
  }).then(function (r) {
    return r.json().then(function (j) { return { status: r.status, body: j }; }, function () { return { status: r.status, body: null }; });
  }).then(function (res) {
    var j = res && res.body;
    var data = (j && j.ok && j.data) || null;
    if (!data || !data.pid || !data.token) {
      /* 过期 / 已用过 / 服务端不可用：如实记原因，界面回落正常匿名会话 */
      setStatus({ ok: false, reason: (res && res.status === 503) ? 'db_unavailable' : 'expired', ts: Date.now() });
      emit('mdh:failed', { status: res && res.status });
      return null;
    }

    var prev = readJSON(SESSION_KEY);
    var switched = !!(prev && prev.pid && prev.pid !== data.pid);
    if (switched) {
      try { w.localStorage.setItem(PREV_KEY, JSON.stringify(prev)); } catch (e) {}
    }
    var written = false;
    try {
      w.localStorage.setItem(SESSION_KEY, JSON.stringify({ pid: data.pid, token: data.token }));
      written = true;
    } catch (e) { written = false; }   // 隐私模式 / 配额满：只能回落匿名会话

    setStatus({ ok: written, switched: switched, target: data.target || null, ts: Date.now() });
    emit('mdh:consumed', { ok: written, switched: switched, pid: data.pid, target: data.target || null });
    if (!written) return null;

    /* ③-b 账号态（可选）：源站已登录才有的 sso_token，5 分钟一次性 */
    if (!data.sso_token) return data;
    return withTimeout(fetch('/api/auth/sso/consume', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: data.sso_token })
    }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }), TIMEOUT_MS)
      .then(function (sso) {
        if (!sso || !sso.uuid) return data;
        emit('sso:consumed', sso);
        /* 页面多半已按游客态渲染过：刷一次拿登录态（一次性守卫，hash 已抹不会循环） */
        try {
          if (!w.sessionStorage.getItem('mdh_sso_reloaded')) {
            w.sessionStorage.setItem('mdh_sso_reloaded', '1');
            w.location.reload();
          }
        } catch (e) { /* 刷不动就保持现状 */ }
        return data;
      });
  }).catch(function () {
    setStatus({ ok: false, reason: 'network', ts: Date.now() });
    emit('mdh:failed', { status: 0 });
    return null;
  });

  /* ② 同步挂锁：identity.js / 其它会话层先等它，再决定要不要建空会话 */
  w.__mdHandoffPromise = withTimeout(work, TIMEOUT_MS);
})(window, document);
