/**
 * Arena E5-02：200% 文本/整页放大 + 横屏（844×390 / 640×360）压力门禁（零第三方依赖）。
 *
 * 覆盖验收口径：
 *   1. 200% 两类模拟：
 *      - text-200：根字体放大到 32px（纯文本放大，Emulation pageScaleFactor 保持 1）；
 *      - page-200：CDP Emulation.setPageScaleFactor(2) 整页缩放（visualViewport.scale ≈ 2）。
 *      对 5 个代表对局（BD chess / BD ttt / ND 24-game / ND sudoku / MD /train）及各站首页
 *      测量主操作按钮：
 *        a) 可达可点击：滚动定位后落在视口（及缩放后的可视视口 visualViewport）内，
 *           且中心点 elementFromPoint 命中该按钮（或其子节点），不被其他控件拦截；
 *        b) 无重叠：可见主操作按钮 rect 两两相交检查（忽略祖先-子孙包含对，相交宽高均 >2px 判违例）。
 *      折叠 <details> 内未渲染子项通过 checkVisibility() 与 details[open] 检查排除。
 *   2. 横屏 844×390 与 640×360：
 *      真实 CDP 鼠标点击完成至少 1 次答题/选牌/落子操作；主选项与主操作键均在视口内
 *      且高度 >= 40px（0.5px 亚像素容差）；MD 题干计算字号 >= 14px；主按钮两两不重叠。
 *
 * CLI：
 *   node scripts/check-arena-e2e.mjs --suite=font-scale-landscape
 *   node scripts/check-arena-e2e.mjs --suite=font-scale-landscape --base-url=https://... --out=...
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  startStaticServer,
  launchChrome,
  openTouchPage,
  waitForExpr,
  readinessExprFor,
} from './touch-targets-core.mjs';

export const FONT_SCALE_ROOT_PX = 32;
export const PAGE_SCALE_FACTOR_200 = 2;
export const TEXT_SCALE_VIEWPORT = Object.freeze({ w: 390, h: 844 });
export const LANDSCAPE_VIEWPORTS = Object.freeze([
  Object.freeze({ w: 844, h: 390 }),
  Object.freeze({ w: 640, h: 360 }),
]);
export const LANDSCAPE_MIN_TARGET_H = 40;
export const LANDSCAPE_MIN_QUESTION_FONT = 14;
export const TARGET_SUBPIXEL_EPS = 0.5;
export const OVERLAP_MIN_EDGE_PX = 2;

export const FONT_SCALE_MATCHES = Object.freeze({
  bd: Object.freeze([
    Object.freeze({ id: 'bd-home', route: '/', primarySel: 'main a[href], main button, .arena-btn', readyExtra: 'document.querySelectorAll("main a[href], main button").length > 0' }),
    Object.freeze({ id: 'bd-chess', route: '/games/chess/?mode=ai', primarySel: '.arena-hud-back, .arena-hud-more, .arena-dock-btn', readyExtra: 'document.querySelectorAll("#bd-board svg").length >= 1' }),
    Object.freeze({ id: 'bd-ttt', route: '/games/tictactoe/?mode=ai', primarySel: '.arena-hud-back, .arena-hud-more, .arena-dock-btn', readyExtra: 'document.querySelectorAll("#bd-board svg").length >= 1' }),
  ]),
  nd: Object.freeze([
    Object.freeze({ id: 'nd-home', route: '/', primarySel: 'main a[href], main button, .arena-btn, .btn-primary, .cta', readyExtra: 'document.querySelectorAll("main a[href], main button").length > 0' }),
    Object.freeze({ id: 'nd-24', route: '/games/24-game/?mode=solo', primarySel: '#cards .card, #pad .op-btn, #actions button, #g24-sound', readyExtra: 'document.querySelectorAll("#cards .card").length >= 4' }),
    Object.freeze({ id: 'nd-sudoku', route: '/games/sudoku/?mode=solo', primarySel: '.pk[data-v], #undoBtn, #notesBtn, #autoBtn, #hintBtn, #newBtn', readyExtra: 'document.querySelectorAll(".c9cell").length >= 81' }),
  ]),
  md: Object.freeze([
    Object.freeze({ id: 'md-home', route: '/', primarySel: '#startAiBtn, .ar-btn-challenge, .ar-friend-link, .ar-daily-in, .ar-opt, .qz-entry-card, .qz-more summary, .qz-entry-all, .mx-card', readyExtra: 'document.querySelectorAll(".qz-entry-card").length >= 6' }),
    Object.freeze({ id: 'md-train', route: '/train?mode=ai', primarySel: '#battleOptions .battle-opt[data-idx], #arenaSfxBtn, #arenaMoreBtn, .battle-hint, #battleActions button', readyExtra: 'document.querySelectorAll("#battleOptions .battle-opt[data-idx]").length >= 4' }),
  ]),
});

export const LANDSCAPE_SCENARIOS = Object.freeze({
  bd: Object.freeze([
    Object.freeze({ id: 'bd-chess', route: '/games/chess/?mode=ai', kind: 'chess', primarySel: '.arena-dock-btn, .arena-icon-btn', boardSel: '#bd-board', readyExtra: 'document.querySelectorAll("#bd-board svg").length >= 1' }),
    Object.freeze({ id: 'bd-ttt', route: '/games/tictactoe/?mode=ai', kind: 'ttt', primarySel: '.arena-dock-btn, .arena-icon-btn', boardSel: '#bd-board', readyExtra: 'document.querySelectorAll("#bd-board svg").length >= 1' }),
  ]),
  nd: Object.freeze([
    Object.freeze({ id: 'nd-24', route: '/games/24-game/?mode=solo', kind: 'nd24', primarySel: '#cards .card, #pad .op-btn, #actions .btn, #g24-sound', boardSel: '#cards', readyExtra: 'document.querySelectorAll("#cards .card").length >= 4' }),
    Object.freeze({ id: 'nd-sudoku', route: '/games/sudoku/?mode=solo', kind: 'sudoku', primarySel: '#s9pad .pk, #padTools .btn', boardSel: '.s9-board', readyExtra: 'document.querySelectorAll(".c9cell").length >= 81' }),
  ]),
  md: Object.freeze([
    Object.freeze({ id: 'md-train', route: '/train?mode=ai', kind: 'mdtrain', primarySel: '#battleOptions .battle-opt[data-idx]', boardSel: '#battleOptions', questionSel: '#battleQuestion', readyExtra: 'document.querySelectorAll("#battleOptions .battle-opt[data-idx]").length >= 4' }),
  ]),
});

/** 纯函数：两个 {x,y,w,h} 矩形的相交宽高与面积 */
export function computeRectOverlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  const pw = Math.max(0, w);
  const ph = Math.max(0, h);
  return { w, h, area: pw * ph };
}

