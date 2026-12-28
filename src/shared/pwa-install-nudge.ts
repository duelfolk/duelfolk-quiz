/**
 * pwa-install-nudge.ts · T9 结算页非阻断 PWA 安装提示（RecallDuel）
 */

import {
  PWA_DISMISS_STORAGE_KEY,
  PWA_DISMISS_WINDOW_MS,
  isDismissedRecently as sharedIsDismissedRecently,
  shouldShowInstallPrompt as sharedShouldShowInstallPrompt,
  isIosDevice as sharedIsIosDevice,
  isStandaloneEnv as sharedIsStandaloneEnv,
  isProtectedInviteLanding as sharedIsProtectedInviteLanding,
  readDismissedTimestamp as sharedReadDismissedTimestamp,
  writeDismissedTimestamp as sharedWriteDismissedTimestamp,
  createInstallPromptStore,
} from '../../public/shared/install-prompt-store.ts';

export const PWA_INSTALL_DISMISS_KEY = PWA_DISMISS_STORAGE_KEY;
export const PWA_INSTALL_DISMISS_MS = PWA_DISMISS_WINDOW_MS;

export type InstallLang = 'en' | 'zh' | 'ja' | 'es' | 'fr' | 'de';

export function normalizeInstallLang(raw: unknown): InstallLang {
  const s = String(raw || '').trim().toLowerCase().slice(0, 2);
  return s === 'zh' || s === 'ja' || s === 'es' || s === 'fr' || s === 'de' ? s : 'en';
}

export function isIosDevice(nav: { userAgent?: string; platform?: string; maxTouchPoints?: number } | null | undefined): boolean {
  return sharedIsIosDevice(nav);
}

export function isStandaloneMode(win: any): boolean {
  return sharedIsStandaloneEnv(win);
}

export function isProtectedInviteLanding(loc: { search?: string; pathname?: string } | null | undefined): boolean {
  return sharedIsProtectedInviteLanding(loc);
}

export function isDismissedRecently(dismissedAt: number | null | undefined, now: number, windowMs = PWA_INSTALL_DISMISS_MS): boolean {
  return sharedIsDismissedRecently(dismissedAt, now, windowMs);
}

export interface ShouldShowInstallInput {
  standalone: boolean;
  protectedLanding: boolean;
  completedGames: number;
  dismissedAt?: number | null;
  now: number;
  installedThisSession?: boolean;
}

export function shouldShowInstallPrompt(input: ShouldShowInstallInput): boolean {
  return sharedShouldShowInstallPrompt(input);
}

export interface InstallNudgeCopy { message: string; actionLabel: string; closeLabel: string; regionLabel: string; }

const PITCH_MAP: Record<InstallLang, string> = {
  en: 'Add RecallDuel to your home screen for a faster, full-screen launch.',
  zh: '把 RecallDuel 添加到主屏幕，随时全屏快速开局。',
  ja: 'RecallDuel をホーム画面に追加して、すぐに全画面で起動できます。',
  es: 'Añade RecallDuel a tu pantalla de inicio para abrirlo a pantalla completa.',
  fr: 'Ajoutez RecallDuel à votre écran d’accueil pour un lancement plein écran.',
  de: 'RecallDuel zum Startbildschirm hinzufügen – direkt im Vollbild spielen.',
};
const HINT_MAP: Record<InstallLang, string> = {
  en: 'Tip: open your browser menu and choose “Add to Home screen” to install.',
  zh: '提示：可通过浏览器菜单选择“添加到主屏幕”安装。',
  ja: 'ヒント：ブラウザのメニューから「ホーム画面に追加」を選択してください。',
  es: 'Consejo: abre el menú del navegador y elige «Añadir a pantalla de inicio».',
  fr: 'Astuce : ouvrez le menu du navigateur puis « Ajouter à l’écran d’accueil ».',
  de: 'Tipp: Im Browser-Menü „Zum Startbildschirm hinzufügen“ wählen.',
};
const IOS_HINT_MAP: Record<InstallLang, string> = {
  en: 'Tip: tap Share, then “Add to Home Screen”.',
  zh: '提示：点击分享按钮，再选择“添加到主屏幕”。',
  ja: 'ヒント：共有ボタンから「ホーム画面に追加」を選んでください。',
  es: 'Consejo: toca Compartir y luego «Añadir a pantalla de inicio».',
  fr: 'Astuce : touchez Partager puis « Sur l’écran d’accueil ».',
  de: 'Tipp: Auf „Teilen“ tippen, dann „Zum Home-Bildschirm“.',
};
const ACTION_MAP: Record<InstallLang, string> = {
  en: 'Install', zh: '安装', ja: 'インストール', es: 'Instalar', fr: 'Installer', de: 'Installieren',
};
const CLOSE_MAP: Record<InstallLang, string> = {
  en: 'Close', zh: '关闭', ja: '閉じる', es: 'Cerrar', fr: 'Fermer', de: 'Schließen',
};
const REGION_MAP: Record<InstallLang, string> = {
  en: 'App install suggestion', zh: '应用安装提示', ja: 'アプリ追加の提案', es: 'Sugerencia de instalación', fr: 'Suggestion d’installation', de: 'Installationsvorschlag',
};

