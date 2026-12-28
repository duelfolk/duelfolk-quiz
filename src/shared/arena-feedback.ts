/**
 * arena-feedback.ts · E5-03 事件级音效/触感/视觉补偿运行时（纯 TS，零 CSS 依赖，三站字节一致）
 *
 * 平台契约（严格遵守，不做任何绕过）：
 * 1. AudioContext 只在首次真实 pointerdown / touchstart / keydown 捕获阶段手势里创建并 resume；
 *    手势前任何 playSfx/trigger 调用都只静默跳过（绝不 new AudioContext，绝不非手势 resume）。
 * 2. 页面隐藏 visibilitychange 立即停掉全部活跃 Oscillator 并 suspend() AudioContext；回到前台不自动 resume，
 *    等下一次手势再恢复，避免任何 autoplay warning。
 * 3. 主增益总线 masterGain.gain.value 恒为 FEEDBACK_MASTER_GAIN（0.08 ≤ 0.08），包络 exponentialRamp 柔和起落。
 * 4. Oscillator stop 后通过 onended 断开 osc 与 gain 并从 activeVoices 集合移除（另有看门狗兜底回收）。
 * 5. 尊重音效开关（sfx.ts 经 setFeedbackSoundEnabled 同步，关闭瞬间停止全部余音、之后 0 次发声）、
 *    触感开关（localStorage 'arena-haptics'）与减少动效（data-motion / arena-motion / prefers-reduced-motion）。
 * 6. 不支持 navigator.vibrate 的平台（iOS Safari）不调用假震动，自动使用 120ms WAAPI 弹簧缩放补偿。
 *
 * 共享事件钩子：
 * - emitArenaFeedback(kind, opts)：组合根/控制器共享状态变化时调用的统一入口（不写进棋规纯函数）。
 * - document CustomEvent 'arena:feedback'（detail: { kind, combo }）：解耦 DOM 事件总线。
 * - bindArenaFeedbackActions(root, map)：基于 E4-07 delegate 绑定 [data-action] / [data-feedback]。
 */
import {
  FEEDBACK_MASTER_GAIN,
  FEEDBACK_SPRING_DURATION_MS,
  FEEDBACK_SPRING_KEYFRAMES,
  FEEDBACK_SPRING_SCALE_STOPS,
  canVibrateNavigator,
  computeFeedbackPlan,
  formatSystemAudioNote,
  isFeedbackSoundKind,
  readHapticsEnabledEnv,
  readReducedMotionEnv,
} from './arena-audio-core.ts';
import type { FeedbackPlan, FeedbackSoundKind } from './arena-audio-core.ts';
import { delegate } from '../arena/component-core.ts';

interface VoiceEntry {
  osc: OscillatorNode;
  gain: GainNode;
  timer: ReturnType<typeof setTimeout> | null;
  cleaned: boolean;
}

interface AudioContextLike {
  state: string;
  currentTime: number;
  sampleRate: number;
  destination: AudioNode;
  resume?: () => Promise<unknown>;
  suspend?: () => Promise<unknown>;
  close?: () => Promise<unknown>;
  createGain: () => GainNode;
  createOscillator: () => OscillatorNode;
  createBufferSource: () => AudioBufferSourceNode;
  createBuffer: (channels: number, length: number, sampleRate: number) => AudioBuffer;
}

export interface ArenaFeedbackOptions {
  win?: unknown;
  doc?: unknown;
  ctxFactory?: () => AudioContextLike | null;
  soundEnabled?: () => boolean;
}

const DEFAULT_TARGET_SELECTOR = '#battleCard, #bd-board, .s9-board, #cards, #exprStage, [data-arena-surface], main';

let defaultSoundEnabled = true;

function isDocHidden(doc: unknown): boolean {
  try {
    const d = doc as { hidden?: boolean; visibilityState?: string } | null;
    return Boolean(d && (d.hidden === true || d.visibilityState === 'hidden'));
  } catch {
    return false;
  }
}

function resolveLang(winLike: unknown, docLike: unknown): string {
  try {
    const d = docLike as { documentElement?: { lang?: string } } | null | undefined;
    const w = winLike as { navigator?: { language?: string } } | null | undefined;
    return (d && d.documentElement && d.documentElement.lang) || (w && w.navigator && w.navigator.language) || 'en';
  } catch {
    return 'en';
  }
}