/** 纯函数：非包含关系元素对的两两重叠列表 */
export function findRectOverlaps(items, nestedPairs = []) {
  const nested = new Set((nestedPairs || []).map((p) => `${p[0]}:${p[1]}`));
  const out = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (nested.has(`${i}:${j}`)) continue;
      const ov = computeRectOverlap(items[i].rect, items[j].rect);
      if (ov.w > OVERLAP_MIN_EDGE_PX && ov.h > OVERLAP_MIN_EDGE_PX) {
        out.push({ a: items[i].label || items[i].sel || String(i), b: items[j].label || items[j].sel || String(j), w: Math.round(ov.w * 10) / 10, h: Math.round(ov.h * 10) / 10, area: Math.round(ov.area * 10) / 10 });
      }
    }
  }
  return out;
}

/** 纯函数：200% 缩放场景扫描结果评估 */
export function evaluateFontScaleScan(scan, opts = {}) {
  const items = (scan && scan.items) || [];
  const violations = [];
  const overlaps = findRectOverlaps(items, scan && scan.nested);
  const unreach = items.filter((it) => it.inViewport !== true || it.inVisualViewport !== true);
  const blocked = items.filter((it) => it.inViewport !== false && it.centerHit !== true);

  if (!items.length) violations.push('no-primary-controls-found');
  if (overlaps.length) violations.push(`overlap=${overlaps.length} (${overlaps.slice(0, 3).map((o) => `${o.a}x${o.b}`).join(', ')})`);
  if (unreach.length) violations.push(`unreachable=${unreach.length} (${unreach.slice(0, 3).map((it) => it.label || it.sel).join(', ')})`);
  if (blocked.length) violations.push(`center-hit-miss=${blocked.length} (${blocked.slice(0, 3).map((it) => `${it.label || it.sel}->${it.hitDesc || 'none'}`).join(', ')})`);

  if (scan && scan.mode === 'page-200' && !(Number(scan.vvScale) >= 1.99)) {
    violations.push(`page-scale-not-applied=${scan.vvScale}`);
  }
  if (scan && scan.mode === 'text-200' && !(Number(scan.rootFontPx) >= FONT_SCALE_ROOT_PX - 0.01)) {
    violations.push(`root-font-not-applied=${scan.rootFontPx}`);
  }

  return {
    ok: violations.length === 0,
    count: items.length,
    overlapCount: overlaps.length,
    unreachableCount: unreach.length,
    blockedCount: blocked.length,
    overlaps: overlaps.slice(0, 10),
    violations,
  };
}

