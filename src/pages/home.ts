import { initViewTransitions } from '../shared/view-transition';
import { createHomeRankLoader, localizeRankName } from './home-rank.ts';
import type { RankRow, RankSession, RankViewState } from './home-rank.ts';
/**
 * RecallDuel 首页 · 暖纸皮肤装配层
 * ---------------------------------------------------------------------------
 * 设计稿：design-reference/memoryduel-homepage-papergames.html
 * CSS：   src/styles/home-papergames.css（body.home-v2 作用域）
 *
 * 分工：
 *   · 对战逻辑（模式切换 / 分类 / 匹配 / 房间）由 public/assets/js/home.mjs 负责，
 *     本文件不重复实现，只做皮肤层的三件事：
 *       1. 抽屉导航 + 侧栏收窄
 *       2. 真实排行榜（只读公开周榜，匿名绝不请求需登录的 /api/md/rank）
 *       3. 发布阶段兜底（防 CDN 缓存住带 beta 入口的旧 HTML）
 *
 * 关于 API 基址：本站 CSP 的 connect-src 只有 'self'，account/Quiz 都在同源
 * /api/md/* 下。历史上 index.html 把 window.API_BASE 设成了 api.recallduel.com
 * （跨源，会被 CSP 拦），现在删掉了那个 head 脚本 —— 各处 `window.API_BASE || ''`
 * 自然落到同源请求。
 */

const SHOW_BETA = import.meta.env.VITE_SHOW_BETA === '1';
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

/* ── 1. 阶段兜底 ────────────────────────────────────────────────────── */
if (!SHOW_BETA) {
  document.querySelectorAll<HTMLElement>('[data-stage="beta"]').forEach((el) => el.remove());
}

/* ── 2. 抽屉 / 收窄导航 ─────────────────────────────────────────────── */
function bindNav(): void {
  const burger = $<HTMLButtonElement>('navBurger') ?? $<HTMLButtonElement>('burger');
  const drawer = $('navDrawer');
  const overlay = $('overlay');
  const collapse = $<HTMLButtonElement>('collapse');

  const close = () => {
    document.body.classList.remove('nav-open');
    burger?.setAttribute('aria-expanded', 'false');
    drawer?.setAttribute('hidden', '');
  };

  const open = () => {
    document.body.classList.add('nav-open');
    burger?.setAttribute('aria-expanded', 'true');
    // hidden 属性切换会同步 display，抽屉才真正出现
    drawer?.removeAttribute('hidden');
  };

  // 🔴 2026-10-14 C1：旧抽屉找 #burger/#overlay/.sidebar（重设计首页已无这些元素 → 死代码），
  //    现改为同时驱动新的 #navBurger + #navDrawer，并在移动断点外保证抽屉关闭。
  burger?.addEventListener('click', () => {
    if (document.body.classList.contains('nav-open')) close();
    else open();
  });

  overlay?.addEventListener('click', close);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });
  collapse?.addEventListener('click', () => document.body.classList.toggle('rail'));

  // 抽屉里点任何导航项都收起来，否则在手机上会挡住锚点目标
  // （旧 .sidebar 与新 .nav-drawer 两套都要挂）
  document.querySelectorAll<HTMLAnchorElement>('.sidebar .nav-item, .nav-drawer-in a').forEach((a) => {
    a.addEventListener('click', () => {
      if (window.matchMedia('(max-width: 1119px)').matches) close();
    });
  });

  // 从移动断点放大到桌面时，抽屉必须收起 —— 否则桌面端会留一块遮罩挡住整页
  const mq = window.matchMedia('(min-width: 640px)');
  mq.addEventListener('change', (e) => { if (e.matches) close(); });

  // 页面加载时若已是桌面宽度，直接确保抽屉关闭（防 SSR/缓存 HTML 带 nav-open）
  if (mq.matches) close();
}

/* ── 3. 真实排行榜（E1-08：公开周榜直读，匿名绝不回退需登录的 /rank） ────────────────── */
type Session = RankSession;

const SESSION_KEY = 'md_session';

/* G0-4：首页榜单预览只读 localStorage 已有会话，绝不为了拉榜单给匿名访客新建 session。 */
function readCachedSession(): Session | null {
  try {
    const cached = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null') as Session | null;
    if (cached && cached.pid && cached.token) return cached;
  } catch {
    /* 忽略坏掉的本地缓存 */
  }
  return null;
}

interface I18nLike {
  t?: (key: string, vars?: Record<string, unknown>, lang?: unknown, fallback?: string) => string;
  getLang?: () => string;
}

function tr(key: string, fallback: string): string {
  const i18n = (window as unknown as { i18n?: I18nLike }).i18n;
  try {
    if (i18n && typeof i18n.t === 'function') {
      const v = i18n.t(key, {}, null, fallback);
      if (v && v !== key) return v;
    }
  } catch { /* noop */ }
  return fallback;
}

function currentLang(): string {
  const i18n = (window as unknown as { i18n?: I18nLike }).i18n;
  try {
    if (i18n && typeof i18n.getLang === 'function') {
      const l = String(i18n.getLang() || '').toLowerCase().slice(0, 2);
      if (l) return l;
    }
  } catch { /* noop */ }
  return (document.documentElement.lang || 'en').toLowerCase().slice(0, 2);
}

