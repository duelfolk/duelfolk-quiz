/**
 * arena-more-menu.ts · E2-05 /train 顶栏 ⋯ 原生 Bottom Sheet「对局设置」
 * - Sheet 与遮罩 portal 到 document.body 直接子级，打开时兄弟节点 inert（控制器 bottom-sheet.ts）
 * - 全屏项仅在 Fullscreen API 可用时展示；触感项在无 navigator.vibrate 平台隐藏（不做点了没反应的项）
 * - 行高 ≥52px；开关使用 role="switch"，开启态轨道背景为对局交互强调色 var(--arena-interactive, #4F46E5)
 * - 竞技公平规则（代码与 UI 双重明示）：菜单打开期间不暂停对局倒计时与 AI 出招计时，
 *   与在线对局保持一致的计时语义，Sheet 底部固定文案提示「对局计时持续进行」。
 */
import { arenaEnabled } from './config.ts';
import { getLang } from './i18n.ts';
import { sfxOn, setSfx, unlockSfx, playSfx } from '../shared/sfx.ts';
import { formatSystemAudioNote } from '../shared/arena-audio-core.ts';
import {
  getDeviceCapabilitySnapshot,
  toggleArenaFullscreen,
  isHapticsEnabled,
  setHapticsEnabled,
  hapticTick,
  getMenuStrings,
  MOTION_PREF_STORAGE_KEY,
} from '../shared/device-capabilities.ts';
import { requestArenaLeave } from './arena.ts';
import { createBottomSheet } from './ui/bottom-sheet.ts';
import type { BottomSheetController } from './ui/bottom-sheet.ts';

const MORE_SVG = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5" cy="12" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="19" cy="12" r="1.2" fill="currentColor"/></svg>';

const ICON = {
  sound: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>',
  motion: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/><circle cx="12" cy="12" r="3"/></svg>',
  haptics: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="3" width="10" height="18" rx="2"/><path d="M3 8v8M21 8v8"/></svg>',
  fullscreen: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3"/></svg>',
  rules: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 0 1 5 .3c0 1.7-2.5 2-2.5 3.7"/><path d="M12 17h.01"/></svg>',
  leave: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>',
};

type SheetLang = 'zh' | 'en' | 'ja' | 'es' | 'fr' | 'de';
interface SheetExtraStrings {
  title: string;
  sound: string;
  rules: string;
  leave: string;
  timerNote: string;
}

const EXTRA_STRINGS: Record<SheetLang, SheetExtraStrings> = {
  zh: { title: '对局设置', sound: '音效', rules: '规则说明', leave: '退出对局', timerNote: '菜单打开期间，对局计时持续进行' },
  en: { title: 'Match settings', sound: 'Sound effects', rules: 'How to play', leave: 'Leave match', timerNote: 'The match timer keeps running while this menu is open' },
  ja: { title: '対戦設定', sound: '効果音', rules: 'ルール説明', leave: '対戦を退出', timerNote: 'このメニューを開いている間も対戦タイマーは進みます' },
  es: { title: 'Ajustes de partida', sound: 'Efectos de sonido', rules: 'Reglas', leave: 'Salir de la partida', timerNote: 'El reloj de la partida sigue en marcha con el menú abierto' },
  fr: { title: 'Réglages de la partie', sound: 'Effets sonores', rules: 'Règles du jeu', leave: 'Quitter la partie', timerNote: 'Le chronomètre continue de tourner pendant que le menu est ouvert' },
  de: { title: 'Spiel-Einstellungen', sound: 'Soundeffekte', rules: 'Spielregeln', leave: 'Spiel verlassen', timerNote: 'Der Spieltimer läuft auch bei geöffnetem Menü weiter' },
};

function normLang(raw: unknown): SheetLang {
  const short = String(raw || 'en').toLowerCase().split(/[-_]/)[0];
  return (['zh', 'en', 'ja', 'es', 'fr', 'de'] as SheetLang[]).includes(short as SheetLang) ? (short as SheetLang) : 'en';
}

let initialized = false;