/** 纯函数：横屏场景几何 + 真实交互结果评估 */
export function evaluateLandscapeScenario(scan, opts = {}) {
  const minH = opts.minTargetH || LANDSCAPE_MIN_TARGET_H;
  const primary = (scan && scan.primary) || [];
  const vp = scan.viewport || { w: 0, h: 0 };
  const violations = [];
  const below = primary.filter((p) => p.rect.h < minH - TARGET_SUBPIXEL_EPS);
  const outVp = primary.filter((p) => {
    const r = p.rect;
    return r.x < -1 || r.y < -1 || r.x + r.w > vp.w + 1 || r.y + r.h > vp.h + 1;
  });
  const overlaps = findRectOverlaps(primary, scan && scan.nested);

  if (!primary.length) violations.push('no-primary-controls-found');
  if (below.length) violations.push(`below${minH}=${below.length} (${below.slice(0, 3).map((p) => `${p.label || p.sel}:${Math.round(p.rect.h)}`).join(', ')})`);
  if (outVp.length) violations.push(`out-of-viewport=${outVp.length} (${outVp.slice(0, 3).map((p) => `${p.label || p.sel}@${Math.round(p.rect.y)}..${Math.round(p.rect.y + p.rect.h)}`).join(', ')})`);
  if (overlaps.length) violations.push(`overlap=${overlaps.length}`);

  if (scan.questionFontPx != null && Number(scan.questionFontPx) < LANDSCAPE_MIN_QUESTION_FONT - 0.01) {
    violations.push(`question-font=${scan.questionFontPx}<${LANDSCAPE_MIN_QUESTION_FONT}`);
  }
  if (scan.boardRect) {
    const b = scan.boardRect;
    const boardIn = b.x >= -1 && b.y >= -1 && b.x + b.w <= vp.w + 1 && b.y + b.h <= vp.h + 1;
    if (!boardIn) violations.push(`board-out-of-viewport=${Math.round(b.y)}..${Math.round(b.y + b.h)}`);
  }
  if (scan.actionOk !== true) violations.push(`action-failed: ${scan.actionDetail || 'no-state-change'}`);

  return {
    ok: violations.length === 0,
    below40Count: below.length,
    outOfViewportCount: outVp.length,
    overlapCount: overlaps.length,
    actionOk: scan.actionOk === true,
    violations,
  };
}