function unrefTimer(t: ReturnType<typeof setTimeout>): void {
  try {
    const maybe = t as unknown as { unref?: () => void };
    if (maybe && typeof maybe.unref === 'function') maybe.unref();
  } catch { /* browser timer number */ }
}

export class ArenaFeedbackController {
  private win: unknown;
  private doc: unknown;
  private ctxFactory?: () => AudioContextLike | null;
  private soundEnabledFn?: () => boolean;

  private ctx: AudioContextLike | null = null;
  private masterGain: GainNode | null = null;
  private unlockedKickCtx: AudioContextLike | null = null;
  private activeVoices = new Set<VoiceEntry>();

  private installed = false;
  private soundEnabledOverride: boolean | null = null;

  private hasUserGesture = false;
  private ctxCreations = 0;
  private resumeCalls = 0;
  private suspendCalls = 0;
  private startedOsc = 0;
  private disconnectedOsc = 0;
  private skippedMuted = 0;
  private skippedBeforeGesture = 0;
  private eventsEmitted = 0;
  private vibrateCalls = 0;
  private vibratePatterns: Array<number | number[]> = [];
  private springCalls = 0;
  private lastSpringMs = 0;
  private soundsByKind: Record<string, number> = {};

  constructor(opts: ArenaFeedbackOptions = {}) {
    this.win = opts.win !== undefined ? opts.win : (typeof window !== 'undefined' ? window : null);
    this.doc = opts.doc !== undefined ? opts.doc : (typeof document !== 'undefined' ? document : null);
    this.ctxFactory = opts.ctxFactory;
    this.soundEnabledFn = opts.soundEnabled;
  }

  private isSoundEnabled(): boolean {
    if (this.soundEnabledOverride !== null) return this.soundEnabledOverride;
    if (this.soundEnabledFn) {
      try { return Boolean(this.soundEnabledFn()); } catch { return false; }
    }
    return defaultSoundEnabled;
  }

  /** 由 sfx.ts setSfx 同步：关闭音效立即停掉余音；重新开启后恢复 */
  setEnabled(on: boolean): void {
    this.soundEnabledOverride = Boolean(on);
    if (!on) this.stopAllVoices();
  }

  install(): void {
    if (this.installed) return;
    this.installed = true;
    const w = this.win as { addEventListener?: (t: string, fn: (ev: Event) => void, opts?: unknown) => void } | null;
    const d = this.doc as {
      addEventListener?: (t: string, fn: (ev: Event) => void, opts?: unknown) => void;
      querySelectorAll?: (sel: string) => ArrayLike<unknown>;
    } | null;

    if (w && typeof w.addEventListener === 'function') {
      const onGesture = (): void => { this.onUserGesture(); };
      w.addEventListener('pointerdown', onGesture, { capture: true, passive: true });
      w.addEventListener('touchstart', onGesture, { capture: true, passive: true });
      w.addEventListener('keydown', onGesture, { capture: true });
    }
    if (d && typeof d.addEventListener === 'function') {
      d.addEventListener('visibilitychange', () => {
        if (isDocHidden(this.doc)) this.suspendNow();
      });
      d.addEventListener('arena:feedback', (ev: Event) => {
        const detail = (ev as CustomEvent<{ kind?: unknown; combo?: unknown; target?: unknown }>).detail || {};
        if (isFeedbackSoundKind(detail.kind)) {
          const target = detail.target && typeof (detail.target as Element).closest === 'function'
            ? (detail.target as HTMLElement)
            : null;
          this.trigger(detail.kind, { combo: Number(detail.combo) || 1, targetEl: target });
        }
      });
      const syncDescriptions = (): void => this.syncSoundButtonDescriptions();
      w && typeof w.addEventListener === 'function' && w.addEventListener('i18n:ready', syncDescriptions);
      w && typeof w.addEventListener === 'function' && w.addEventListener('i18n:change', syncDescriptions);
      this.syncSoundButtonDescriptions();
    }
  }