export function getInstallNudgeCopy(langRaw: unknown, canPrompt: boolean, ios: boolean): InstallNudgeCopy {
  const lang = normalizeInstallLang(langRaw);
  return {
    message: canPrompt ? PITCH_MAP[lang] : (ios ? IOS_HINT_MAP[lang] : HINT_MAP[lang]),
    actionLabel: ACTION_MAP[lang],
    closeLabel: CLOSE_MAP[lang],
    regionLabel: REGION_MAP[lang],
  };
}

export function readDismissedAt(storage: { getItem(k: string): string | null } | null | undefined): number | null {
  return sharedReadDismissedTimestamp(storage, PWA_INSTALL_DISMISS_KEY);
}

export function writeDismissedAt(storage: { setItem(k: string, v: string): void } | null | undefined, now: number): void {
  sharedWriteDismissedTimestamp(storage, now, PWA_INSTALL_DISMISS_KEY);
}

export interface PwaResultHost { container: HTMLElement; appendTarget: HTMLElement; }
export interface PwaInstallNudgeOptions { win?: Window; doc?: Document; variant?: 'dark' | 'light'; resolveHost?: (doc: Document) => PwaResultHost | null; }
export interface PwaInstallNudgeHandle { refresh(): void; isShown(): boolean; hasDeferredPrompt(): boolean; destroy(): void; }

const instanceMap = new WeakMap<Window, PwaInstallNudgeHandle>();

function isVisibleElement(el: Element | null, win: Window): boolean {
  if (!el) return false;
  const he = el as HTMLElement;
  if (he.hidden || he.getAttribute('hidden') !== null) return false;
  try {
    const cs = win.getComputedStyle(he);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  } catch { /* ignore */ }
  return true;
}

export function defaultMResolveHost(doc: Document, win?: Window): PwaResultHost | null {
  const w = win || (typeof window !== 'undefined' ? window : undefined);
  if (!w) return null;
  const card = doc.getElementById('battleCard') as HTMLElement | null;
  if (card && isVisibleElement(card, w)) {
    const res = card.querySelector('.battle-result') as HTMLElement | null;
    if (res && isVisibleElement(res, w)) return { container: res, appendTarget: res };
  }
  const bdRes = doc.getElementById('bd-result') as HTMLElement | null;
  if (bdRes && isVisibleElement(bdRes, w)) return { container: bdRes, appendTarget: bdRes };
  return null;
}