/** 浏览器内采集主操作按钮 rect（必须自包含、可 toString 序列化，无外部闭包引用） */
export function collectFontScaleItemsInBrowser(cfg) {
  var raw = Array.prototype.slice.call(document.querySelectorAll(cfg.selector));
  var seenSet = new Set();
  raw = raw.filter(function (el) { if (seenSet.has(el)) return false; seenSet.add(el); return true; });
  var vis = raw.filter(function (el) {
    var cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.05) return false;
    if (el.closest('[hidden]')) return false;
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    var d = el.closest('details:not([open])');
    if (d) { var s = el.closest('summary'); if (!s || !d.contains(s)) return false; }
    var r = el.getBoundingClientRect();
    return r.width >= 4 && r.height >= 4;
  });
  var items = vis.map(function (el, i) {
    var r = el.getBoundingClientRect();
    var cls = el.className && el.className.baseVal !== undefined ? el.className.baseVal : (el.className || '');
    return {
      i: i,
      tag: el.tagName,
      sel: el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + String(cls).split(' ').filter(Boolean)[0],
      label: (el.id || String(cls).split(' ')[0] || el.tagName) + ':' + String(el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 18),
      rect: { x: r.x, y: r.y, w: r.width, h: r.height },
    };
  });
  var nested = [];
  for (var i = 0; i < vis.length; i++) {
    for (var j = i + 1; j < vis.length; j++) {
      if (vis[i].contains(vis[j]) || vis[j].contains(vis[i])) nested.push([i, j]);
    }
  }
  var vv = window.visualViewport || { scale: 1 };
  return {
    items: items,
    nested: nested,
    meta: {
      vvScale: Number(vv.scale || 1),
      rootFontPx: parseFloat(getComputedStyle(document.documentElement).fontSize) || 16,
      docScrollW: document.documentElement.scrollWidth,
    },
  };
}

/** 浏览器内逐按钮滚动定位并检查视口可达与中心命中（自包含函数） */
export function measureFontScaleReachInBrowser(cfg) {
  var raw = Array.prototype.slice.call(document.querySelectorAll(cfg.selector));
  var seenSet = new Set();
  raw = raw.filter(function (el) { if (seenSet.has(el)) return false; seenSet.add(el); return true; });
  var vis = raw.filter(function (el) {
    var cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.05) return false;
    if (el.closest('[hidden]')) return false;
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    var d = el.closest('details:not([open])');
    if (d) { var s = el.closest('summary'); if (!s || !d.contains(s)) return false; }
    var r = el.getBoundingClientRect();
    return r.width >= 4 && r.height >= 4;
  });
  return vis.map(function (el, idx) {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    var vv = window.visualViewport;
    var r = el.getBoundingClientRect();
    if (vv && vv.width < window.innerWidth - 1) {
      for (var k = 0; k < 4; k++) {
        r = el.getBoundingClientRect();
        var dx = (r.left + r.width / 2) - (vv.offsetLeft + vv.width / 2);
        var dy = (r.top + r.height / 2) - (vv.offsetTop + vv.height / 2);
        if (Math.abs(dx) < 2 && Math.abs(dy) < 2) break;
        window.scrollBy(dx, dy);
      }
      r = el.getBoundingClientRect();
    }
    var cx = r.left + r.width / 2;
    var cy = r.top + r.height / 2;
    var inViewport = cx >= 0 && cy >= 0 && cx <= window.innerWidth && cy <= window.innerHeight && r.bottom > 0 && r.top < window.innerHeight;
    var inVisualViewport = !vv ? inViewport : (cx >= vv.offsetLeft - 1 && cx <= vv.offsetLeft + vv.width + 1 && cy >= vv.offsetTop - 1 && cy <= vv.offsetTop + vv.height + 1);
    var hit = inViewport ? document.elementFromPoint(cx, cy) : null;
    var centerHit = !!(hit && (hit === el || el.contains(hit)));
    var hitDesc = hit ? (hit.tagName + '.' + String(hit.className && hit.className.baseVal !== undefined ? hit.className.baseVal : hit.className || '').slice(0, 30)) : null;
    return { idx: idx, inViewport: inViewport, inVisualViewport: inVisualViewport, centerHit: centerHit, hitDesc: hitDesc, cx: cx, cy: cy };
  });
}

export function matchReadyExpr(site, route, extra) {
  const base = readinessExprFor(site, route);
  return extra ? `(${base}) && (${extra})` : base;
}