function readStored(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function writeStored(key: string, value: string): void {
  try { window.localStorage.setItem(key, value); } catch { /* ignore */ }
}

export function isSiteMotionReduced(): boolean {
  const stored = readStored(MOTION_PREF_STORAGE_KEY);
  if (stored === 'reduced') return true;
  if (stored === 'full') return false;
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function applySiteMotion(reduced: boolean): void {
  try {
    document.documentElement.dataset.motion = reduced ? 'reduced' : 'full';
  } catch { /* noop */ }
}

export function initArenaMoreMenu(): void {
  if (initialized || !arenaEnabled || typeof document === 'undefined' || !document.body) return;
  const top = document.querySelector('.battle-top') as HTMLElement | null;
  if (!top || document.getElementById('arenaMoreBtn')) return;
  initialized = true;

  applySiteMotion(isSiteMotionReduced());

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'arenaMoreBtn';
  btn.className = 'arena-more-btn';
  btn.innerHTML = MORE_SVG;
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-controls', 'arenaMoreMenu');

  const helpBtn = document.getElementById('kbdHelpBtn');
  if (helpBtn && helpBtn.parentElement === top) top.insertBefore(btn, helpBtn);
  else top.appendChild(btn);

  const menu = document.createElement('div');
  menu.id = 'arenaMoreMenu';
  menu.className = 'arena-more-menu arena-sheet';
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-modal', 'true');
  menu.setAttribute('aria-labelledby', 'arenaSheetTitle');
  menu.hidden = true;
  document.body.appendChild(menu);

  const sheet: BottomSheetController = createBottomSheet({
    panel: menu,
    titleId: 'arenaSheetTitle',
    trigger: btn,
    backdropId: 'arenaMoreBackdrop',
  });

  const closeMenu = (restoreFocus = true): void => sheet.close(restoreFocus);

  const ensureStructure = (): void => {
    menu.textContent = '';

    const handle = document.createElement('div');
    handle.className = 'arena-sheet-handle';
    handle.setAttribute('aria-hidden', 'true');
    const grip = document.createElement('i');
    handle.appendChild(grip);

    const head = document.createElement('div');
    head.className = 'arena-sheet-head';
    const h = document.createElement('h2');
    h.className = 'arena-sheet-title';
    h.id = 'arenaSheetTitle';
    head.appendChild(h);

    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'arena-sheet-body';

    const makeIcon = (svg: string): HTMLElement => {
      const span = document.createElement('span');
      span.className = 'arena-sheet-ico';
      span.setAttribute('aria-hidden', 'true');
      span.innerHTML = svg;
      return span;
    };

    const addSwitchRow = (id: string, iconSvg: string, onToggle: () => void): void => {
      const item = document.createElement('button');
      item.type = 'button';
      item.id = id;
      item.className = 'arena-more-item arena-sheet-row';
      item.setAttribute('role', 'switch');
      item.appendChild(makeIcon(iconSvg));
      const lbl = document.createElement('span');
      lbl.className = 'arena-more-item-label';
      item.appendChild(lbl);
      const track = document.createElement('span');
      track.className = 'arena-sheet-switch';
      track.setAttribute('aria-hidden', 'true');
      const thumb = document.createElement('span');
      thumb.className = 'arena-sheet-switch-thumb';
      track.appendChild(thumb);
      item.appendChild(track);
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        onToggle();
        syncItems();
      });
      bodyWrap.appendChild(item);
    };

    const addActionRow = (id: string, iconSvg: string, onClick: () => void, danger = false): void => {
      const item = document.createElement('button');
      item.type = 'button';
      item.id = id;
      item.className = 'arena-more-item arena-sheet-row arena-sheet-action' + (danger ? ' is-danger' : '');
      item.appendChild(makeIcon(iconSvg));
      const lbl = document.createElement('span');
      lbl.className = 'arena-more-item-label';
      item.appendChild(lbl);
      const chev = document.createElement('span');
      chev.className = 'arena-sheet-chevron';
      chev.setAttribute('aria-hidden', 'true');
      chev.innerHTML = ICON.chevron;
      item.appendChild(chev);
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
      });
      bodyWrap.appendChild(item);
    };

    addSwitchRow('arenaMoreSound', ICON.sound, () => {
      const sb = document.getElementById('arenaSfxBtn') as HTMLButtonElement | null;
      if (sb) sb.click();
      else {
        const next = !sfxOn();
        setSfx(next);
        if (next) { unlockSfx(); playSfx('place'); }
      }
    });
    addSwitchRow('arenaMoreMotion', ICON.motion, () => {
      const next = !isSiteMotionReduced();
      writeStored(MOTION_PREF_STORAGE_KEY, next ? 'reduced' : 'full');
      applySiteMotion(next);
    });
    addSwitchRow('arenaMoreHaptics', ICON.haptics, () => {
      const next = !isHapticsEnabled(window);
      setHapticsEnabled(window, next);
      if (next) hapticTick(window, 12, document);
    });
    addActionRow('arenaMoreFullscreen', ICON.fullscreen, () => {
      closeMenu(false);
      toggleArenaFullscreen(document);
    });
    addActionRow('arenaMoreRules', ICON.rules, () => {
      closeMenu(true);
      const hb = document.getElementById('kbdHelpBtn') as HTMLButtonElement | null;
      if (hb) hb.click();
    });
    addActionRow('arenaMoreLeave', ICON.leave, () => {
      closeMenu(false);
      requestArenaLeave();
    }, true);

    const foot = document.createElement('p');
    foot.className = 'arena-sheet-timer-note';

    menu.appendChild(handle);
    menu.appendChild(head);
    menu.appendChild(bodyWrap);
    menu.appendChild(foot);
  };

  function syncItems(): void {
    const s = getMenuStrings(getLang());
    const ex = EXTRA_STRINGS[normLang(getLang())];
    ensureStructureIfNeeded();

    const setSwitch = (id: string, label: string, on: boolean): void => {
      const el = document.getElementById(id);
      if (!el) return;
      el.setAttribute('aria-checked', String(on));
      const lbl = el.querySelector('.arena-more-item-label');
      if (lbl) lbl.textContent = label;
    };
    const setActionLabel = (id: string, label: string): void => {
      const el = document.getElementById(id);
      if (!el) return;
      const lbl = el.querySelector('.arena-more-item-label');
      if (lbl) lbl.textContent = label;
    };

    setSwitch('arenaMoreSound', ex.sound, sfxOn());
    setSwitch('arenaMoreMotion', s.motion, isSiteMotionReduced());

    const caps = getDeviceCapabilitySnapshot(window, document);
    const h = document.getElementById('arenaMoreHaptics');
    if (h) {
      h.hidden = !caps.canVibrate;
      setSwitch('arenaMoreHaptics', s.haptics, caps.hapticsEnabled);
    }

    const f = document.getElementById('arenaMoreFullscreen');
    if (f) {
      f.hidden = !caps.canFullscreen;
      setActionLabel('arenaMoreFullscreen', document.fullscreenElement ? s.exitFullscreen : s.fullscreen);
    }

    setActionLabel('arenaMoreRules', ex.rules);
    setActionLabel('arenaMoreLeave', ex.leave);
    const title = document.getElementById('arenaSheetTitle');
    if (title) title.textContent = ex.title;
    const note = menu.querySelector('.arena-sheet-timer-note');
    if (note) note.textContent = ex.timerNote + ' · ' + formatSystemAudioNote(normLang(getLang()));

    btn.setAttribute('aria-label', s.more);
    btn.setAttribute('title', s.more);
  }

  let built = false;
  function ensureStructureIfNeeded(): void {
    if (built) return;
    ensureStructure();
    built = true;
  }

  syncItems();

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (sheet.isOpen()) closeMenu(true);
    else {
      syncItems();
      sheet.open();
    }
  });

  document.addEventListener('fullscreenchange', () => { syncItems(); });
  window.addEventListener('i18n:change', syncItems);
  window.addEventListener('i18n:ready', syncItems);
  window.addEventListener('pagehide', () => { closeMenu(false); });
}
