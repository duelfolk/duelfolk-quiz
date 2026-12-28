/**
 * device-capabilities.ts · T9 Fullscreen / Haptics 能力检测与受控调用（薄适配层，委托共享 capabilities-core）
 */

import {
  CAP_HAPTICS_STORAGE_KEY,
  CAP_MOTION_STORAGE_KEY,
  detectCanFullscreen,
  detectCanVibrate,
  detectPrefersReducedMotion,
  parseHapticsEnabled,
  formatHapticsStoredValue,
  clampHapticDurationMs,
  shouldFireHaptic,
  snapshotCapabilities,
  collectCapabilityEnv,
  type CapabilitySnapshot,
} from '../../public/shared/capabilities-core.ts';

export const HAPTICS_STORAGE_KEY = CAP_HAPTICS_STORAGE_KEY;
export const MOTION_PREF_STORAGE_KEY = CAP_MOTION_STORAGE_KEY;

type WinLike = (Window & typeof globalThis) | Record<string, any> | null | undefined;
type DocLike = Document | Record<string, any> | null | undefined;

export interface DeviceCapabilitySnapshot extends CapabilitySnapshot {
  hapticsEnabled: boolean;
}

export function canUseArenaFullscreen(doc: DocLike): boolean {
  return detectCanFullscreen(doc);
}

export function toggleArenaFullscreen(doc: DocLike): void {
  try {
    if (!doc) return;
    if (doc.fullscreenElement) {
      const exitFn = doc.exitFullscreen;
      if (typeof exitFn === 'function') {
        const p = exitFn.call(doc) as Promise<unknown> | undefined;
        if (p && typeof p.catch === 'function') p.catch(() => undefined);
      }
      return;
    }
    if (!canUseArenaFullscreen(doc)) return;
    const p = (doc.documentElement as HTMLElement).requestFullscreen() as unknown as Promise<unknown> | undefined;
    if (p && typeof p.catch === 'function') p.catch(() => undefined);
  } catch { /* noop */ }
}

export function canUseHaptics(win: WinLike, nav?: Navigator | Record<string, any> | null): boolean {
  try {
    return detectCanVibrate(nav !== undefined ? nav : win?.navigator);
  } catch {
    return false;
  }
}

export function isHapticsEnabled(win: WinLike): boolean {
  try { return parseHapticsEnabled(win?.localStorage?.getItem(HAPTICS_STORAGE_KEY) ?? null); } catch { return true; }
}

export function setHapticsEnabled(win: WinLike, enabled: boolean): void {
  try { win?.localStorage?.setItem(HAPTICS_STORAGE_KEY, formatHapticsStoredValue(enabled)); } catch { /* ignore */ }
}

export function isReducedMotionForHaptics(win: WinLike, doc?: DocLike): boolean {
  try {
    const d: any = doc ?? win?.document;
    const el: any = d?.documentElement;
    const attrMotion = el && typeof el.getAttribute === 'function' ? el.getAttribute('data-motion') : null;
    const dataMotion = el?.dataset?.motion || null;
    let lsMotion: string | null = null;
    try { lsMotion = win?.localStorage?.getItem(MOTION_PREF_STORAGE_KEY) ?? null; } catch { lsMotion = null; }
    let mediaReduce = false;
    try { mediaReduce = typeof win?.matchMedia === 'function' && Boolean(win.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch { mediaReduce = false; }
    return detectPrefersReducedMotion({ attrMotion, dataMotion, lsMotion, mediaReduce });
  } catch { return false; }
}

export function hapticTick(win: WinLike, ms = 12, doc?: DocLike): boolean {
  try {
    if (!shouldFireHaptic({ canVibrate: canUseHaptics(win), hapticsEnabled: isHapticsEnabled(win), reducedMotion: isReducedMotionForHaptics(win, doc) })) return false;
    return Boolean(win?.navigator?.vibrate(clampHapticDurationMs(ms)));
  } catch {
    return false;
  }
}

export function getDeviceCapabilitySnapshot(win: WinLike, doc?: DocLike): DeviceCapabilitySnapshot {
  return {
    ...snapshotCapabilities(collectCapabilityEnv(win, doc ?? win?.document)),
    hapticsEnabled: isHapticsEnabled(win as Window),
  };
}

export type CapLang = 'en' | 'zh' | 'ja' | 'es' | 'fr' | 'de';

export function normalizeCapLang(raw: unknown): CapLang {
  const s = String(raw || '').trim().toLowerCase().slice(0, 2);
  return s === 'zh' || s === 'ja' || s === 'es' || s === 'fr' || s === 'de' ? s : 'en';
}

export function getMenuStrings(langRaw: unknown): { more: string; haptics: string; fullscreen: string; exitFullscreen: string; motion: string } {
  const lang = normalizeCapLang(langRaw);
  const map: Record<CapLang, { more: string; haptics: string; fullscreen: string; exitFullscreen: string; motion: string }> = {
    en: { more: 'More options', haptics: 'Haptic feedback', fullscreen: 'Full screen', exitFullscreen: 'Exit full screen', motion: 'Reduce motion' },
    zh: { more: '更多设置', haptics: '触感反馈', fullscreen: '全屏模式', exitFullscreen: '退出全屏', motion: '减少动效' },
    ja: { more: 'その他の設定', haptics: '触覚フィードバック', fullscreen: '全画面表示', exitFullscreen: '全画面を終了', motion: '動きを減らす' },
    es: { more: 'Más opciones', haptics: 'Vibración háptica', fullscreen: 'Pantalla completa', exitFullscreen: 'Salir de pantalla completa', motion: 'Reducir movimiento' },
    fr: { more: 'Plus d’options', haptics: 'Vibration haptique', fullscreen: 'Plein écran', exitFullscreen: 'Quitter le plein écran', motion: 'Réduire les animations' },
    de: { more: 'Weitere Optionen', haptics: 'Haptisches Feedback', fullscreen: 'Vollbildmodus', exitFullscreen: 'Vollbild beenden', motion: 'Bewegung reduzieren' },
  };
  return map[lang];
}
