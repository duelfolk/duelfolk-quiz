import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  PWA_DISMISS_WINDOW_MS,
  createInstallPromptStore,
  isDismissedRecently as sharedIsDismissedRecently,
  shouldShowInstallPrompt as sharedShouldShowInstallPrompt,
} from '../public/shared/install-prompt-store.ts';
import {
  CAP_CAN_VIBRATE,
  CAP_CAN_FULLSCREEN,
  CAP_PREFERS_REDUCED_MOTION,
  CAP_POINTER_COARSE,
  CAP_DISPLAY_STANDALONE,
  snapshotCapabilities,
} from '../public/shared/capabilities-core.ts';
import * as nudge from '../src/shared/pwa-install-nudge.ts';
import * as caps from '../src/shared/device-capabilities.ts';

const NOW = 1_760_000_000_000;

test('E4-06 共享 install-prompt-store：BIP 幂等去重队列、单次消费防重入与 30 天冷却', () => {
  const store = createInstallPromptStore();
  let prompts = 0;
  const mk = (id) => ({ id, prompt: () => { prompts += 1; return Promise.resolve(); }, userChoice: Promise.resolve({ outcome: 'dismissed' }) });
  const a = mk('a'), b = mk('b');
  assert.equal(store.capture(a), true);
  assert.equal(store.capture(a), false, '重复捕获同一 BIP 幂等去重');
  assert.equal(store.capture(b), true);
  assert.equal(store.snapshot().pendingCount, 2);

  const taken = store.consume();
  assert.equal(taken, a);
  assert.equal(store.consume(), null, '单次消费未完成前再次消费返回 null');
  store.release();
  assert.equal(store.consume(), b, 'release 后队列下一个事件补位');
  store.release();
  assert.equal(store.hasDeferred(), false);

  assert.equal(sharedIsDismissedRecently(NOW - PWA_DISMISS_WINDOW_MS + 1, NOW), true);
  assert.equal(sharedIsDismissedRecently(NOW - PWA_DISMISS_WINDOW_MS, NOW), false);
  assert.equal(sharedIsDismissedRecently(0, NOW), false);
  assert.equal(sharedShouldShowInstallPrompt({ standalone: false, protectedLanding: false, completedGames: 1, now: NOW, dismissedAt: NOW - 1000 }), false);
  assert.equal(sharedShouldShowInstallPrompt({ standalone: false, protectedLanding: false, completedGames: 1, now: NOW, dismissedAt: 0 }), true);
});

test('E4-06 本站 nudge 适配层导出契约保留且与共享纯函数判定一致', () => {
  assert.equal(nudge.PWA_INSTALL_DISMISS_MS, 30 * 24 * 60 * 60 * 1000);
  assert.equal(nudge.PWA_INSTALL_DISMISS_KEY, 'arena-pwa-install-dismissed-at');
  for (const dismissedAt of [0, null, undefined, NaN, NOW - 1000, NOW - PWA_DISMISS_WINDOW_MS - 1]) {
    for (const now of [NOW, NOW + 1000]) {
      assert.equal(nudge.isDismissedRecently(dismissedAt, now), sharedIsDismissedRecently(dismissedAt, now));
    }
  }
  for (const completedGames of [0, 1, 2]) {
    for (const standalone of [false, true]) {
      for (const protectedLanding of [false, true]) {
        const input = { completedGames, standalone, protectedLanding, now: NOW, dismissedAt: 0 };
        assert.equal(nudge.shouldShowInstallPrompt(input), sharedShouldShowInstallPrompt(input));
      }
    }
  }
  assert.equal(nudge.isProtectedInviteLanding({ search: '?room=ABCDE', pathname: '/' }), true);
  assert.equal(nudge.isProtectedInviteLanding({ search: '?c=XYZ', pathname: '/' }), true);
  assert.equal(nudge.isProtectedInviteLanding({ search: '', pathname: '/j/XYZ' }), true);
  assert.equal(nudge.isProtectedInviteLanding({ search: '?arena=0', pathname: '/' }), true);
  assert.equal(nudge.isProtectedInviteLanding({ search: '', pathname: '/' }), false);
  assert.equal(nudge.isStandaloneMode({ navigator: { standalone: true } }), true);
  assert.equal(nudge.isStandaloneMode({ navigator: {}, matchMedia: () => ({ matches: true }) }), true);
  assert.equal(nudge.isStandaloneMode({ navigator: {}, matchMedia: () => ({ matches: false }) }), false);

  // 源码契约：冷却与 BIP 捕获消费确实改为调用共享模块
  const src = fs.readFileSync('src/shared/pwa-install-nudge.ts', 'utf8');
  assert.ok(src.includes('install-prompt-store.ts'), 'nudge 引用共享 install-prompt-store');
  assert.ok(src.includes('createInstallPromptStore'), 'nudge 内部使用共享 createInstallPromptStore');
  assert.ok(src.includes('sharedIsDismissedRecently') && src.includes('sharedShouldShowInstallPrompt'), 'nudge 冷却与展示判定委托共享纯函数');
});

test('E4-06 共享 capabilities-core 位掩码/快照与本站能力适配层一致', () => {
  const snap = snapshotCapabilities({ canVibrate: true, canFullscreen: true, prefersReducedMotion: false, pointerCoarse: true, standalone: true });
  assert.equal(snap.flags, CAP_CAN_VIBRATE | CAP_CAN_FULLSCREEN | CAP_POINTER_COARSE | CAP_DISPLAY_STANDALONE);
  assert.equal(snap.displayMode, 'standalone');
  assert.equal(snap.prefersReducedMotion, false);
  assert.equal(CAP_PREFERS_REDUCED_MOTION, 4);

  let pulses = [];
  const win = {
    navigator: { vibrate: (ms) => { pulses.push(ms); return true; } },
    localStorage: { getItem: () => null, setItem() {} },
    matchMedia: (q) => ({ matches: q.includes('pointer: coarse') }),
    document: { documentElement: { requestFullscreen() { return Promise.resolve(); }, getAttribute: () => null, dataset: {} } },
    documentElement: { requestFullscreen() { return Promise.resolve(); } },
  };
  const doc = win.document;
  assert.equal(caps.canUseHaptics(win), true);
  assert.equal(caps.canUseArenaFullscreen(doc), true);
  assert.equal(caps.hapticTick(win, 99, doc), true);
  assert.deepEqual(pulses, [15], 'hapticTick 仍收敛在 10-15ms');
  pulses = [];
  assert.equal(caps.hapticTick(win, 2, doc), true);
  assert.deepEqual(pulses, [10]);

  const siteSnap = caps.getDeviceCapabilitySnapshot(win, doc);
  assert.equal(siteSnap.canVibrate, true);
  assert.equal(siteSnap.canFullscreen, true);
  assert.equal(siteSnap.pointerCoarse, true);
  assert.equal(siteSnap.prefersReducedMotion, false);
  assert.equal(typeof siteSnap.flags, 'number');
  assert.equal(siteSnap.hapticsEnabled, true, 'MD 快照包含触感开关状态');

  const capSrc = fs.readFileSync('src/shared/device-capabilities.ts', 'utf8');
  assert.ok(capSrc.includes('capabilities-core.ts'), '能力文件引用共享 capabilities-core');
});
