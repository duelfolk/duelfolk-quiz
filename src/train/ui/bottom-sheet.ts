/**
 * E2-05 可复用原生 Bottom Sheet 控制器（纯 TS，portal 到 document.body 直接子级）
 * - 背景全屏半透明压暗（不叠加全屏 backdrop-filter，避免多层 blur 拖垮 GPU）
 * - 打开时把 body 下除遮罩/面板外的所有兄弟节点设 inert（关闭时精确还原原状态）
 * - Tab / Shift+Tab 焦点圈定、Esc 关闭并归还焦点给触发按钮
 * - 下滑手势：仅在面板内容未滚动（scrollTop <= 0）时响应下拉位移，超过 120px 关闭，否则弹簧回弹
 * - 低动效（data-motion="reduced" 或 prefers-reduced-motion）下不做位移滑动，直接显隐
 */

export const SHEET_CLOSE_DISTANCE_PX = 120;
export const SHEET_DRAG_START_PX = 8;

/** 纯函数：是否启动下拉拖拽（内容已向上滚动时不抢滚动手势）。 */
export function shouldStartSheetDrag(dy: number, dx: number, contentScrollTop: number): boolean {
  return contentScrollTop <= 0 && dy > SHEET_DRAG_START_PX && dy > Math.abs(dx) * 1.5;
}

/** 纯函数：松手裁决（下拉超过 120px 关闭，否则回弹）。 */
export function resolveSheetSwipe(dy: number, contentScrollTop: number): 'close' | 'snap' {
  return contentScrollTop <= 0 && dy > SHEET_CLOSE_DISTANCE_PX ? 'close' : 'snap';
}

export interface BottomSheetOptions {
  panel: HTMLElement;
  titleId: string;
  trigger: HTMLElement;
  backdropId?: string;
  onClose?: () => void;
}

export interface BottomSheetController {
  open(): void;
  close(restoreFocus?: boolean): void;
  isOpen(): boolean;
}

type InertElement = HTMLElement & { inert?: boolean };

function setInertFlag(el: HTMLElement, on: boolean): void {
  const ie = el as InertElement;
  try { ie.inert = on; } catch { /* 旧内核无 inert 属性时仅靠 attribute */ }
  if (on) el.setAttribute('inert', '');
  else el.removeAttribute('inert');
}