const SLEEP = (ms) => new Promise((r) => setTimeout(r, ms));

const FREEZE_INJECT_EXPR = `(function(){
  if (document.getElementById('e502-freeze')) return true;
  if (!document.head) return false;
  var st = document.createElement('style');
  st.id = 'e502-freeze';
  st.textContent = '*,*::before,*::after{animation-duration:0.001s!important;animation-delay:0s!important;transition-duration:0.001s!important;transition-delay:0s!important;}';
  document.head.appendChild(st);
  return true;
})()`;

async function cdpClickSelector(cdp, session, selector, indexInDom = 0) {
  const pt = await session.evaluate(`(function(sel, nth){
    var els = Array.prototype.slice.call(document.querySelectorAll(sel)).filter(function(el){
      var cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) return false;
      var r = el.getBoundingClientRect(); return r.width >= 2 && r.height >= 2;
    });
    var el = els[nth]; if (!el) return null;
    var r = el.getBoundingClientRect();
    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    var hit = document.elementFromPoint(cx, cy);
    var ok = !!(hit && (hit === el || el.contains(hit)));
    return { x: cx, y: cy, w: r.width, h: r.height, hitOk: ok, hitDesc: hit ? (hit.tagName + '.' + (hit.getAttribute('class') || '')).slice(0, 50) : null };
  })(${JSON.stringify(selector)}, ${indexInDom})`);
  if (!pt || !pt.hitOk) return { clicked: false, pt };
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, session.sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, session.sessionId);
  await SLEEP(280);
  return { clicked: true, pt };
}

