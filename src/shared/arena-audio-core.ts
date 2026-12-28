/**
 * arena-audio-core.ts · E5-03 分级音效与触感「零 DOM / 零 WebAudio 副作用」纯参数核心
 * 三站（BoardDuel / NumeriDuel / RecallDuel）src/shared/arena-audio-core.ts 字节一致。
 * - 所有单音 durSec ≤ 0.08s（80ms），包络使用柔和指数曲线，exponentialRamp 终值恒为 0.0001（禁止到 0）
 * - 主增益总线 FEEDBACK_MASTER_GAIN = 0.08，单声部峰值 peak ≤ 0.65，叠加仍保持克制
 * - 触感节奏：轻点 8ms、成功 [10,30,10]ms、错误 [20,40,20]ms
 * - iOS 无 Vibration API 视觉补偿：120ms 弹簧缩放 1 → 0.97 → 1.02 → 1（reduced-motion 跳过）
 */

export type FeedbackSoundKind = 'place' | 'success' | 'combo' | 'error' | 'win' | 'start';

export interface ToneSpec {
  type: OscillatorType;
  f0: number;
  f1: number;
  delaySec: number;
  durSec: number;
  peak: number;
  attackSec: number;
}

export const FEEDBACK_MASTER_GAIN = 0.08;
export const FEEDBACK_MAX_TONE_MS = 80;
export const FEEDBACK_WIN_TOTAL_LIMIT_MS = 400;
export const FEEDBACK_SPRING_DURATION_MS = 120;
export const FEEDBACK_SPRING_KEYFRAMES: ReadonlyArray<{ transform: string; offset?: number }> = Object.freeze([
  Object.freeze({ transform: 'scale(1)' }),
  Object.freeze({ transform: 'scale(0.97)', offset: 0.35 }),
  Object.freeze({ transform: 'scale(1.02)', offset: 0.7 }),
  Object.freeze({ transform: 'scale(1)' }),
]);
export const FEEDBACK_SPRING_SCALE_STOPS: readonly number[] = Object.freeze([1, 0.97, 1.02, 1]);

/** 小调五声音阶（小三度/大二度交替：0,3,5,7,10 + 八度延伸），连击数越大音高越高 */
export const COMBO_PENTATONIC_SEMITONES: readonly number[] = Object.freeze([
  0, 3, 5, 7, 10, 12, 15, 17, 19, 22, 24, 27,
]);

const C5_HZ = 523.25;

const PLACE_NOTES: readonly ToneSpec[] = Object.freeze([
  Object.freeze({ type: 'triangle' as OscillatorType, f0: 600, f1: 300, delaySec: 0, durSec: 0.03, peak: 0.65, attackSec: 0.003 }),
]);

const SUCCESS_NOTES: readonly ToneSpec[] = Object.freeze([
  // 上行大三度（+4 半音，C5 → E5），每音 70/75ms ≤ 80ms
  Object.freeze({ type: 'triangle' as OscillatorType, f0: C5_HZ, f1: C5_HZ, delaySec: 0, durSec: 0.07, peak: 0.55, attackSec: 0.005 }),
  Object.freeze({ type: 'triangle' as OscillatorType, f0: 659.25, f1: 659.25, delaySec: 0.065, durSec: 0.075, peak: 0.6, attackSec: 0.005 }),
]);

const ERROR_NOTES: readonly ToneSpec[] = Object.freeze([
  // 低频柔和双脉冲（sine 而非方波/锯齿波，不刺耳），每脉冲 ≤ 60ms
  Object.freeze({ type: 'sine' as OscillatorType, f0: 196, f1: 147, delaySec: 0, durSec: 0.055, peak: 0.6, attackSec: 0.01 }),
  Object.freeze({ type: 'sine' as OscillatorType, f0: 165, f1: 123.47, delaySec: 0.085, durSec: 0.06, peak: 0.55, attackSec: 0.01 }),
]);

const WIN_NOTES: readonly ToneSpec[] = Object.freeze([
  // C 大三和弦琶音 C5 → E5 → G5 → C6，总长 265ms（< 400ms），单音均 70ms
  Object.freeze({ type: 'triangle' as OscillatorType, f0: 523.25, f1: 523.25, delaySec: 0, durSec: 0.07, peak: 0.52, attackSec: 0.005 }),
  Object.freeze({ type: 'triangle' as OscillatorType, f0: 659.25, f1: 659.25, delaySec: 0.065, durSec: 0.07, peak: 0.55, attackSec: 0.005 }),
  Object.freeze({ type: 'triangle' as OscillatorType, f0: 783.99, f1: 783.99, delaySec: 0.13, durSec: 0.07, peak: 0.58, attackSec: 0.005 }),
  Object.freeze({ type: 'triangle' as OscillatorType, f0: 1046.5, f1: 1046.5, delaySec: 0.195, durSec: 0.07, peak: 0.62, attackSec: 0.005 }),
]);

const START_NOTES: readonly ToneSpec[] = Object.freeze([
  Object.freeze({ type: 'sine' as OscillatorType, f0: 587.33, f1: 587.33, delaySec: 0, durSec: 0.06, peak: 0.5, attackSec: 0.006 }),
]);

export function isFeedbackSoundKind(v: unknown): v is FeedbackSoundKind {
  return v === 'place' || v === 'success' || v === 'combo' || v === 'error' || v === 'win' || v === 'start';
}