function prefersReducedNow(): boolean {
  try {
    if (document.documentElement.dataset.motion === 'reduced') return true;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function focusablesIn(root: HTMLElement): HTMLElement[] {
  const list = Array.from(
    root.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'),
  );
  return list.filter((el) => !el.hidden && !el.closest('[hidden]') && el.getClientRects().length > 0);
}

export function createBottomSheet(opts: BottomSheetOptions): BottomSheetController {
  const { panel, titleId, trigger } = opts;
  let openState = false;
  let backdrop: HTMLElement | null = null;
  const inertPrev = new Map<HTMLElement, boolean>();
  let dragActivePointer: number | null = null;
  let lastDragEndAt = 0;
  let dragging = false;

  const focusTrigger = (): void => {
    if (trigger && trigger.isConnected !== false) {
      try { trigger.focus({ preventScroll: true }); } catch { try { trigger.focus(); } catch { /* noop */ } }
    }
  };

  function onKeydown(e: KeyboardEvent): void {
    if (!openState) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      close(true);
      return;
    }
    if (e.key === 'Tab') {
      const items = focusablesIn(panel);
      if (!items.length) {
        e.preventDefault();
        panel.focus({ preventScroll: true });
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      const inPanel = active ? panel.contains(active) : false;
      if (e.shiftKey) {
        if (!inPanel || active === first) { e.preventDefault(); first.focus({ preventScroll: true }); }
      } else if (!inPanel || active === last) {
        e.preventDefault(); first.focus({ preventScroll: true });
      }
    }
  }

  function cleanupPointerWindow(): void {
    window.removeEventListener('pointermove', onPointerMove, true);
    window.removeEventListener('pointerup', onPointerUp, true);
    window.removeEventListener('pointercancel', onPointerUp, true);
  }

  let startY = 0;
  let startX = 0;
  let startScrollTop = 0;
  let currentDy = 0;
  let scrollEl: HTMLElement | null = null;

  function onPointerDown(e: PointerEvent): void {
    if (!openState || dragActivePointer !== null) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target as Node | null;
    if (!target || !panel.contains(target)) return;
    scrollEl = (panel.querySelector('.arena-sheet-body') as HTMLElement | null) || panel;
    startY = e.clientY;
    startX = e.clientX;
    startScrollTop = scrollEl.scrollTop;
    currentDy = 0;
    dragging = false;
    dragActivePointer = e.pointerId;
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('pointercancel', onPointerUp, true);
  }

  function onPointerMove(e: PointerEvent): void {
    if (!openState || e.pointerId !== dragActivePointer) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!dragging) {
      if (shouldStartSheetDrag(dy, dx, startScrollTop)) {
        dragging = true;
        panel.classList.add('is-dragging');
        if (e.cancelable) e.preventDefault();
      } else {
        return;
      }
    }
    currentDy = Math.max(0, dy);
    if (!prefersReducedNow()) {
      panel.style.transform = 'translate3d(0,' + currentDy + 'px,0)';
    }
  }

  function onPointerUp(e: PointerEvent): void {
    if (e.pointerId !== dragActivePointer) return;
    cleanupPointerWindow();
    dragActivePointer = null;
    const st = scrollEl ? scrollEl.scrollTop : 0;
    if (dragging) {
      dragging = false;
      lastDragEndAt = Date.now();
      panel.classList.remove('is-dragging');
      if (resolveSheetSwipe(currentDy, st) === 'close') {
        panel.style.transform = '';
        close(true);
      } else {
        panel.style.transform = '';
      }
    }
    currentDy = 0;
  }

  function onPanelClickCapture(e: MouseEvent): void {
    if (Date.now() - lastDragEndAt < 120) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  function onPanelKeydown(e: KeyboardEvent): void {
    if (!openState) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = focusablesIn(panel).filter((el) => el.classList.contains('arena-more-item'));
      if (!items.length) return;
      const idx = items.indexOf(document.activeElement as HTMLElement);
      const next = e.key === 'ArrowDown'
        ? (idx + 1) % items.length
        : (idx <= 0 ? items.length - 1 : idx - 1);
      try { items[next].focus({ preventScroll: true }); } catch { items[next].focus(); }
    }
  }

  function open(): void {
    if (openState || !document.body) return;
    openState = true;

    backdrop = document.createElement('div');
    backdrop.id = opts.backdropId || 'arenaMoreBackdrop';
    backdrop.className = 'md-sheet-backdrop';
    backdrop.setAttribute('aria-hidden', 'true');
    document.body.appendChild(backdrop);

    /* portal：确保面板是 document.body 直接子级，绝不放进被 inert 的舞台容器 */
    document.body.appendChild(panel);
    panel.hidden = false;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', titleId);
    panel.setAttribute('tabindex', '-1');
    panel.classList.add('is-open');
    panel.style.transform = '';
    trigger.setAttribute('aria-expanded', 'true');

    inertPrev.clear();
    for (const child of Array.from(document.body.children)) {
      const el = child as HTMLElement;
      if (el === backdrop || el === panel) continue;
      inertPrev.set(el, Boolean(el.getAttribute('inert')) || Boolean((el as InertElement).inert));
      setInertFlag(el, true);
    }

    window.addEventListener('keydown', onKeydown, true);
    panel.addEventListener('pointerdown', onPointerDown);
    panel.addEventListener('click', onPanelClickCapture, true);
    panel.addEventListener('keydown', onPanelKeydown);
    backdrop.addEventListener('click', onBackdropClick);

    const items = focusablesIn(panel);
    const firstRow = items.find((el) => el.classList.contains('arena-more-item')) || items[0];
    if (firstRow) { try { firstRow.focus({ preventScroll: true }); } catch { firstRow.focus(); } }
    else { try { panel.focus({ preventScroll: true }); } catch { /* noop */ } }
  }

  function onBackdropClick(e: MouseEvent): void {
    if (!openState) return;
    e.stopPropagation();
    close(true);
  }

  function close(restoreFocus = true): void {
    if (!openState) return;
    openState = false;
    cleanupPointerWindow();
    dragActivePointer = null;
    dragging = false;

    window.removeEventListener('keydown', onKeydown, true);
    panel.removeEventListener('pointerdown', onPointerDown);
    panel.removeEventListener('click', onPanelClickCapture, true);
    panel.removeEventListener('keydown', onPanelKeydown);
    if (backdrop) {
      backdrop.removeEventListener('click', onBackdropClick);
      backdrop.remove();
      backdrop = null;
    }

    panel.hidden = true;
    panel.classList.remove('is-open', 'is-dragging');
    panel.style.transform = '';
    trigger.setAttribute('aria-expanded', 'false');

    for (const [el, prev] of inertPrev) {
      if (!prev && el.isConnected !== false) setInertFlag(el, false);
    }
    inertPrev.clear();

    if (restoreFocus) focusTrigger();
    if (opts.onClose) opts.onClose();
  }

  return { open, close, isOpen: () => openState };
}
