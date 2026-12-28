/**
 * E1-05 · Train 对局舞台系统 chrome（theme-color 与 PWA manifest）同步模块。
 *
 * 契约边界：
 *  - 不改 public/train.html 静态 <meta name="theme-color" content="#F4F5F9">（align-tokens 测试锁定）；
 *  - 不改任何 manifest*.webmanifest JSON 内容与 theme_color（p7-arena-train / arena-t9 测试锁定）；
 *  - 不写公共 i18n 词典（dictVersion 保持 94）。
 *
 * 行为：
 *  - 进入 Train 对局舞台（body.md-arena-on / #battleStage.active 且路径在 /train 下）时把
 *    meta[name="theme-color"] 同步为舞台背景色 #0B0E1E；离开舞台 / popstate 离开 / pagehide 时恢复原值；
 *    pageshow（含 bfcache 恢复）幂等重同步。
 *  - link[rel="manifest"] 按当前界面语言指向对应已存在的 manifest.<lang>.webmanifest（六语齐全），
 *    未知语言回退 manifest.en.webmanifest；监听 i18n:ready / i18n:change 与 <html lang> 变化。
 */

export const STAGE_THEME_COLOR = '#0B0E1E';
export const DEFAULT_LOBBY_THEME_COLOR = '#F4F5F9';
export const SUPPORTED_MANIFEST_LANGS = ['zh', 'en', 'ja', 'es', 'fr', 'de'] as const;

export type SupportedManifestLang = (typeof SUPPORTED_MANIFEST_LANGS)[number];

/** 把任意语言标签（如 zh-CN / ja / 未知值）映射到仓库已存在的 manifest 路径。 */
export function manifestPathForLang(lang: unknown): string {
  const raw = typeof lang === 'string' ? lang.trim().toLowerCase() : '';
  const short = raw.split(/[-_]/)[0] || '';
  return (SUPPORTED_MANIFEST_LANGS as readonly string[]).includes(short)
    ? `/manifest.${short}.webmanifest`
    : '/manifest.en.webmanifest';
}

export function isSupportedManifestLang(short: string): short is SupportedManifestLang {
  return (SUPPORTED_MANIFEST_LANGS as readonly string[]).includes(short);
}

/** 判断给定路径与 body class 下是否应使用深色舞台 theme-color（纯函数便于单测）。 */
export function shouldUseStageThemeColor(pathname: string, arenaBodyClass: boolean, stageActiveClass: boolean): boolean {
  const onTrainPath = /\/train(?:\.html)?$/.test(pathname || '') || (pathname || '').startsWith('/train/');
  return !!onTrainPath && (arenaBodyClass || stageActiveClass);
}

let chromeInitialized = false;

export function initTrainStageChrome(): void {
  if (chromeInitialized || typeof window === 'undefined' || typeof document === 'undefined') return;
  chromeInitialized = true;

  let meta = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
  if (!meta) {
    meta = document.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    document.head.appendChild(meta);
  }
  const savedOriginal = meta.getAttribute('content') || DEFAULT_LOBBY_THEME_COLOR;
  let manifestLink = document.querySelector('link[rel="manifest"]') as HTMLLinkElement | null;

  const currentLang = (evt?: Event | null): string => {
    const detail = (evt as CustomEvent | undefined)?.detail;
    if (detail && typeof detail.lang === 'string' && detail.lang) return detail.lang;
    try {
      const w = window as unknown as { i18n?: { getLang?: () => string | null } };
      const fromI18n = w.i18n && typeof w.i18n.getLang === 'function' ? w.i18n.getLang() : null;
      if (fromI18n) return fromI18n;
    } catch (_) { /* ignore */ }
    const htmlLang = document.documentElement.getAttribute('lang') || '';
    if (htmlLang) return htmlLang;
    try {
      const q = new URLSearchParams(location.search).get('lang');
      if (q) return q;
    } catch (_) { /* ignore */ }
    return 'en';
  };

  const syncManifest = (evt?: Event | null): void => {
    manifestLink = document.querySelector('link[rel="manifest"]') as HTMLLinkElement | null;
    if (!manifestLink) return;
    const href = manifestPathForLang(currentLang(evt));
    if (manifestLink.getAttribute('href') !== href) {
      manifestLink.setAttribute('href', href);
    }
  };

  const syncThemeColor = (): void => {
    if (!meta) return;
    const stage = document.getElementById('battleStage');
    const active = shouldUseStageThemeColor(
      location.pathname || '',
      document.body.classList.contains('md-arena-on'),
      !!(stage && stage.classList.contains('active')),
    );
    const next = active ? STAGE_THEME_COLOR : savedOriginal;
    if (meta.getAttribute('content') !== next) {
      meta.setAttribute('content', next);
    }
  };

  const syncAll = (evt?: Event | null): void => {
    syncThemeColor();
    syncManifest(evt);
  };

  // i18n 生命周期与 html lang 属性同步 manifest
  window.addEventListener('i18n:ready', syncAll);
  window.addEventListener('i18n:change', syncAll);

  // 路由 / bfcache 幂等处理：pagehide 先还原原值（保证存入 bfcache 的 HTML 快照是浅色），pageshow 再按现场重同步
  window.addEventListener('pagehide', () => {
    if (meta) meta.setAttribute('content', savedOriginal);
  });
  window.addEventListener('pageshow', () => { syncAll(); });
  window.addEventListener('popstate', () => {
    syncAll();
    window.setTimeout(() => syncAll(), 0);
  });
  window.addEventListener('hashchange', () => syncAll());

  // body.md-arena-on / #battleStage.active / <html lang> 变化时幂等同步
  if (typeof MutationObserver !== 'undefined') {
    try {
      const bodyObs = new MutationObserver(() => syncThemeColor());
      if (document.body) bodyObs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
      const stageEl = document.getElementById('battleStage');
      if (stageEl) bodyObs.observe(stageEl, { attributes: true, attributeFilter: ['class'] });
      const htmlObs = new MutationObserver(() => syncAll());
      htmlObs.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    } catch (_) { /* observer 不可用时仍由事件监听覆盖 */ }
  }

  syncAll();
}