function injectNudgeStyles(doc: Document, variant: 'dark' | 'light'): void {
  if (doc.querySelector('style[data-pwa-install-style]')) return;
  const st = doc.createElement('style');
  st.setAttribute('data-pwa-install-style', '1');
  const dark = variant === 'dark';
  const bg = dark ? '#171D36' : 'var(--surface,#F8FAFC)';
  const fg = dark ? '#F1F5FF' : 'var(--text,#1E1B39)';
  const muted = dark ? '#B6C2E2' : 'var(--text-muted,#475569)';
  const bd = dark ? 'rgba(148,163,255,.24)' : 'var(--border,rgba(148,163,184,.35))';
  const btnBg = dark ? '#818CF8' : 'var(--primary,#4F46E5)';
  st.textContent = [
    '.pwa-install-nudge{position:static;display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;width:100%;max-width:100%;box-sizing:border-box;margin:14px 0 0;padding:10px 8px 10px 14px;border-radius:14px;border:1px solid ' + bd + ';background:' + bg + ';color:' + fg + ';font-size:13px;line-height:1.4;text-align:left;}',
    '.pwa-nudge-msg{flex:1 1 160px;min-width:0;color:' + muted + ';overflow-wrap:anywhere;word-break:break-word;}',
    '.pwa-nudge-install{flex:0 0 auto;min-height:40px;min-width:44px;padding:0 14px;border:0;border-radius:999px;background:' + btnBg + ';color:#FFFFFF;font:inherit;font-weight:600;cursor:pointer;}',
    '.pwa-nudge-close{flex:0 0 44px;width:44px;height:44px;margin:-8px -6px -8px 0;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:999px;background:transparent;color:' + muted + ';cursor:pointer;}',
    '.pwa-nudge-close svg{width:18px;height:18px;pointer-events:none;}',
  ].join('\n');
  (doc.head || doc.documentElement).appendChild(st);
}

function makeCloseSvg(doc: Document): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p1 = doc.createElementNS(ns, 'path'); p1.setAttribute('d', 'M6 6l12 12');
  const p2 = doc.createElementNS(ns, 'path'); p2.setAttribute('d', 'M18 6L6 18');
  svg.append(p1, p2);
  return svg;
}