  /** 为设置/音效按钮写入无障碍补充说明（不覆盖原 aria-label/title，零布局影响） */
  private syncSoundButtonDescriptions(): void {
    try {
      const d = this.doc as { querySelectorAll?: (sel: string) => ArrayLike<unknown> } | null;
      if (!d || typeof d.querySelectorAll !== 'function') return;
      const note = formatSystemAudioNote(resolveLang(this.win, this.doc));
      const list = d.querySelectorAll('[id$="-sound"], #arenaSfxBtn, [data-action="toggle-sound"]');
      for (let i = 0; i < list.length; i++) {
        const el = list[i] as { setAttribute?: (k: string, v: string) => void } | null;
        if (el && typeof el.setAttribute === 'function') {
          el.setAttribute('aria-description', note);
          el.setAttribute('data-sound-system-note', note);
        }
      }
    } catch { /* 不阻断 */ }
  }

  /** 外部 unlockSfx 兼容入口：只在已观测到真实手势后 resume，绝不提前创建 AudioContext */
  unlockFromExternal(): void {
    if (!this.hasUserGesture || isDocHidden(this.doc)) return;
    this.ensureContextAndResume();
  }

  onUserGesture(): void {
    this.hasUserGesture = true;
    if (isDocHidden(this.doc)) return;
    this.ensureContextAndResume();
  }