/** 连击音高：随 combo 递增的小调五声音阶频率（Hz），combo<1 按 1 处理 */
export function comboPitchHz(combo: number): number {
  const n = Number.isFinite(combo) ? Math.floor(combo) : 1;
  const idx = Math.min(COMBO_PENTATONIC_SEMITONES.length - 1, Math.max(0, n - 1));
  return C5_HZ * Math.pow(2, COMBO_PENTATONIC_SEMITONES[idx] / 12);
}

export function getToneNotes(kind: FeedbackSoundKind, combo = 1): ToneSpec[] {
  if (kind === 'place') return PLACE_NOTES.map((n) => ({ ...n }));
  if (kind === 'success') return SUCCESS_NOTES.map((n) => ({ ...n }));
  if (kind === 'error') return ERROR_NOTES.map((n) => ({ ...n }));
  if (kind === 'win') return WIN_NOTES.map((n) => ({ ...n }));
  if (kind === 'start') return START_NOTES.map((n) => ({ ...n }));
  const hz = comboPitchHz(combo);
  return [{ type: 'triangle', f0: hz, f1: hz, delaySec: 0, durSec: 0.075, peak: 0.6, attackSec: 0.005 }];
}

/** 该音效最后一个音符结束的总毫秒数 */
export function getToneTotalMs(kind: FeedbackSoundKind, combo = 1): number {
  return getToneNotes(kind, combo).reduce((max, n) => Math.max(max, (n.delaySec + n.durSec) * 1000), 0);
}

export function getVibrationPattern(kind: FeedbackSoundKind): number | number[] {
  if (kind === 'place' || kind === 'start') return 8;
  if (kind === 'error') return [20, 40, 20];
  return [10, 30, 10];
}

export function canVibrateNavigator(navLike: unknown): boolean {
  try {
    if (!navLike || (typeof navLike !== 'object' && typeof navLike !== 'function')) return false;
    return 'vibrate' in (navLike as object) && typeof (navLike as { vibrate?: unknown }).vibrate === 'function';
  } catch {
    return false;
  }
}

export interface ReducedMotionSignals {
  attrMotion?: string | null;
  lsMotion?: string | null;
  mediaReduce?: boolean;
}

export function detectReducedMotionSignals(signals: ReducedMotionSignals): boolean {
  return signals.attrMotion === 'reduced' || signals.lsMotion === 'reduced' || signals.mediaReduce === true;
}

export function readReducedMotionEnv(winLike: unknown, docLike?: unknown): boolean {
  try {
    const w = winLike as { matchMedia?: (q: string) => { matches?: boolean }; localStorage?: { getItem?: (k: string) => string | null } } | null | undefined;
    const d = docLike as { documentElement?: { getAttribute?: (k: string) => string | null; dataset?: { motion?: string } } } | null | undefined;
    const de = d && d.documentElement;
    const attrMotion = de && typeof de.getAttribute === 'function' ? de.getAttribute('data-motion') : (de && de.dataset ? de.dataset.motion : null);
    let lsMotion: string | null = null;
    try { lsMotion = w && w.localStorage && typeof w.localStorage.getItem === 'function' ? w.localStorage.getItem('arena-motion') : null; } catch { lsMotion = null; }
    let mediaReduce = false;
    try { mediaReduce = Boolean(w && typeof w.matchMedia === 'function' && w.matchMedia('(prefers-reduced-motion: reduce)')?.matches); } catch { mediaReduce = false; }
    return detectReducedMotionSignals({ attrMotion, lsMotion, mediaReduce });
  } catch {
    return false;
  }
}

export function readHapticsEnabledEnv(winLike: unknown): boolean {
  try {
    const w = winLike as { localStorage?: { getItem?: (k: string) => string | null } } | null | undefined;
    if (!w || !w.localStorage || typeof w.localStorage.getItem !== 'function') return true;
    return w.localStorage.getItem('arena-haptics') !== 'off';
  } catch {
    return true;
  }
}

export interface FeedbackEnvSignals {
  canVibrate: boolean;
  hapticsEnabled: boolean;
  soundEnabled: boolean;
  reducedMotion: boolean;
  hasUserGesture: boolean;
  pageHidden: boolean;
}

export interface FeedbackPlan {
  kind: FeedbackSoundKind;
  notes: ToneSpec[];
  playSound: boolean;
  vibrate: number | number[] | null;
  spring: boolean;
}

/** 纯决策函数：同一环境信号下必然产出同一动作计划，便于单测与线上验收审计 */
export function computeFeedbackPlan(kind: FeedbackSoundKind, env: FeedbackEnvSignals, combo = 1): FeedbackPlan {
  const playSound = Boolean(env.soundEnabled && env.hasUserGesture && !env.pageHidden);
  const vibrate = env.canVibrate && env.hapticsEnabled && !env.reducedMotion ? getVibrationPattern(kind) : null;
  // 不支持 navigator.vibrate 的平台（如 iOS Safari）自动走 120ms 弹簧视觉补偿；reduced-motion 绝不缩放
  const spring = !env.canVibrate && !env.reducedMotion;
  return { kind, notes: getToneNotes(kind, combo), playSound, vibrate, spring };
}

/** 诚实说明：不承诺绕过 iOS 静音拨片 / 系统静音策略 */
export function formatSystemAudioNote(lang: unknown): string {
  const short = String(lang || 'en').toLowerCase().split(/[-_]/)[0];
  if (short === 'zh') return '声音跟随系统设置';
  if (short === 'ja') return 'サウンドはシステム設定に従います';
  if (short === 'es') return 'El sonido sigue la configuración del sistema';
  if (short === 'fr') return 'Le son suit les réglages système';
  if (short === 'de') return 'Ton folgt den Systemeinstellungen';
  return 'Sound follows system settings';
}
