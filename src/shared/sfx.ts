/**
 * RecallDuel · 音效开关与兼容入口（E5-03 升级为共享分级 WebAudio 合成器）
 * ------------------------------------------------------------
 * - 开关仍沿用本站既有 localStorage 命名空间，音效/对局 Sheet 开关零改动；
 * - 实际发声、触感分级与 iOS 弹簧视觉补偿统一委托 src/shared/arena-feedback.ts；
 * - AudioContext 严格在首次 pointerdown/touchstart/keydown 用户手势后创建并 resume，
 *   切后台立即 suspend；声音跟随系统设置（不绕过 iOS 静音拨片策略）。
 *
 * 用法（保持 T9 导出签名不变）：
 *   import { playSfx, sfxOn, setSfx, unlockSfx, installSfxUnlock } from '../shared/sfx.ts';
 *   playSfx('place');
 *   setSfx(false);
 */
import { getArenaFeedback, installArenaFeedback, setFeedbackSoundEnabled, emitArenaFeedback } from './arena-feedback.ts';
import type { FeedbackSoundKind } from './arena-audio-core.ts';

const LS_KEY = 'md-sfx';

export type SfxName = 'place' | 'win' | 'lose' | 'start';

/** 历史 wav 资源路径常量（文件保留于 public/sfx 供静态兼容，运行时不再发音频文件请求） */
export const LEGACY_SFX_WAV: Record<SfxName, string> = {
  place: '/sfx/place.wav',
  win: '/sfx/win.wav',
  lose: '/sfx/lose.wav',
  start: '/sfx/start.wav',
};

let enabled = true;

try {
  if (typeof localStorage !== 'undefined') {
    const v = localStorage.getItem(LS_KEY);
    // 只认显式的 '0' —— 缺省即为开（用户没反对过就不要自作主张关掉）
    enabled = v !== '0';
  }
} catch (e) {
  enabled = true;
}

setFeedbackSoundEnabled(enabled);
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  installArenaFeedback();
}

export function sfxOn(): boolean {
  return enabled;
}

export function setSfx(on: boolean): void {
  enabled = Boolean(on);
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(LS_KEY, on ? '1' : '0'); } catch (e) { /* 隐私模式 */ }
  setFeedbackSoundEnabled(enabled);
}

export function unlockSfx(): void {
  if (!enabled) return;
  getArenaFeedback().unlockFromExternal();
}

const LEGACY_TO_FEEDBACK: Record<SfxName, FeedbackSoundKind> = {
  place: 'place',
  start: 'start',
  win: 'win',
  lose: 'error',
};

export function playSfx(name: SfxName): void {
  emitArenaFeedback(LEGACY_TO_FEEDBACK[name] || 'place');
}

/** 常驻解锁安装入口（/train 组合根调用；内部幂等） */
export function installSfxUnlock(): void {
  installArenaFeedback();
}
