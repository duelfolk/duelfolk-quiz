/**
 * P1-1：i18n、URL 与文本转义基础工具（从 train.html 内联引擎原样抽离）。
 * 行为与原版完全一致：字典未就绪时 T() 返回第 4 参 fallback 文案而非裸 key（P0-3）。
 */

/** 非空 DOM 查询助手：页面模板固定包含这些节点，集中处理 strictNullChecks */
export function $id(id: string): HTMLElement {
  return document.getElementById(id) as HTMLElement;
}

export function T(key: string, fallback?: string): string {
  try {
    const w = window as any;
    if (w.__t) return w.__t(key, {}, undefined, fallback);
    if (w.t) return w.t(key, {}, undefined, fallback);
    if (w.i18n && w.i18n.t) return w.i18n.t(key, {}, undefined, fallback);
  } catch (e) { /* ignore */ }
  return fallback != null ? fallback : key;
}

export function getLang(): string {
  /* Prefer URL ?lang= (home always passes it into train). i18n may still be
     null when the battle module boots before deferred i18n.js finishes. */
  try {
    const u = new URLSearchParams(location.search).get('lang');
    if (u) {
      const ul = String(u).split('-')[0].toLowerCase();
      if (['en', 'zh', 'ja', 'es', 'fr', 'de'].indexOf(ul) >= 0) return ul;
    }
  } catch (e) { /* ignore */ }
  try {
    const pm = (location.pathname || '').match(/^\/(zh|ja|de|es|fr)(\/|$)/);
    if (pm) return pm[1];
  } catch (e) { /* ignore */ }
  try {
    const iw = (window as any).i18n;
    if (iw && iw.getLang) {
      const il = iw.getLang();
      if (il) return String(il).split('-')[0].toLowerCase();
    }
  } catch (e) { /* ignore */ }
  return 'en';
}

const SUPPORTED_LANGS = ['en', 'zh', 'ja', 'es', 'fr', 'de'];

function normLang(v: unknown): string {
  const s = String(v || '').split('-')[0].toLowerCase();
  return SUPPORTED_LANGS.indexOf(s) >= 0 ? s : '';
}

function urlOrPathLang(): string {
  try {
    const u = new URLSearchParams(location.search).get('lang');
    const ul = normLang(u);
    if (ul) return ul;
  } catch (e) { /* ignore */ }
  try {
    const pm = (location.pathname || '').match(/^\/(zh|ja|de|es|fr)(\/|$)/);
    if (pm) return pm[1];
  } catch (e) { /* ignore */ }
  return '';
}

/** i18n 字典未就绪时的超时兜底：navigator.language → 本地存储偏好 → en（绝不盲目给 en 开局） */
export function langFromNavigator(): string {
  try {
    const nl = normLang((typeof navigator !== 'undefined' && navigator.language) || '');
    if (nl) return nl;
  } catch (e) { /* ignore */ }
  try {
    if (typeof localStorage !== 'undefined') {
      const sl = normLang(localStorage.getItem('memoryduel_lang') || localStorage.getItem('lang') || '');
      if (sl) return sl;
    }
  } catch (e) { /* ignore */ }
  return 'en';
}

function readyLangOrNull(): string {
  try {
    const w = window as any;
    const readyAttr = document.documentElement && document.documentElement.getAttribute('data-i18n-ready');
    if (readyAttr === 'true' || (w.i18n && w.i18n.getLang && w.i18n.getLang())) {
      const il = w.i18n && w.i18n.getLang ? normLang(w.i18n.getLang()) : '';
      if (il) return il;
      const qw = w.MemoryDuelQuiz;
      const ql = qw && qw.getLang ? normLang(qw.getLang()) : '';
      if (ql) return ql;
      return normLang(document.documentElement.lang) || langFromNavigator();
    }
  } catch (e) { /* ignore */ }
  return '';
}

/**
 * E1-01：开局前等待界面字典就绪，避免 i18n.currentLang 仍为 null 时拿 'en' 抢跑拉英文题库。
 * 优先级：显式 ?lang=/路径前缀（立即返回）→ 已就绪的 i18n:ready / data-i18n-ready="true" → 超时(默认 1500ms) navigator.language 兜底。
 */
export function awaitI18nLang(timeoutMs = 1500): Promise<string> {
  const explicit = urlOrPathLang();
  if (explicit) return Promise.resolve(explicit);
  const already = readyLangOrNull();
  if (already) return Promise.resolve(already);

  return new Promise((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    const finish = (val: string) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (poll) clearInterval(poll);
      try { window.removeEventListener('i18n:ready', onReady); } catch (e) { /* ignore */ }
      resolve(val || langFromNavigator());
    };
    const onReady = (e?: Event) => {
      const det = (e as CustomEvent | undefined)?.detail as { lang?: string } | undefined;
      const l = normLang(det && det.lang) || readyLangOrNull();
      finish(l || langFromNavigator());
    };
    try { window.addEventListener('i18n:ready', onReady); } catch (e) { /* ignore */ }
    // 兜底轮询 dataset.i18nReady（兼容事件先于监听器触发或测试环境只改属性的场景）
    try {
      poll = setInterval(() => {
        const l = readyLangOrNull();
        if (l) finish(l);
      }, 80);
    } catch (e) { /* ignore */ }
    timer = setTimeout(() => finish(langFromNavigator()), timeoutMs);
    const again = readyLangOrNull();
    if (again) finish(again);
  });
}

export function zhOnly(zh: string, en?: string): string {
  return getLang() === 'zh' ? zh : (en || zh);
}

export function homeUrl(): string {
  try {
    const pm = (location.pathname || '').match(/^\/(zh|ja|de|es|fr)(\/|$)/);
    if (pm) return '/' + pm[1] + '/';
  } catch (e) { /* ignore */ }
  return '/';
}

export function escHtml(s: unknown): string {
  const map: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => map[c]);
}

export function shuffleArr<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}