function setBoardLabel(key: string, fallback: string): void {
  const el = document.getElementById('lbBoardLabel');
  if (!el) return;
  el.setAttribute('data-i18n', key);
  el.textContent = tr(key, fallback);
}

function rowHtml(i: number, p: RankRow): string {
  const cls = ['rank-row'];
  if (i === 0) cls.push('top1');
  if (i === 1) cls.push('top2');
  if (i === 2) cls.push('top3');
  const score = p.points !== undefined ? p.points : (p.rating ?? 0);
  return (
    `<div class="${cls.join(' ')}">` +
    `<span class="rank-no">${i + 1}</span>` +
    `<span class="rank-av"></span>` +
    `<span class="rank-nm"></span>` +
    `<span class="rank-pt">${Number(score)}</span>` +
    `</div>`
  );
}

const rankLoader = createHomeRankLoader({
  fetchImpl: (input, init) => fetch(input, init),
  readSession: () => readCachedSession(),
  clearSession: () => { try { localStorage.removeItem(SESSION_KEY); } catch { /* noop */ } },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  translate: (key, fallback) => tr(key, fallback),
  lang: () => currentLang(),
  onBoardLabel: (key, fallback) => setBoardLabel(key, fallback),
  weeklyUrl: '/api/md/leaderboard/weekly?scope=global&limit=6',
  render: (view: RankViewState) => {
    const list = $('topRankList');
    if (!list) return;
    const head = document.querySelector<HTMLElement>('.ar-board-head');

    if (view.kind === 'rows') {
      if (head) head.hidden = false;
      list.hidden = false;
      list.innerHTML = view.rows.map((p, i) => rowHtml(i, p)).join('');
      list.setAttribute('aria-busy', 'false');
      list.querySelectorAll<HTMLElement>('.rank-row').forEach((el, i) => {
        const name = localizeRankName(view.rows[i]?.name, currentLang()) || `Player ${i + 1}`;
        const nm = el.querySelector('.rank-nm');
        const av = el.querySelector('.rank-av');
        if (nm) nm.textContent = name;
        if (av) av.textContent = name.slice(0, 1).toUpperCase();
      });
      return;
    }

    // login（需登录/空榜引导）或 error（非 401 真实网络/5xx 故障）：均显示本地化文本
    list.hidden = false;
    list.innerHTML = '';
    const div = document.createElement('div');
    div.className = 'rank-empty';
    const span = document.createElement('span');
    span.className = view.kind === 'login' ? 'rank-login-text' : 'rank-error-text';
    span.textContent = view.text;
    div.appendChild(span);
    if (view.kind === 'login') {
      setBoardLabel('home_v3.board_weekly_label', "This week's leaders");
      if (head) head.hidden = false;
      const a = document.createElement('a');
      a.className = 'btn btn-ghost rank-login-cta';
      a.href = '/me/';
      a.style.marginLeft = '10px';
      a.style.padding = '4px 10px';
      a.style.fontSize = '12px';
      a.textContent = tr('home_v2.sign_in', 'Sign in');
      div.appendChild(a);
    }
    list.appendChild(div);
    list.setAttribute('aria-busy', 'false');
  },
});

async function loadRank(): Promise<void> {
  await rankLoader.load();
}

// 语言切换/字典就绪只重绘已缓存文案，绝不重复发请求（防 E1-08 请求瀑布回归）
window.addEventListener('i18n:change', () => rankLoader.rerenderLocalized());
window.addEventListener('i18n:ready', () => rankLoader.rerenderLocalized());

/* ── 4. Online 模式钩子（重设计交付包 README §1 的 ?mode=online 契约） ──
 * 深链 ?mode=online 预激活 Online tab；「Find an online match」CTA 点击也切到 Online。
 * 依赖：home.mjs 先行加载并完成 bindModeToggle（script 顺序保证），这里只需模拟点击。
 */
function bindModeHooks(): void {
  const onlineTab = document.querySelector<HTMLButtonElement>('#modeToggle [data-m="online"]');
  if (!onlineTab) return;
  const activate = () => onlineTab.click();
  /* 深链激活必须等 home.mjs 绑好监听：构建后本模块被 vite 提到 <head>，
     模块按文档顺序执行时 home.mjs（body 末尾）还没跑，立即 click 会落空。 */
  if (new URLSearchParams(location.search).get('mode') === 'online') {
    if (document.readyState === 'complete') activate();
    else window.addEventListener('load', activate, { once: true });
  }
  document.querySelectorAll<HTMLAnchorElement>('a[href="#online"]').forEach((a) => {
    a.addEventListener('click', activate);
  });
}

initViewTransitions();
bindNav();
bindModeHooks();
void loadRank();

/* ── 5. M3（2026-10-01）：教师邀请深链 ?mode=battle&c=XXX&tid=1 ──
 * 教师在 numeriduel.com 控制台生成的 memoryduel 邀请链接
 *   https://www.recallduel.com/?mode=battle&c=ABC123&tid=1
 * 落地到 memoryduel 首页后跳转到 /battle/，query 全保留。
 * 必须发生在 bindModeHooks() 之后（bindNav 已绑好再跳转更稳）。 */
(function deepLinkToBattle() {
  const p = new URLSearchParams(location.search);
  if (p.get('mode') !== 'battle') return;
  if (!p.get('c')) return;                  // 无房间码 → 不跳
  // 一次性跳转，跳完把 URL 改成 /battle/ 让刷新行为一致
  location.replace('/battle' + location.search);
})();
