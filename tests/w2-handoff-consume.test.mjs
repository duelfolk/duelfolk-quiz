/**
 * Wave 2 · RecallDuel `#mdh=` 一次性跨域移交「消费端」契约测试
 * ───────────────────────────────────────────────────────────────────────────
 * 依据：03-decisions-wave0.md 决策 3 甲（md_session 自愿移交目标；RecallDuel 不自动
 * 跳转/不自动移交，但必须能消费 `#mdh=` 一次性码）；02-architecture.md §4.2。
 *
 *  1. 静态切面：核心入口页 <head> 都挂 /js/md-handoff.js；identity.js 认得
 *     recallduel.com 且在 ensureSession 前等 window.__mdHandoffPromise；
 *     sso-bridge.js 姐妹域含 recallduel.com；auth-modal.js GitHub 已撤、
 *     匿名优先说明在位；/me/ 登录卡先给「免登录开局」。
 *  2. 行为切面（jsdom 真实执行 public/js/md-handoff.js）：
 *     · 有 #mdh= → 同步抹 hash + 挂 __mdHandoffPromise + POST consume + 写 md_session
 *     · 带 sso_token → 再 POST /api/auth/sso/consume
 *     · 过期/400 / 网络失败 → resolve(null)，不 reject、不写 md_session、不卡死
 *     · 无 #mdh= → 零网络，只挂已 resolve 哨兵
 *  3. identity.js 行为：handoff 未落地前不抢先 POST /api/md/session；落地后
 *     read 请求直接带受让的 X-Player-ID。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const CODE = 'a'.repeat(16) + '0123456789abcdef0123456789abcdef'; // 48 hex，与 worker randomHex(24) 同形
const ORIGIN = 'https://www.recallduel.com';
const CORE_PAGES = [
  'index.html',
  'battle.html',
  'daily/index.html',
  'games/knowledge-duel/lobby/index.html',
  'public/train.html',
  'public/me/index.html',
  'public/how-to-play/index.html',
  'public/quiz/index.html',
  'public/404.html',
];

function mkDom(url) {
  const dom = new JSDOM('<!doctype html><html lang="en"><head></head><body></body></html>', {
    url,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
  });
  return dom;
}
/** 内存 Storage（jsdom 的 localStorage 对 opaque origin 会抛错） */
function memStore() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
  };
}
/** 在 jsdom 窗口上装一套可观测的 fetch + Storage */
function harness(dom, handler) {
  const w = dom.window;
  const calls = [];
  Object.defineProperty(w, 'localStorage', { configurable: true, value: memStore() });
  Object.defineProperty(w, 'sessionStorage', { configurable: true, value: memStore() });
  w.fetch = (url, opts) => {
    const rec = { url: String(url), method: (opts && opts.method) || 'GET', body: opts && opts.body ? JSON.parse(opts.body) : null, headers: (opts && opts.headers) || {}, credentials: opts && opts.credentials };
    calls.push(rec);
    return handler(rec).then((r) => ({
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: () => Promise.resolve(r.body),
    }));
  };
  return { w, calls };
}
async function settle(p) { for (let i = 0; i < 20; i++) await Promise.resolve(); return p; }