async function runLandscapeAction(cdp, session, kind) {
  if (kind === 'chess') {
    const sigExpr = `Array.from(document.querySelectorAll('#bd-board .ch-piece')).map(function(p){return p.getAttribute('transform') || '';}).join('|')`;
    const beforeSig = await session.evaluate(sigExpr);
    const squares = await session.evaluate(`Array.from(document.querySelectorAll('g.ch-cell[data-sq]')).map(function(g){return g.getAttribute('data-sq');})`);
    for (const sq of squares.slice(0, 16)) {
      const r1 = await cdpClickSelector(cdp, session, `g.ch-cell[data-sq="${sq}"]`);
      if (!r1.clicked) continue;
      const nTo = await session.evaluate(`document.querySelectorAll('g.ch-cell[data-to]').length`);
      if (nTo > 0) {
        const r2 = await cdpClickSelector(cdp, session, 'g.ch-cell[data-to]');
        await SLEEP(350);
        const afterSig = await session.evaluate(sigExpr);
        return { ok: Boolean(r2.clicked && afterSig && afterSig !== beforeSig), detail: `sq=${sq} move ${beforeSig === afterSig ? 'unchanged' : 'changed'} hitTo=${r2.clicked}` };
      }
    }
    return { ok: false, detail: 'no-chess-move-executed' };
  }
  if (kind === 'ttt') {
    const before = await session.evaluate(`document.getElementById('bd-board').innerHTML`);
    const r = await cdpClickSelector(cdp, session, 'g.ttt-cell[data-i="4"]');
    const r2 = r.clicked ? r : await cdpClickSelector(cdp, session, 'g.ttt-cell[data-i="0"]');
    await SLEEP(300);
    const after = await session.evaluate(`document.getElementById('bd-board').innerHTML`);
    return { ok: Boolean(r2.clicked && after !== before), detail: `ttt-click hitOk=${r2.clicked} domChanged=${after !== before}` };
  }
  if (kind === 'nd24') {
    const fExpr = `(function(){var f=document.getElementById('formula');var s=document.getElementById('exprStage');return (f?f.textContent:'')+'|'+((s&&s.getAttribute('data-len'))||'');})()`;
    const before = await session.evaluate(fExpr);
    const r = await cdpClickSelector(cdp, session, '#cards .card[data-i="0"]');
    const after = await session.evaluate(fExpr);
    return { ok: Boolean(r.clicked && after !== before), detail: `24-card click=${r.clicked} expr: ${String(before).slice(0, 40)} => ${String(after).slice(0, 40)}` };
  }
  if (kind === 'sudoku') {
    const emptyIdx = await session.evaluate(`(function(){
      var cs = Array.from(document.querySelectorAll('.c9cell'));
      for (var i = 0; i < cs.length; i++) {
        var c = cs[i];
        if (c.classList.contains('given')) continue;
        if ((c.innerHTML || '').trim() === '') {
          var r = c.getBoundingClientRect();
          if (r.width >= 8 && r.height >= 8) return Number(c.dataset.i);
        }
      }
      return -1;
    })()`);
    if (emptyIdx < 0) return { ok: false, detail: 'no-empty-sudoku-cell' };
    const cellSel = `.c9cell[data-i="${emptyIdx}"]`;
    const beforeCell = await session.evaluate(`(function(){var c=document.querySelector('${cellSel}');return c?c.innerHTML:'';})()`);
    const r1 = await cdpClickSelector(cdp, session, cellSel);
    const tabIdx = await session.evaluate(`(function(){var c=document.querySelector('${cellSel}');return c?c.tabIndex:-1;})()`);
    const padSel = '.s9-pad .pk[data-v]:not(.done):not([disabled])';
    const beforeFilled = await session.evaluate(`document.querySelectorAll('.c9cell span').length`);
    const r2 = await cdpClickSelector(cdp, session, padSel);
    const afterCell = await session.evaluate(`(function(){var c=document.querySelector('${cellSel}');return c?c.innerHTML:'';})()`);
    const afterFilled = await session.evaluate(`document.querySelectorAll('.c9cell span').length`);
    const ok = Boolean(r1.clicked && r2.clicked && (tabIdx === 0 || beforeCell !== afterCell || beforeFilled !== afterFilled));
    return { ok, detail: `sudoku cell=${emptyIdx} click=${r1.clicked} tab=${tabIdx} padClick=${r2.clicked} htmlChanged=${beforeCell !== afterCell}` };
  }
  if (kind === 'mdtrain') {
    const phaseExpr = `(function(){var s=document.getElementById('battleStage');return s?s.getAttribute('data-phase'):'';})()`;
    const beforePhase = await session.evaluate(phaseExpr);
    const r = await cdpClickSelector(cdp, session, '#battleOptions .battle-opt[data-idx="0"]');
    await SLEEP(350);
    const after = await session.evaluate(`(function(){var s=document.getElementById('battleStage');var ph=s?s.getAttribute('data-phase'):'';var marked=document.querySelectorAll('#battleOptions .battle-opt.picked, #battleOptions .battle-opt.correct, #battleOptions .battle-opt.wrong').length;return ph+'|'+marked;})()`);
    const ok = Boolean(r.clicked && (after.split('|')[0] !== beforePhase || Number(after.split('|')[1]) > 0));
    return { ok, detail: `md-train opt0 click=${r.clicked} inPlace=${Boolean(r.pt && r.pt.hitOk)} phase ${beforePhase} => ${after}` };
  }
  return { ok: false, detail: 'unknown-kind-' + kind };
}

