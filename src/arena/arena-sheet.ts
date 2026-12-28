import { delegate, setPhase } from './component-core.ts';
import type { ArenaActionMap } from './component-core.ts';

export type ArenaSheetPhase = 'loading' | 'question' | 'reveal';
export type ArenaSheetVisibility = 'open' | 'closed';

export interface ArenaSheetState {
  sheet: ArenaSheetVisibility;
  phase: ArenaSheetPhase;
  soundOn: boolean;
}

export interface ArenaSheetOptions {
  doc?: Document;
  initial?: Partial<ArenaSheetState>;
  onChange?: (state: ArenaSheetState, action: string) => void;
}

export interface ArenaSheetController {
  open(): void;
  close(): void;
  toggle(): void;
  setPhase(phase: ArenaSheetPhase): void;
  getState(): ArenaSheetState;
  destroy(): void;
}

/**
 * Reference Arena Sheet component (E4-07):
 * - All visibility/phase state lives on root data-sheet / data-phase and child aria-expanded / aria-pressed.
 * - Visual show/hide is CSS-only via attribute selectors (see arena-sheet.css); JS never writes inline display.
 * - One delegated click listener on root; DOM is built once via createElement (no innerHTML, no inline handlers).
 * - Repeated identical state mutations are idempotent no-ops and do not emit duplicate onChange callbacks.
 */
export function mountArenaSheet(root: HTMLElement, opts: ArenaSheetOptions = {}): ArenaSheetController {
  const doc: Document = opts.doc || root.ownerDocument || document;
  const state: ArenaSheetState = {
    sheet: opts.initial?.sheet ?? 'closed',
    phase: opts.initial?.phase ?? 'loading',
    soundOn: opts.initial?.soundOn ?? true,
  };
  let destroyed = false;

  const mk = (tag: string, attrs: Record<string, string>, text?: string): HTMLElement => {
    const el = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const mkActionBtn = (action: string, label: string, extra: Record<string, string> = {}): { btn: HTMLElement; span: HTMLElement } => {
    const btn = mk('button', { type: 'button', class: 'arena-sheet-btn', 'data-action': action, ...extra });
    const span = mk('span', {}, label);
    btn.appendChild(span);
    return { btn, span };
  };

  root.setAttribute('data-arena-sheet', 'root');
  const trigger = mkActionBtn('toggle-sheet', 'Panel', { class: 'arena-sheet-trigger', 'aria-expanded': 'false', 'aria-haspopup': 'dialog' });
  const panel = mk('div', { class: 'arena-sheet-panel', role: 'dialog', 'aria-label': 'Arena panel' });
  const phaseText = mk('p', { class: 'arena-sheet-phase' });
  const row = mk('div', { class: 'arena-sheet-actions' });
  const btnLoading = mkActionBtn('phase-loading', 'Loading');
  const btnQuestion = mkActionBtn('phase-question', 'Question');
  const btnReveal = mkActionBtn('phase-reveal', 'Reveal');
  const btnSound = mkActionBtn('toggle-sound', 'Sound: on', { 'aria-pressed': 'true' });
  const btnClose = mkActionBtn('close-sheet', 'Close');
  row.appendChild(btnLoading.btn);
  row.appendChild(btnQuestion.btn);
  row.appendChild(btnReveal.btn);
  row.appendChild(btnSound.btn);
  row.appendChild(btnClose.btn);
  panel.appendChild(phaseText);
  panel.appendChild(row);
  root.replaceChildren(trigger.btn, panel);

  const applyAttrs = (): void => {
    const vis = state.sheet === 'open';
    if (root.getAttribute('data-sheet') !== state.sheet) root.setAttribute('data-sheet', state.sheet);
    setPhase(root, state.phase);
    panel.setAttribute('aria-hidden', vis ? 'false' : 'true');
    trigger.btn.setAttribute('aria-expanded', vis ? 'true' : 'false');
    btnSound.btn.setAttribute('aria-pressed', state.soundOn ? 'true' : 'false');
    btnSound.span.textContent = state.soundOn ? 'Sound: on' : 'Sound: off';
    phaseText.textContent = 'Phase: ' + state.phase;
  };

  const mutate = (patch: Partial<ArenaSheetState>, action: string): void => {
    if (destroyed) return;
    const changed =
      (patch.sheet !== undefined && patch.sheet !== state.sheet) ||
      (patch.phase !== undefined && patch.phase !== state.phase) ||
      (patch.soundOn !== undefined && patch.soundOn !== state.soundOn);
    if (!changed) return;
    if (patch.sheet !== undefined) state.sheet = patch.sheet;
    if (patch.phase !== undefined) state.phase = patch.phase;
    if (patch.soundOn !== undefined) state.soundOn = patch.soundOn;
    applyAttrs();
    if (opts.onChange) opts.onChange({ ...state }, action);
  };

  const actions: ArenaActionMap = {
    'toggle-sheet': () => mutate({ sheet: state.sheet === 'open' ? 'closed' : 'open' }, 'toggle-sheet'),
    'close-sheet': () => mutate({ sheet: 'closed' }, 'close-sheet'),
    'phase-loading': () => mutate({ phase: 'loading' }, 'phase-loading'),
    'phase-question': () => mutate({ phase: 'question' }, 'phase-question'),
    'phase-reveal': () => mutate({ phase: 'reveal' }, 'phase-reveal'),
    'toggle-sound': () => mutate({ soundOn: !state.soundOn }, 'toggle-sound'),
  };

  applyAttrs();
  const binding = delegate(root, actions);

  return {
    open(): void { mutate({ sheet: 'open' }, 'open'); },
    close(): void { mutate({ sheet: 'closed' }, 'close'); },
    toggle(): void { mutate({ sheet: state.sheet === 'open' ? 'closed' : 'open' }, 'toggle'); },
    setPhase(phase: ArenaSheetPhase): void { mutate({ phase }, 'setPhase'); },
    getState(): ArenaSheetState { return { ...state }; },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      binding.dispose();
      root.removeAttribute('data-arena-sheet');
      root.removeAttribute('data-sheet');
      root.removeAttribute('data-phase');
      root.replaceChildren();
    },
  };
}
