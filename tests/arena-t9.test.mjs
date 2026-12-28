import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  canUseArenaFullscreen,
  toggleArenaFullscreen,
  canUseHaptics,
  isHapticsEnabled,
  setHapticsEnabled,
  hapticTick,
  getMenuStrings,
} from '../src/shared/device-capabilities.ts';
import {
  PWA_INSTALL_DISMISS_KEY,
  PWA_INSTALL_DISMISS_MS,
  isStandaloneMode,
  isProtectedInviteLanding,
  isDismissedRecently,
  shouldShowInstallPrompt,
  getInstallNudgeCopy,
  initPwaInstallNudge,
} from '../src/shared/pwa-install-nudge.ts';

test('T9 M manifest 保持 #F4F5F9 且未改 theme-color / dictVersion', () => {
  for (const suffix of ['', '.en', '.zh', '.ja', '.es', '.fr', '.de']) {
    const m = JSON.parse(fs.readFileSync(`public/manifest${suffix}.webmanifest`, 'utf8'));
    assert.equal(m.theme_color, '#F4F5F9');
    assert.equal(m.background_color, '#F4F5F9');
  }
  const trainHtml = fs.readFileSync('public/train.html', 'utf8');
  assert.ok(trainHtml.includes('#F4F5F9'));
  const arenaTs = fs.readFileSync('src/train/arena.ts', 'utf8');
  assert.ok(!arenaTs.includes('data-i18n'));
});

test('T9/E2-05 M 静态接线契约：train 单 chunk 静态 import、Bottom Sheet 模态且无全屏 blur', () => {
  const mainTs = fs.readFileSync('src/train/main.ts', 'utf8');
  assert.ok(mainTs.includes("import { initArenaMoreMenu } from './arena-more-menu.ts'"));
  assert.ok(mainTs.includes("import { initPwaInstallNudge } from '../shared/pwa-install-nudge.ts'"));
  assert.ok(!mainTs.includes("import('./arena-more-menu"));
  const menuTs = fs.readFileSync('src/train/arena-more-menu.ts', 'utf8');
  const sheetTs = fs.readFileSync('src/train/ui/bottom-sheet.ts', 'utf8');
  assert.ok(!menuTs.includes('data-i18n'));
  assert.ok(menuTs.includes("setAttribute('role', 'dialog')"));
  assert.ok(sheetTs.includes('stopImmediatePropagation'));
  assert.ok(sheetTs.includes('document.body.appendChild(panel)'));
  const css = fs.readFileSync('public/css/arena-train.css', 'utf8');
  const menuStart = css.indexOf('.arena-more-menu {');
  const menuCss = css.slice(menuStart, css.indexOf('}', menuStart) + 1);
  assert.ok(!menuCss.includes('backdrop-filter'));
  assert.ok(!menuCss.includes('backdropFilter'));
  const sheetStart = css.indexOf('.arena-more-menu.arena-sheet,');
  const sheetCss = css.slice(sheetStart, css.indexOf('}', sheetStart) + 1);
  assert.ok(!sheetCss.includes('backdrop-filter'));
});

test('T9 M Fullscreen 特性检测与异常静默', async () => {
  let calls = 0;
  const goodDoc = { documentElement: { requestFullscreen() { calls++; return Promise.resolve(); } }, fullscreenEnabled: true };
  assert.equal(canUseArenaFullscreen(goodDoc), true);
  toggleArenaFullscreen(goodDoc);
  await new Promise(r => setTimeout(r, 5));
  assert.equal(calls, 1);
  assert.equal(canUseArenaFullscreen({ documentElement: {} }), false);
  assert.equal(canUseArenaFullscreen({ documentElement: { requestFullscreen() {} }, fullscreenEnabled: false }), false);
  assert.doesNotThrow(() => toggleArenaFullscreen({ documentElement: { requestFullscreen() { throw new Error('sync'); } } }));
  assert.doesNotThrow(() => toggleArenaFullscreen({ documentElement: { requestFullscreen() { return Promise.reject(new Error('denied')); } } }));
  await new Promise(r => setTimeout(r, 5));
});

test('T9 M Haptics 12ms 与低动效/独立开关', () => {
  const store = new Map();
  const calls = [];
  const win = {
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    navigator: { vibrate(ms) { calls.push(ms); return true; } },
    matchMedia: () => ({ matches: false }),
    document: { documentElement: { dataset: {} } },
  };
  assert.equal(canUseHaptics(win), true);
  assert.equal(isHapticsEnabled(win), true);
  assert.equal(hapticTick(win, 12, win.document), true);
  assert.deepEqual(calls, [12]);
  setHapticsEnabled(win, false);
  assert.equal(hapticTick(win, 12, win.document), false);
  setHapticsEnabled(win, true);
  win.document.documentElement.dataset.motion = 'reduced';
  assert.equal(hapticTick(win, 12, win.document), false);
  win.document.documentElement.dataset.motion = 'full';
  win.matchMedia = () => ({ matches: true });
  assert.equal(hapticTick(win, 12, win.document), false);
  assert.equal(canUseHaptics({ navigator: {} }), false);
  assert.ok(getMenuStrings('de').more.length > 2);
});