  private ensureContextAndResume(): AudioContextLike | null {
    if (this.ctx && this.ctx.state === 'closed') {
      this.ctx = null;
      this.masterGain = null;
      this.unlockedKickCtx = null;
    }
    if (!this.ctx) {
      try {
        let ctx: AudioContextLike | null = null;
        if (this.ctxFactory) {
          ctx = this.ctxFactory();
        } else {
          const w = this.win as { AudioContext?: new () => AudioContextLike; webkitAudioContext?: new () => AudioContextLike } | null;
          const Ctor = w && (w.AudioContext || w.webkitAudioContext);
          if (Ctor) ctx = new Ctor();
        }
        if (!ctx) return null;
        const master = ctx.createGain();
        master.gain.value = FEEDBACK_MASTER_GAIN;
        master.connect(ctx.destination);
        this.ctx = ctx;
        this.masterGain = master;
        this.ctxCreations += 1;
      } catch {
        this.ctx = null;
        this.masterGain = null;
        return null;
      }
    }
    const ctx = this.ctx;
    if (ctx.state !== 'running' && typeof ctx.resume === 'function') {
      this.resumeCalls += 1;
      try {
        const p = ctx.resume();
        if (p && typeof (p as Promise<unknown>).catch === 'function') (p as Promise<unknown>).catch(() => {});
      } catch { /* ignore */ }
    }
    if (this.unlockedKickCtx !== ctx && this.masterGain) {
      this.unlockedKickCtx = ctx;
      try {
        // iOS Safari 需要在一个真实手势里播过一次 buffer 才稳定解锁硬件通道（全零采样无声）
        const src = ctx.createBufferSource();
        src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate || 44100);
        src.connect(this.masterGain);
        src.onended = () => { try { src.disconnect(); } catch { /* noop */ } };
        src.start(0);
      } catch { /* 解锁采样失败不影响正常振荡器 */ }
    }
    return ctx;
  }

  private cleanupVoice(v: VoiceEntry): void {
    if (v.cleaned) return;
    v.cleaned = true;
    if (v.timer !== null) {
      clearTimeout(v.timer);
      v.timer = null;
    }
    this.activeVoices.delete(v);
    try { v.osc.disconnect(); this.disconnectedOsc += 1; } catch { /* noop */ }
    try { v.gain.disconnect(); } catch { /* noop */ }
  }

  stopAllVoices(): void {
    for (const v of Array.from(this.activeVoices)) {
      try { v.osc.stop(0); } catch { /* 已 stop 或未 start 时忽略 */ }
      this.cleanupVoice(v);
    }
  }

  suspendNow(): void {
    this.stopAllVoices();
    if (this.ctx && this.ctx.state === 'running' && typeof this.ctx.suspend === 'function') {
      this.suspendCalls += 1;
      try {
        const p = this.ctx.suspend();
        if (p && typeof (p as Promise<unknown>).catch === 'function') (p as Promise<unknown>).catch(() => {});
      } catch { /* ignore */ }
    }
  }

  playSound(kind: FeedbackSoundKind, combo = 1): boolean {
    if (!this.isSoundEnabled()) {
      this.skippedMuted += 1;
      return false;
    }
    if (isDocHidden(this.doc)) return false;
    if (!this.hasUserGesture) {
      this.skippedBeforeGesture += 1;
      return false;
    }
    const ctx = this.ensureContextAndResume();
    if (!ctx || !this.masterGain) return false;

    const notes = computeFeedbackPlan(kind, {
      canVibrate: false, hapticsEnabled: false, soundEnabled: true,
      reducedMotion: false, hasUserGesture: true, pageHidden: false,
    }, combo).notes;

    for (const note of notes) {
      try {
        const t0 = ctx.currentTime + note.delaySec;
        const dur = note.durSec;
        const attack = Math.min(note.attackSec, dur * 0.4);
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = note.type;
        osc.frequency.setValueAtTime(note.f0, t0);
        if (note.f1 !== note.f0) osc.frequency.exponentialRampToValueAtTime(Math.max(1, note.f1), t0 + dur);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(Math.max(0.0002, note.peak), t0 + attack);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        osc.connect(g);
        g.connect(this.masterGain);

        const voice: VoiceEntry = { osc, gain: g, timer: null, cleaned: false };
        osc.onended = () => { this.cleanupVoice(voice); };
        this.activeVoices.add(voice);
        osc.start(t0);
        osc.stop(t0 + dur + 0.004);
        this.startedOsc += 1;
        this.soundsByKind[kind] = (this.soundsByKind[kind] || 0) + 1;

        // 看门狗：极端中断/异常未派发 onended 时也保证回收（定时器 unref 不拖累 Node 退出）
        voice.timer = setTimeout(() => {
          try { voice.osc.stop(); } catch { /* noop */ }
          this.cleanupVoice(voice);
        }, (note.delaySec + dur) * 1000 + 400);
        unrefTimer(voice.timer);
      } catch { /* 单个音符失败绝不抛出 */ }
    }
    return true;
  }

  private defaultSpringTarget(): HTMLElement | null {
    try {
      const d = this.doc as { querySelector?: (s: string) => unknown; documentElement?: unknown } | null;
      if (!d) return null;
      if (typeof d.querySelector === 'function') {
        const hit = d.querySelector(DEFAULT_TARGET_SELECTOR) as HTMLElement | null;
        if (hit) return hit;
      }
      return (d.documentElement as HTMLElement) || null;
    } catch {
      return null;
    }
  }

  private runSpring(targetEl?: HTMLElement | null): void {
    const el = (targetEl || this.defaultSpringTarget()) as (HTMLElement & {
      animate?: (k: unknown, o: unknown) => unknown;
      style?: Record<string, string>;
    }) | null;
    if (!el) return;
    this.springCalls += 1;
    this.lastSpringMs = FEEDBACK_SPRING_DURATION_MS;

    try {
      if (typeof el.animate === 'function') {
        // fill 默认 'none'：120ms 结束后自动还原，不残留 inline transform
        el.animate(FEEDBACK_SPRING_KEYFRAMES.map((k) => ({ ...k })), {
          duration: FEEDBACK_SPRING_DURATION_MS,
          easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
        });
        return;
      }
      // 无 WAAPI 环境兜底（测试桩 / 老 WebView）
      if (el.style) {
        el.style.transition = 'transform 40ms ease-out';
        el.style.transform = 'scale(0.97)';
        const t1 = setTimeout(() => { if (el.style) el.style.transform = 'scale(1.02)'; }, 40);
        const t2 = setTimeout(() => { if (el.style) el.style.transform = 'scale(1)'; }, 80);
        const t3 = setTimeout(() => {
          if (el.style) { el.style.transform = ''; el.style.transition = ''; }
        }, FEEDBACK_SPRING_DURATION_MS);
        unrefTimer(t1); unrefTimer(t2); unrefTimer(t3);
      }
    } catch { /* 视觉反馈失败不阻断游戏 */ }
  }

  /** 统一共享状态/动作反馈入口 */
  trigger(kind: FeedbackSoundKind, opts: { combo?: number; targetEl?: HTMLElement | null } = {}): FeedbackPlan {
    this.eventsEmitted += 1;
    const combo = Number.isFinite(Number(opts.combo)) && Number(opts.combo) > 0 ? Number(opts.combo) : 1;
    const env = {
      canVibrate: canVibrateNavigator((this.win as { navigator?: unknown } | null)?.navigator),
      hapticsEnabled: readHapticsEnabledEnv(this.win),
      soundEnabled: this.isSoundEnabled(),
      reducedMotion: readReducedMotionEnv(this.win, this.doc),
      hasUserGesture: this.hasUserGesture,
      pageHidden: isDocHidden(this.doc),
    };
    const plan = computeFeedbackPlan(kind, env, combo);

    if (plan.playSound) this.playSound(kind, combo);
    else if (!env.soundEnabled) this.skippedMuted += 1;

    if (plan.vibrate !== null && env.canVibrate) {
      try {
        const nav = (this.win as { navigator: { vibrate: (p: number | number[]) => boolean } }).navigator;
        nav.vibrate(plan.vibrate);
        this.vibrateCalls += 1;
        this.vibratePatterns.push(Array.isArray(plan.vibrate) ? plan.vibrate.slice() : plan.vibrate);
      } catch { /* vibrate 抛异常绝不外溢 */ }
    }

    if (plan.spring) this.runSpring(opts.targetEl || null);
    return plan;
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      contextCreated: Boolean(this.ctx),
      contextState: this.ctx ? this.ctx.state : null,
      contextCreations: this.ctxCreations,
      hasUserGesture: this.hasUserGesture,
      masterGain: this.masterGain ? this.masterGain.gain.value : FEEDBACK_MASTER_GAIN,
      activeVoices: this.activeVoices.size,
      startedOsc: this.startedOsc,
      disconnectedOsc: this.disconnectedOsc,
      soundsByKind: { ...this.soundsByKind },
      skippedMuted: this.skippedMuted,
      skippedBeforeGesture: this.skippedBeforeGesture,
      resumeCalls: this.resumeCalls,
      suspendCalls: this.suspendCalls,
      vibrateCalls: this.vibrateCalls,
      vibratePatterns: this.vibratePatterns.slice(-30),
      springCalls: this.springCalls,
      lastSpringMs: this.lastSpringMs,
      lastSpringScaleStops: FEEDBACK_SPRING_SCALE_STOPS.slice(),
      eventsEmitted: this.eventsEmitted,
    };
  }
}