export function initPwaInstallNudge(opts: PwaInstallNudgeOptions = {}): PwaInstallNudgeHandle {
  const win = (opts.win ?? (typeof window !== 'undefined' ? window : undefined)) as Window | undefined;
  const doc = (opts.doc ?? win?.document ?? (typeof document !== 'undefined' ? document : undefined)) as Document | undefined;
  const noop: PwaInstallNudgeHandle = { refresh() {}, isShown: () => false, hasDeferredPrompt: () => false, destroy() {} };
  if (!win || !doc || !doc.body) return noop;
  const existing = instanceMap.get(win);
  if (existing) return existing;

  const variant = opts.variant || 'dark';
  const resolveHost = opts.resolveHost || ((d: Document) => defaultMResolveHost(d, win));
  const store = createInstallPromptStore();
  let installedThisSession = false;
  let completedGames = 0;
  let banner: HTMLElement | null = null;
  let msgEl: HTMLElement | null = null;
  let installBtn: HTMLButtonElement | null = null;
  let destroyed = false;
  let scheduled = false;
  let lastAppendTarget: HTMLElement | null = null;

  injectNudgeStyles(doc, variant);

  const currentLang = (): string => {
    try {
      const w = win as unknown as { i18n?: { getLang?: () => string } };
      return String(w.i18n?.getLang?.() || doc.documentElement.getAttribute('lang') || 'en');
    } catch { return 'en'; }
  };

  const removeBanner = (): void => {
    if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
    banner = null; msgEl = null; installBtn = null; lastAppendTarget = null;
  };

  const syncTexts = (): void => {
    if (!banner || !msgEl) return;
    const copy = getInstallNudgeCopy(currentLang(), store.hasDeferred(), isIosDevice(win.navigator));
    if (msgEl.textContent !== copy.message) msgEl.textContent = copy.message;
    if (banner.getAttribute('aria-label') !== copy.regionLabel) banner.setAttribute('aria-label', copy.regionLabel);
    if (installBtn && installBtn.textContent !== copy.actionLabel) installBtn.textContent = copy.actionLabel;
    const closeBtn = banner.querySelector('.pwa-nudge-close') as HTMLButtonElement | null;
    if (closeBtn && closeBtn.getAttribute('aria-label') !== copy.closeLabel) closeBtn.setAttribute('aria-label', copy.closeLabel);
  };

  const runInstall = async (): Promise<void> => {
    if (destroyed) return;
    const ev = store.consume();
    if (!ev) return;
    try {
      await ev.prompt();
      if (ev.userChoice) await ev.userChoice;
    } catch { /* ignore */ } finally {
      store.release();
      removeBanner();
      refreshWithCompletion();
    }
  };

  const buildBanner = (): HTMLElement => {
    const root = doc!.createElement('div');
    root.className = 'pwa-install-nudge';
    root.setAttribute('role', 'region');
    root.setAttribute('data-pwa-install-nudge', '1');
    const msg = doc!.createElement('span');
    msg.className = 'pwa-nudge-msg';
    root.appendChild(msg);
    if (store.hasDeferred()) {
      const btn = doc!.createElement('button');
      btn.type = 'button';
      btn.className = 'pwa-nudge-install';
      btn.addEventListener('click', (e) => { e.stopPropagation(); void runInstall(); });
      root.appendChild(btn);
      installBtn = btn;
    } else {
      installBtn = null;
    }
    const close = doc!.createElement('button');
    close.type = 'button';
    close.className = 'pwa-nudge-close';
    close.appendChild(makeCloseSvg(doc!));
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      writeDismissedAt(win!.localStorage, Date.now());
      removeBanner();
    });
    root.appendChild(close);
    msgEl = msg;
    syncTexts();
    return root;
  };

  const refresh = (): void => {
    if (destroyed) return;
    const host = resolveHost(doc);
    if (!host) { if (banner) removeBanner(); return; }
    const show = shouldShowInstallPrompt({
      standalone: isStandaloneMode(win),
      protectedLanding: isProtectedInviteLanding(win.location),
      completedGames,
      dismissedAt: readDismissedAt(win.localStorage),
      now: Date.now(),
      installedThisSession,
    });
    if (!show) { if (banner) removeBanner(); return; }
    if (banner && banner.isConnected && lastAppendTarget === host.appendTarget && msgEl) {
      const needBtn = store.hasDeferred();
      if (needBtn === Boolean(installBtn)) { syncTexts(); return; }
    }
    removeBanner();
    const el = buildBanner();
    host.appendTarget.appendChild(el);
    banner = el;
    lastAppendTarget = host.appendTarget;
  };

  const schedule = (): void => {
    if (scheduled || destroyed) return;
    scheduled = true;
    Promise.resolve().then(() => { scheduled = false; refresh(); });
  };

  const refreshWithCompletion = (): void => {
    const host = resolveHost(doc);
    if (host) completedGames = Math.max(completedGames, 1);
    refresh();
  };

  const onBeforeInstall = (e: Event): void => { try { e.preventDefault(); } catch { /* noop */ } store.capture(e); schedule(); };
  const onAppInstalled = (): void => { installedThisSession = true; store.markInstalled(); schedule(); };
  const onLang = (): void => { syncTexts(); schedule(); };

  win.addEventListener('beforeinstallprompt', onBeforeInstall);
  win.addEventListener('appinstalled', onAppInstalled);
  win.addEventListener('i18n:change', onLang);
  win.addEventListener('i18n:ready', onLang);

  let observer: MutationObserver | null = null;
  try {
    const MO = (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver || MutationObserver;
    observer = new MO((records: MutationRecord[]) => {
      const b = banner;
      if (b && records.length > 0 && records.every((r) => r.target && (r.target === b || b.contains(r.target)))) return;
      const host = resolveHost(doc);
      if (host) completedGames = Math.max(completedGames, 1);
      schedule();
    });
    observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
  } catch { observer = null; }

  const handle: PwaInstallNudgeHandle = {
    refresh: refreshWithCompletion,
    isShown: () => Boolean(banner && banner.isConnected),
    hasDeferredPrompt: () => store.hasDeferred(),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      removeBanner();
      observer?.disconnect();
      win!.removeEventListener('beforeinstallprompt', onBeforeInstall);
      win!.removeEventListener('appinstalled', onAppInstalled);
      win!.removeEventListener('i18n:change', onLang);
      win!.removeEventListener('i18n:ready', onLang);
      instanceMap.delete(win!);
      try { delete (win as unknown as Record<string, unknown>).__arenaPwaNudge; } catch { /* noop */ }
    },
  };
  instanceMap.set(win, handle);
  try { (win as unknown as Record<string, unknown>).__arenaPwaNudge = handle; } catch { /* noop */ }
  refreshWithCompletion();
  return handle;
}