test('T9 M 安装提示矩阵（standalone/邀请/0局/30天）与文案两路', () => {
  const base = { standalone: false, protectedLanding: false, completedGames: 1, dismissedAt: null, now: 1_700_000_000_000 };
  assert.equal(shouldShowInstallPrompt(base), true);
  assert.equal(shouldShowInstallPrompt({ ...base, standalone: true }), false);
  assert.equal(shouldShowInstallPrompt({ ...base, completedGames: 0 }), false);
  assert.equal(shouldShowInstallPrompt({ ...base, protectedLanding: true }), false);
  assert.equal(shouldShowInstallPrompt({ ...base, dismissedAt: base.now - 29 * 86400000 }), false);
  assert.equal(shouldShowInstallPrompt({ ...base, dismissedAt: base.now - 31 * 86400000 }), true);
  assert.equal(isDismissedRecently(base.now + 1000, base.now, PWA_INSTALL_DISMISS_MS), true);
  assert.equal(PWA_INSTALL_DISMISS_KEY, 'arena-pwa-install-dismissed-at');
  assert.equal(isProtectedInviteLanding({ search: '?room=XYZ9', pathname: '/train' }), true);
  assert.equal(isProtectedInviteLanding({ search: '?c=XYZ9', pathname: '/train' }), true);
  assert.equal(isProtectedInviteLanding({ search: '', pathname: '/j/abc' }), true);
  assert.equal(isProtectedInviteLanding({ search: '?mode=ai', pathname: '/train' }), false);
  assert.equal(isStandaloneMode({ navigator: { standalone: true } }), true);
  for (const lang of ['en', 'zh', 'ja', 'es', 'fr', 'de']) {
    const p = getInstallNudgeCopy(lang, true, false);
    const h = getInstallNudgeCopy(lang, false, false);
    assert.ok(p.message && h.message && p.actionLabel && p.closeLabel);
    assert.notEqual(p.message, h.message);
  }
});

test('T9 M 真实 JSDOM + MutationObserver：横幅挂载不死循环、关闭记忆、重开销毁', { timeout: 8000 }, async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<!doctype html><html><body><div id="battleCard"><div class="battle-result"><div class="battle-actions"><button id="resPlayAgain">Again</button></div></div></div></body></html>', {
    url: 'https://www.recallduel.com/train?mode=ai',
    pretendToBeVisual: true,
  });
  const w = dom.window;
  const prevMO = globalThis.MutationObserver;
  globalThis.MutationObserver = w.MutationObserver;
  let handle;
  try {
    handle = initPwaInstallNudge({ win: w, doc: w.document, variant: 'dark' });
    // 若发生微任务死循环，下面这个 macrotask 将永远无法执行
    await new Promise((resolve, reject) => {
      const timer = w.setTimeout(() => resolve('ok'), 60);
      w.setTimeout(() => reject(new Error('timer starved')), 3000);
    });
    const nudge1 = w.document.querySelector('.pwa-install-nudge');
    assert.ok(nudge1, '结算卡内出现安装提示');
    assert.equal(nudge1.parentElement.classList.contains('battle-result'), true, '挂在结算卡内部');
    assert.equal(nudge1.lastElementChild.classList.contains('pwa-nudge-close'), true, '关闭按钮位于末尾');
    assert.ok(!nudge1.querySelector('.pwa-nudge-install'), '无 beforeinstallprompt 不渲染安装按钮');

    // 再次触发一次外部 mutation + refresh 不应复制横幅或卡死微任务
    w.document.getElementById('battleCard').setAttribute('data-ping', '1');
    handle.refresh();
    await new Promise(r => w.setTimeout(r, 40));
    assert.equal(w.document.querySelectorAll('.pwa-install-nudge').length, 1);

    // 点击关闭：写入记忆且横幅消失，随后再触发也不出现
    nudge1.querySelector('.pwa-nudge-close').click();
    assert.equal(w.document.querySelector('.pwa-install-nudge'), null);
    const ts = Number(w.localStorage.getItem(PWA_INSTALL_DISMISS_KEY));
    assert.ok(Number.isFinite(ts) && Math.abs(Date.now() - ts) < 60000);
    handle.refresh();
    await new Promise(r => w.setTimeout(r, 30));
    assert.equal(w.document.querySelector('.pwa-install-nudge'), null);

    // 清除关闭记忆 + 重开销毁旧卡再出新结算卡 -> 可再次出现且不覆盖按钮
    w.localStorage.removeItem(PWA_INSTALL_DISMISS_KEY);
    const bc = w.document.getElementById('battleCard');
    bc.innerHTML = '<div>playing...</div>';
    handle.refresh();
    await new Promise(r => w.setTimeout(r, 20));
    assert.equal(w.document.querySelector('.pwa-install-nudge'), null, '非结算态不出现');
    bc.innerHTML = '<div class="battle-result"><div class="battle-actions"><button id="resPlayAgain">Again</button></div></div>';
    handle.refresh();
    await new Promise(r => w.setTimeout(r, 40));
    const nudge2 = w.document.querySelector('.pwa-install-nudge');
    assert.ok(nudge2 && nudge2.isConnected);
    assert.ok(bc.querySelector('#resPlayAgain'), '主按钮仍在');
  } finally {
    if (handle) handle.destroy();
    globalThis.MutationObserver = prevMO;
    w.close();
  }
});