export async function runFontScaleLandscapeGate(opts = {}) {
  const t0 = Date.now();
  const startedAt = new Date().toISOString();
  const site = opts.site || 'bd';
  if (!FONT_SCALE_MATCHES[site]) throw new Error('未知站点: ' + site);
  const distDir = opts.distDir;
  let origin = (opts.baseUrl || '').replace(/\/$/, '');
  let srv = null;
  if (!origin) {
    if (!distDir || !fs.existsSync(path.join(distDir, 'index.html'))) throw new Error(`缺少 dist/index.html (${distDir})，请先 pnpm build 或传 --base-url`);
    srv = await startStaticServer(distDir);
    origin = srv.origin;
  }
  const chrome = await launchChrome(opts.chrome);
  const scaleCases = [];
  const landscapeCases = [];
  const only = opts.only ? String(opts.only) : '';

  try {
    if (only !== 'landscape') {
      for (const m of FONT_SCALE_MATCHES[site]) {
        for (const mode of ['text-200', 'page-200']) {
          const s = await openTouchPage(chrome.cdp, { viewport: { ...TEXT_SCALE_VIEWPORT }, mockMdApi: site === 'md' });
          try {
            const preSource = `try{localStorage.setItem('duel_consent','granted');}catch(e){}${mode === 'text-200' ? `document.documentElement.style.fontSize='${FONT_SCALE_ROOT_PX}px';` : ''}`;
            await chrome.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: preSource }, s.sessionId);
            await chrome.cdp.send('Page.navigate', { url: origin + m.route }, s.sessionId);
            const ready = await waitForExpr(s.evaluate, matchReadyExpr(site, m.route, m.readyExtra), 25000);
            await SLEEP(600);
            await s.evaluate(FREEZE_INJECT_EXPR);
            await SLEEP(250);
            await s.evaluate(FREEZE_INJECT_EXPR);
            if (mode === 'text-200') await s.evaluate(`document.documentElement.style.fontSize='${FONT_SCALE_ROOT_PX}px'`);
            if (mode === 'page-200') await chrome.cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: PAGE_SCALE_FACTOR_200 }, s.sessionId);
            await SLEEP(400);

            const collectFn = `(${collectFontScaleItemsInBrowser.toString()})(${JSON.stringify({ selector: m.primarySel })})`;
            const reachFn = `(${measureFontScaleReachInBrowser.toString()})(${JSON.stringify({ selector: m.primarySel })})`;
            const collected = await s.evaluate(collectFn);
            const reach = await s.evaluate(reachFn);
            const items = collected.items.map((it, idx) => {
              const r = reach.find((x) => x.idx === idx) || {};
              return { ...it, inViewport: r.inViewport, inVisualViewport: r.inVisualViewport, centerHit: r.centerHit, hitDesc: r.hitDesc };
            });
            const res = evaluateFontScaleScan({
              items,
              nested: collected.nested,
              mode,
              vvScale: collected.meta.vvScale,
              rootFontPx: collected.meta.rootFontPx,
            });
            const rec = {
              name: `${m.id}@${mode}`,
              ok: ready && res.ok,
              count: res.count,
              overlapCount: res.overlapCount,
              unreachableCount: res.unreachableCount,
              blockedCount: res.blockedCount,
              violations: ready ? res.violations : ['not-rendered-ready'],
              overlaps: res.overlaps,
              meta: collected.meta,
            };
            scaleCases.push(rec);
          } finally {
            await s.close();
          }
        }
      }
    }

    if (only !== 'scale') {
      for (const sc of LANDSCAPE_SCENARIOS[site]) {
        for (const vp of LANDSCAPE_VIEWPORTS) {
          const s = await openTouchPage(chrome.cdp, { viewport: { ...vp }, mockMdApi: site === 'md' });
          try {
            await chrome.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: "try{localStorage.setItem('duel_consent','granted');}catch(e){}" }, s.sessionId);
            await chrome.cdp.send('Page.navigate', { url: origin + sc.route }, s.sessionId);
            const ready = await waitForExpr(s.evaluate, matchReadyExpr(site, sc.route, sc.readyExtra), 25000);
            await SLEEP(700);
            await s.evaluate(FREEZE_INJECT_EXPR);
            await SLEEP(250);
            await s.evaluate(FREEZE_INJECT_EXPR);
            await SLEEP(250);

            const before = await s.evaluate(`(${collectFontScaleItemsInBrowser.toString()})(${JSON.stringify({ selector: sc.primarySel })})`);
            const boardRect = await s.evaluate(`(function(){var el=document.querySelector(${JSON.stringify(sc.boardSel)});if(!el)return null;var r=el.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};})()`);
            const questionFontPx = sc.questionSel
              ? await s.evaluate(`(function(){var el=document.querySelector(${JSON.stringify(sc.questionSel)});return el?parseFloat(getComputedStyle(el).fontSize):0;})()`)
              : undefined;

            const act = await runLandscapeAction(chrome.cdp, s, sc.kind);
            const afterScan = await s.evaluate(`(${collectFontScaleItemsInBrowser.toString()})(${JSON.stringify({ selector: sc.primarySel })})`);
            const afterOverlaps = findRectOverlaps(afterScan.items, afterScan.nested);

            const res = evaluateLandscapeScenario({
              viewport: vp,
              primary: before.items,
              nested: before.nested,
              boardRect,
              questionFontPx,
              actionOk: act.ok,
              actionDetail: act.detail,
            });
            const violations = [...res.violations];
            if (!ready) violations.push('not-rendered-ready');
            if (afterOverlaps.length) violations.push(`post-action-overlap=${afterOverlaps.length}`);
            const rec = {
              name: `${sc.id}@${vp.w}x${vp.h}`,
              ok: ready && res.ok && afterOverlaps.length === 0,
              primaryCount: before.items.length,
              below40Count: res.below40Count,
              outOfViewportCount: res.outOfViewportCount,
              overlapCount: res.overlapCount,
              questionFontPx: questionFontPx == null ? null : Math.round(questionFontPx * 10) / 10,
              actionOk: act.ok,
              actionDetail: act.detail,
              violations,
            };
            landscapeCases.push(rec);
          } finally {
            await s.close();
          }
        }
      }
    }
  } finally {
    await chrome.close();
    if (srv) srv.server.close();
  }

  const all = [...scaleCases, ...landscapeCases];
  const passed = all.filter((c) => c.ok).length;
  return {
    ok: all.length > 0 && passed === all.length,
    site,
    startedAt,
    durationMs: Date.now() - t0,
    totalCases: all.length,
    passedCases: passed,
    scaleCases,
    landscapeCases,
  };
}

