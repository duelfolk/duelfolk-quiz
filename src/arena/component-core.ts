export type ArenaActionHandler = (actionEl: HTMLElement, event: Event, action: string) => void;
export type ArenaActionMap = Record<string, ArenaActionHandler>;

interface DelegationEntry {
  handlers: ArenaActionMap;
  listener: (ev: Event) => void;
  subscribers: number;
}

const ROOT_LISTENERS = new WeakMap<HTMLElement, Map<string, DelegationEntry>>();

/**
 * Container-level event delegation bound to [data-action].
 * Same (root, eventType) attaches at most one native listener; repeated init only updates handlers.
 * dispose() is idempotent and removes the native listener when the last subscriber disposes.
 */
export function delegate(root: HTMLElement, actionMap: ArenaActionMap, eventType = 'click'): { dispose(): void } {
  let byType = ROOT_LISTENERS.get(root);
  if (!byType) {
    byType = new Map<string, DelegationEntry>();
    ROOT_LISTENERS.set(root, byType);
  }
  let entry = byType.get(eventType);
  if (!entry) {
    const created: DelegationEntry = { handlers: actionMap, subscribers: 0, listener: () => {} };
    created.listener = (ev: Event): void => {
      const target = ev.target as Element | null;
      const hit = target && typeof target.closest === 'function' ? target.closest<HTMLElement>('[data-action]') : null;
      if (!hit || (hit !== root && !root.contains(hit))) return;
      if (hit.hasAttribute('disabled') || hit.getAttribute('aria-disabled') === 'true') return;
      const action = hit.getAttribute('data-action') || '';
      const fn = created.handlers[action];
      if (fn) fn(hit, ev, action);
    };
    entry = created;
    byType.set(eventType, entry);
    root.addEventListener(eventType, entry.listener);
  }
  entry.handlers = actionMap;
  entry.subscribers += 1;
  let disposed = false;
  return {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      const current = ROOT_LISTENERS.get(root)?.get(eventType);
      if (!current) return;
      current.subscribers -= 1;
      if (current.subscribers <= 0) {
        root.removeEventListener(eventType, current.listener);
        ROOT_LISTENERS.get(root)?.delete(eventType);
      }
    },
  };
}

/** Explicit phase state attribute. Writes DOM only on change; returns true if state changed. */
export function setPhase(el: HTMLElement, phase: string): boolean {
  if (el.getAttribute('data-phase') === phase) return false;
  el.setAttribute('data-phase', phase);
  return true;
}