let singleton: ArenaFeedbackController | null = null;

export function getArenaFeedback(): ArenaFeedbackController {
  if (!singleton) singleton = new ArenaFeedbackController();
  return singleton;
}

/** 全局幂等安装：挂手势解锁、切后台 suspend、arena:feedback 事件总线与调试只读快照 */
export function installArenaFeedback(): ArenaFeedbackController {
  const ctrl = getArenaFeedback();
  ctrl.install();
  if (typeof window !== 'undefined') {
    try {
      (window as unknown as Record<string, unknown>).__arenaFeedback = {
        getDiagnostics: () => ctrl.getDiagnostics(),
        trigger: (kind: FeedbackSoundKind, opts?: { combo?: number }) => ctrl.trigger(kind, opts),
      };
    } catch { /* ignore */ }
  }
  return ctrl;
}

/** 由 site sfx.ts 在模块加载与 setSfx 时调用，同步音效开关状态 */
export function setFeedbackSoundEnabled(on: boolean): void {
  defaultSoundEnabled = Boolean(on);
  getArenaFeedback().setEnabled(Boolean(on));
}

/** 统一共享状态/动作钩子：在状态/控制器提交动作后调用，不散落在棋规纯函数里 */
export function emitArenaFeedback(
  kind: FeedbackSoundKind,
  opts: { combo?: number; targetEl?: HTMLElement | null } = {},
): FeedbackPlan {
  installArenaFeedback();
  return getArenaFeedback().trigger(kind, opts);
}

const DEFAULT_ACTION_FEEDBACK: Record<string, FeedbackSoundKind> = {
  place: 'place',
  select: 'place',
  submit: 'place',
  correct: 'success',
  success: 'success',
  combo: 'combo',
  wrong: 'error',
  error: 'error',
  win: 'win',
};

/** 与 E4-07 data-action 配合的容器级委托钩子（单监听，dispose 幂等） */
export function bindArenaFeedbackActions(
  root: HTMLElement,
  actionMap: Record<string, FeedbackSoundKind> = {},
): { dispose(): void } {
  const map: Record<string, FeedbackSoundKind> = { ...DEFAULT_ACTION_FEEDBACK, ...actionMap };
  const handlers: Record<string, (actionEl: HTMLElement) => void> = {};
  for (const action of Object.keys(map)) {
    const kind = map[action];
    handlers[action] = (actionEl: HTMLElement): void => {
      emitArenaFeedback(kind, { targetEl: actionEl });
    };
  }
  return delegate(root, handlers, 'click');
}