export function parseFontScaleArgv(argv = process.argv.slice(2)) {
  const out = {};
  for (const a of argv) {
    const m = String(a).match(/^--([^=]+)(?:=(.*))?$/);
    if (m) out[m[1]] = m[2] === undefined ? true : m[2];
  }
  return out;
}

export async function runFontScaleLandscapeCli(defaults = {}) {
  const argv = parseFontScaleArgv();
  const site = String(argv.site || defaults.defaultSite || 'bd');
  const outPath = path.resolve(process.cwd(), String(argv.out || 'font-scale-landscape-report.json'));
  try {
    const report = await runFontScaleLandscapeGate({
      site,
      baseUrl: argv['base-url'] || process.env.PREVIEW_BASE_URL || '',
      distDir: argv['dist-dir'] ? path.resolve(String(argv['dist-dir'])) : defaults.defaultDistDir,
      chrome: argv.chrome || process.env.CHROME_BIN || undefined,
      only: argv.only ? String(argv.only) : '',
    });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    for (const r of report.scaleCases) {
      console.log(`[font-scale] ${r.ok ? 'PASS' : 'FAIL'} ${r.name} primary=${r.count} overlap=${r.overlapCount} unreachable=${r.unreachableCount} blocked=${r.blockedCount} vvScale=${r.meta && r.meta.vvScale} rootFont=${r.meta && r.meta.rootFontPx}`);
      for (const v of r.violations || []) console.log(`  ERROR ${v}`);
    }
    for (const r of report.landscapeCases) {
      console.log(`[landscape] ${r.ok ? 'PASS' : 'FAIL'} ${r.name} primary=${r.primaryCount} below40=${r.below40Count} outVp=${r.outOfViewportCount} overlap=${r.overlapCount} qFont=${r.questionFontPx} actionOk=${r.actionOk} (${r.actionDetail})`);
      for (const v of r.violations || []) console.log(`  ERROR ${v}`);
    }
    console.log(`[font-scale-landscape] summary cases=${report.passedCases}/${report.totalCases} site=${site} report=${outPath}`);
    if (report.ok) {
      console.log('ALL_FONT_SCALE_LANDSCAPE_GREEN');
      return 0;
    }
    return 1;
  } catch (e) {
    console.error('[font-scale-landscape] fatal:', e && e.stack ? e.stack : e);
    return 1;
  }
}