test('Wave 2 静态：核心入口页 head 挂 /js/md-handoff.js，且脚本自身具备四要素', () => {
  const js = read('public/js/md-handoff.js');
  for (const needle of [
    '__mdHandoffPromise', "history.replaceState", '/api/md/handoff/consume',
    '/api/auth/sso/consume', "'md_session'", 'HASH_RE', 'TIMEOUT_MS',
  ]) {
    assert.ok(js.includes(needle), 'md-handoff.js 应包含 ' + needle);
  }
  assert.ok(!/console\.(log|info|warn)\(/.test(js), 'md-handoff.js 不得打印 code / 写日志');
  for (const p of CORE_PAGES) {
    const html = read(p);
    if (p === 'public/train.html') {
      // E3-03 脚本预算：train.html 外链 parser 脚本 ≤11 且全部 defer/module，不能加同步外链。
      // 故改为挂到既有的 load 后惰性加载列表（仍早于任何会建会话的用户操作）。
      assert.ok(html.includes('"/js/md-handoff.js"]'), 'train.html 应把 md-handoff.js 加进 load 后惰性加载列表');
      continue;
    }
    const head = html.slice(0, html.indexOf('</head>'));
    assert.ok(head.includes('<script src="/js/md-handoff.js"></script>'), `${p} <head> 应挂 md-handoff.js`);
    const pos = head.indexOf('/js/md-handoff.js');
    const i18nPos = head.indexOf('/i18n/i18n.js');
    assert.ok(pos > 0 && (i18nPos < 0 || pos < i18nPos || /i18n\.js[^>]*defer/.test(head)), `${p} md-handoff.js 应在同步阶段尽早执行`);
  }
});

test('Wave 2 静态：identity.js 认得 recallduel.com，ensureSession 先等 __mdHandoffPromise', () => {
  const js = read('public/shared/identity.js');
  const hostRe = /host:\s*\/\(\^\|\\\.\)\(memoryduel\|recallduel\)\\\.com\$\/,/.exec(js);
  assert.ok(hostRe, 'identity.js memoryduel 站点项 host 正则应同时匹配 memoryduel.com 与 recallduel.com');
  const re = eval(hostRe[0].replace(/^host:\s*/, '').replace(/,$/, ''));
  for (const h of ['recallduel.com', 'www.recallduel.com', 'memoryduel.com', 'www.memoryduel.com']) {
    assert.ok(re.test(h), '应匹配 ' + h);
  }
  for (const h of ['boardduel.com', 'numeriduel.com', 'mathduel.games', 'eviltrecallduel.com']) {
    assert.ok(!re.test(h), '不应匹配 ' + h);
  }
  assert.ok(js.includes('global.__mdHandoffPromise'), 'ensureSession 必须读取 global.__mdHandoffPromise');
  assert.ok(/boot\.then\(ensureSessionNow,\s*ensureSessionNow\)/.test(js), '应先等移交 Promise 再决定是否建会话');
});

test('Wave 2 静态：sso-bridge 姐妹域含 recallduel.com；auth-modal 撤 GitHub、匿名优先；/me/ 先给免登录开局', () => {
  const sso = read('public/shared/sso-bridge.js');
  assert.ok(/SISTER_HOSTS\s*=\s*\[[^\]]*'recallduel\.com'/.test(sso), 'SISTER_HOSTS 应含 recallduel.com');
  assert.ok(sso.includes("'memoryduel.com'"), 'memoryduel.com 仍是姐妹站');

  const am = read('public/shared/auth-modal.js');
  assert.ok(!/id="oauth-github-/.test(am), 'E 甲：GitHub 登录按钮首发隐藏（二期再补）');
  assert.ok(/id="oauth-google-register"/.test(am) && /id="oauth-google-login"/.test(am), 'Google 次选保留');
  assert.ok(am.includes('auth-anon-note'), '匿名秒玩优先的顶部说明在位');
  assert.ok(/var COPY = \{/.test(am) && /\bja: '/.test(am) && /\bde: '/.test(am), '六语内置兜底表在位');
  // 邮箱表单仍在 Google 之前（DOM 顺序：email input 早于 google 按钮）
  assert.ok(am.indexOf('id="auth-email"') < am.indexOf('id="oauth-google-register"'), '邮箱入口应排在 Google 之前');

  const me = read('public/me/index.html');
  const loginBlock = me.slice(me.indexOf('id="meLogin"'), me.indexOf('id="meContent"'));
  const playPos = loginBlock.indexOf('href="/play/"');
  const authPos = loginBlock.indexOf('data-open-auth');
  assert.ok(playPos > 0 && authPos > 0 && playPos < authPos, '/me/ 登录卡应先给「免登录开局」入口，再给 Register / Login');
});

test('Wave 2 行为：有 #mdh= 时同步抹 hash → consume → 写 md_session（不自动建空会话）', async () => {
  const dom = mkDom(ORIGIN + '/#mdh=' + CODE);
  const { w, calls } = harness(dom, (rec) => {
    if (rec.url.endsWith('/api/md/handoff/consume')) {
      return Promise.resolve({ status: 200, body: { ok: true, data: { pid: 'p_hand', token: 't_hand', sso_token: null, target: 'recallduel' } } });
    }
    return Promise.resolve({ status: 404, body: { ok: false } });
  });
  let consumedEvt = null;
  w.addEventListener('mdh:consumed', (e) => { consumedEvt = e.detail; });

  w.eval(read('public/js/md-handoff.js'));
  // ① 同步：hash 已抹除、锁已挂上
  assert.ok(w.__mdHandoffPromise && typeof w.__mdHandoffPromise.then === 'function', '__mdHandoffPromise 必须同步挂上');
  assert.equal(w.location.hash, '', 'hash 必须在同步阶段就被 replaceState 抹掉');
  assert.equal(w.location.href, ORIGIN + '/', '地址栏只留 pathname + search');

  const out = await settle(w.__mdHandoffPromise);
  assert.equal(out && out.pid, 'p_hand', 'promise 应 resolve 出受让身份');
  assert.deepEqual(calls.map((c) => c.url), ['/api/md/handoff/consume'], '只应发 consume 一次，不得建空会话');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].body, { code: CODE }, 'body 只带 {code}');
  assert.equal(calls[0].credentials, 'same-origin');
  assert.deepEqual(JSON.parse(w.localStorage.getItem('md_session')), { pid: 'p_hand', token: 't_hand' }, 'md_session 应写受让的 {pid, token}');
  assert.equal(w.localStorage.getItem('md_prev_session'), null, '无旧会话时不应写备份');
  assert.ok(consumedEvt && consumedEvt.ok === true && consumedEvt.switched === false, '应派发 mdh:consumed 事件');
});

test('Wave 2 行为：已有另一个 pid 时先备份到 md_prev_session 再切换', async () => {
  const dom = mkDom(ORIGIN + '/#mdh=' + CODE);
  const { w } = harness(dom, () => Promise.resolve({ status: 200, body: { ok: true, data: { pid: 'p_new', token: 't_new', sso_token: null, target: 'recallduel' } } }));
  w.localStorage.setItem('md_session', JSON.stringify({ pid: 'p_old', token: 't_old' }));
  w.eval(read('public/js/md-handoff.js'));
  await settle(w.__mdHandoffPromise);
  assert.deepEqual(JSON.parse(w.localStorage.getItem('md_session')), { pid: 'p_new', token: 't_new' });
  assert.deepEqual(JSON.parse(w.localStorage.getItem('md_prev_session')), { pid: 'p_old', token: 't_old' }, '旧身份必须留档，不能被静默吞掉');
});

test('Wave 2 行为：带 sso_token 时串行消费 /api/auth/sso/consume（一次性）', async () => {
  const dom = mkDom(ORIGIN + '/#mdh=' + CODE);
  const { w, calls } = harness(dom, (rec) => {
    if (rec.url.endsWith('/api/md/handoff/consume')) {
      return Promise.resolve({ status: 200, body: { ok: true, data: { pid: 'p_hand', token: 't_hand', sso_token: 'sso_one_time', target: 'recallduel' } } });
    }
    if (rec.url.endsWith('/api/auth/sso/consume')) {
      return Promise.resolve({ status: 200, body: { uuid: 'u_1' } });
    }
    return Promise.resolve({ status: 404, body: {} });
  });
  w.sessionStorage.setItem('mdh_sso_reloaded', '1'); // 跳过 reload 分支（jsdom 不做导航）
  w.eval(read('public/js/md-handoff.js'));
  await settle(w.__mdHandoffPromise);
  const urls = calls.map((c) => c.url);
  assert.deepEqual(urls, ['/api/md/handoff/consume', '/api/auth/sso/consume']);
  assert.deepEqual(calls[1].body, { token: 'sso_one_time' });
  assert.deepEqual(JSON.parse(w.localStorage.getItem('md_session')), { pid: 'p_hand', token: 't_hand' }, 'SSO 失败与否都不影响 md_session 已落地');
});

test('Wave 2 行为：过期/已用过(400) 与网络异常都 resolve(null)，不 reject、不写 md_session', async () => {
  for (const mode of ['expired', 'network', '503']) {
    const dom = mkDom(ORIGIN + '/#mdh=' + CODE);
    const { w, calls } = harness(dom, () => {
      if (mode === 'network') return Promise.reject(new Error('offline'));
      if (mode === '503') return Promise.resolve({ status: 503, body: { ok: false, error: 'DB_UNAVAILABLE' } });
      return Promise.resolve({ status: 400, body: { ok: false, error: 'INVALID_HANDOFF' } });
    });
    let failedEvt = null;
    w.addEventListener('mdh:failed', (e) => { failedEvt = e.detail; });
    w.eval(read('public/js/md-handoff.js'));
    assert.equal(w.location.hash, '', '失败路径也必须先抹 hash');
    const out = await settle(w.__mdHandoffPromise).catch(() => 'REJECTED');
    assert.notEqual(out, 'REJECTED', mode + '：__mdHandoffPromise 绝不能 reject');
    assert.ok(out === null || out === undefined, mode + '：失败应 resolve 空值回落 ensureSession');
    assert.equal(w.localStorage.getItem('md_session'), null, mode + '：失败不得写入 md_session');
    assert.equal(calls.length, 1, mode + '：只尝试 consume 一次，不重试');
    assert.ok(failedEvt, mode + '：应派发 mdh:failed 供界面提示');
    const st = JSON.parse(w.sessionStorage.getItem('mdh_status_v1') || 'null');
    assert.ok(st && st.ok === false, mode + '：应记失败状态');
  }
});

test('Wave 2 行为：无 #mdh= 时零网络，__mdHandoffPromise 为已 resolve 哨兵', async () => {
  const dom = mkDom(ORIGIN + '/');
  const { w, calls } = harness(dom, () => Promise.resolve({ status: 200, body: {} }));
  w.eval(read('public/js/md-handoff.js'));
  const out = await w.__mdHandoffPromise;
  assert.equal(out, null);
  assert.equal(calls.length, 0, '没有移交码不得发任何请求');
});

test('Wave 2 行为：identity.js 的 ensureSession 等移交落地，不抢先发 POST /api/md/session', async () => {
  const dom = mkDom(ORIGIN + '/');
  let resolveHandoff;
  const handoff = new Promise((r) => { resolveHandoff = r; });
  const { w, calls } = harness(dom, (rec) => {
    if (rec.url === '/api/md/me') return Promise.resolve({ status: 200, body: { data: { name: 'Ann', pid: 'p_hand' } } });
    if (rec.url === '/api/md/session') return Promise.resolve({ status: 200, body: { data: { pid: 'p_EMPTY', token: 't_EMPTY' } } });
    return Promise.resolve({ status: 404, body: {} });
  });
  w.__mdHandoffPromise = handoff;
  w.eval(read('public/shared/identity.js'));
  const meP = w.Identity.me();
  await settle(null);
  await settle(null);
  assert.equal(calls.length, 0, '移交还没落地时不得发任何请求（尤其不能 POST /api/md/session）');

  // 移交落地：先写 md_session，再 resolve
  w.localStorage.setItem('md_session', JSON.stringify({ pid: 'p_hand', token: 't_hand' }));
  resolveHandoff({ pid: 'p_hand', token: 't_hand' });
  const me = await meP;
  assert.equal(me.name, 'Ann');
  assert.equal(me.where, 'server');
  const sessionPosts = calls.filter((c) => c.url === '/api/md/session');
  assert.equal(sessionPosts.length, 0, '受让身份已在手，绝不签发空 pid');
  const readCall = calls.find((c) => c.url === '/api/md/me');
  assert.ok(readCall, '应读 /api/md/me');
  assert.equal(readCall.headers['X-Player-ID'], 'p_hand', '读名字必须用受让的 pid');
  assert.equal(readCall.headers['X-Player-Token'], 't_hand');
});

test('Wave 2 行为：identity.js 在 quiz.duelfolk.com 走 /api/md/* 身份端点而非 /api/account/me', async () => {
  const dom = mkDom('https://quiz.duelfolk.com/games/knowledge-duel/lobby/');
  const { w, calls } = harness(dom, (rec) => {
    if (rec.url === '/api/md/session') return Promise.resolve({ status: 200, body: { data: { pid: 'p_qz', token: 't_qz' } } });
    if (rec.url === '/api/md/me') return Promise.resolve({ status: 200, body: { data: { name: 'QuizPlayer', pid: 'p_qz' } } });
    if (rec.url === '/api/md/me/rename') return Promise.resolve({ status: 200, body: { data: { name: rec.body.name } } });
    return Promise.resolve({ status: 404, body: {} });
  });
  w.eval(read('public/shared/identity.js'));
  assert.equal(w.Identity.site, 'quizduel');
  const meP = w.Identity.me();
  await settle(null);
  await settle(null);
  await settle(null);
  const me = await meP;
  assert.equal(me.name, 'QuizPlayer');
  assert.equal(me.where, 'server');
  assert.ok(!calls.some((c) => c.url.indexOf('/api/account/') === 0), '不得请求 /api/account/*');
  const readCall = calls.find((c) => c.url === '/api/md/me');
  assert.ok(readCall, '应请求 /api/md/me');
  assert.equal(readCall.headers['X-Player-ID'], 'p_qz');
  assert.equal(readCall.headers['X-Player-Token'], 't_qz');

  const saved = await settle(w.Identity.save('NewQz'));
  await settle(null);
  assert.equal(saved.where, 'server');
  assert.equal(w.localStorage.getItem('mm_name'), 'NewQz', '本机昵称键必须是 quiz 使用的 mm_name');
  assert.ok(!w.localStorage.getItem('mp_name'), '不得再写 mathduel 的 mp_name');
  const writeCall = calls.find((c) => c.url === '/api/md/me/rename');
  assert.ok(writeCall, '写昵称必须走 /api/md/me/rename');
  assert.deepEqual(writeCall.body, { name: 'NewQz' });
});
