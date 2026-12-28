/**
 * E2-14：Apple HIG 非豁免触控热区 >=44x44 浏览器门禁核心（三站字节级一致，零第三方依赖）。
 *
 * 纯策略函数（classifyExemption / evaluateTouchScan / validateExemptionEntries）与 DOM 采集函数分离：
 * - Node 侧纯函数可单测（尺寸、中心/边缘 2px elementFromPoint 命中、热区重叠、豁免原因白名单）。
 * - 浏览器侧 collectTouchPageInBrowser 只做几何与 elementFromPoint 实测采集，不做策略放宽。
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';

export const TOUCH_TARGET_MIN = 44;
export const TOUCH_EPS = 0.5;
export const INLINE_LINK_MIN_LH_RATIO = 1.5;
export const TOUCH_CANDIDATE_SELECTOR = 'button, [role="button"], a[href], input:not([type="hidden"]), select, summary';

export const EXEMPTION_RULES = Object.freeze([
  Object.freeze({
    reason: 'inline-text-link',
    description: '正文/面包屑/页脚句段内 display:inline 的真实行内文字链接（不在 nav 内），计算行高与字号比 >= 1.5；不扩 ::after 热区以免覆盖相邻文字造成误点',
  }),
]);
export const EXEMPTION_REASONS = Object.freeze(EXEMPTION_RULES.map((r) => r.reason));

/**
 * 三站各 4 个核心页面（首页 home、代表大厅 lobby、对局 match、daily 槽位）。
 * 注意：BoardDuel 仓库无 /daily/ 路由（无 daily/index.html，构建 dist 也不含），
 * 故 BD daily 槽位显式映射到第二代表对局页 /games/gomoku/?mode=ai 并在 note 中记录。
 */
export const TOUCH_CORE_PAGES = Object.freeze({
  bd: Object.freeze([
    Object.freeze({ slot: 'home', label: '首页', path: '/' }),
    Object.freeze({ slot: 'lobby', label: '代表大厅', path: '/games/chess/lobby/' }),
    Object.freeze({ slot: 'match', label: '对局', path: '/games/chess/?mode=ai' }),
    Object.freeze({ slot: 'daily', label: 'daily 槽位（BD 无 /daily/，映射第二代表对局）', path: '/games/gomoku/?mode=ai', note: 'BD has no /daily/ route; mapped to representative gomoku match' }),
  ]),
  nd: Object.freeze([
    Object.freeze({ slot: 'home', label: '首页', path: '/' }),
    Object.freeze({ slot: 'lobby', label: '代表大厅', path: '/games/sudoku/lobby/' }),
    Object.freeze({ slot: 'match', label: '对局', path: '/games/sudoku/?mode=solo' }),
    Object.freeze({ slot: 'daily', label: '每日专题 /daily/', path: '/daily/' }),
  ]),
  md: Object.freeze([
    Object.freeze({ slot: 'home', label: '首页', path: '/' }),
    Object.freeze({ slot: 'lobby', label: '代表大厅', path: '/games/knowledge-duel/lobby/' }),
    Object.freeze({ slot: 'match', label: '对局 /train?mode=ai', path: '/train?mode=ai' }),
    Object.freeze({ slot: 'daily', label: '每日专题 /daily/', path: '/daily/' }),
  ]),
});

export const DEFAULT_TOUCH_VIEWPORTS = Object.freeze([
  Object.freeze({ w: 390, h: 844 }),
  Object.freeze({ w: 360, h: 640 }),
]);

export function classifyExemption(item, opts = {}) {
  const minRatio = opts.minLineHeightRatio || INLINE_LINK_MIN_LH_RATIO;
  const fontSize = Number(item.fontSize) || 0;
  const lh = item.lineHeightPx === null || item.lineHeightPx === undefined ? NaN : Number(item.lineHeightPx);
  const ratio = fontSize > 0 && Number.isFinite(lh) ? lh / fontSize : 0;
  // 显式白名单仅一条：inline-text-link。独立按钮/块级链接/nav 链接一律不豁免。
  if (
    item.tag === 'a' &&
    item.display === 'inline' &&
    !item.inNav &&
    ratio >= minRatio - 1e-6
  ) {
    return { exempt: true, reason: 'inline-text-link', ratio: Number(ratio.toFixed(3)) };
  }
  return { exempt: false, reason: null, ratio: Number(ratio.toFixed(3)) };
}

export function validateExemptionEntries(entries) {
  const allowed = new Set(EXEMPTION_REASONS);
  const bad = [];
  (entries || []).forEach((e, i) => {
    if (!e || typeof e.reason !== 'string' || !e.reason.trim() || !allowed.has(e.reason)) bad.push(i);
  });
  return bad;
}

function rectEdgesFromBox(b) {
  if (!b) return null;
  if ('left' in b) return { l: b.left, t: b.top, r: b.right, b: b.bottom };
  return { l: b.x, t: b.y, r: b.x + b.w, b: b.y + b.h };
}

function intersectionArea(a, b) {
  const iw = Math.min(a.r, b.r) - Math.max(a.l, b.l);
  const ih = Math.min(a.b, b.b) - Math.max(a.t, b.t);
  return iw > 1 && ih > 1 ? { iw, ih, area: iw * ih } : null;
}

export function evaluateTouchScan(scan, opts = {}) {
  const minTarget = Number(opts.minTarget || TOUCH_TARGET_MIN);
  const eps = Number(opts.eps !== undefined ? opts.eps : TOUCH_EPS);
  const items = Array.isArray(scan && scan.items) ? scan.items : [];
  const violations = [];
  const exemptions = [];
  const nonExempt = [];
  let below44TargetCount = 0;

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const key = `${it.sel}@${it.idx !== undefined ? it.idx : i}`;
    const cls = classifyExemption(it, opts);
    if (cls.exempt) {
      exemptions.push({ key, sel: it.sel, text: it.text || '', reason: cls.reason, lineHeightRatio: cls.ratio, w: it.rect.w, h: it.rect.h });
      continue;
    }
    nonExempt.push({ it, key });
    const w = Number(it.rect && it.rect.w) || 0;
    const h = Number(it.rect && it.rect.h) || 0;
    let belowThis = false;
    if (!(w >= minTarget - eps && h >= minTarget - eps)) {
      belowThis = true;
      violations.push({ code: 'target-below-44x44', key, sel: it.sel, text: it.text || '', w, h, detail: `非豁免热区 ${w}x${h} < ${minTarget}x${minTarget}` });
    }
    const ew = Number(it.effRect && it.effRect.width) || 0;
    const eh = Number(it.effRect && it.effRect.height) || 0;
    if (!(ew >= minTarget - eps && eh >= minTarget - eps)) {
      belowThis = true;
      violations.push({ code: 'effective-hit-below-44x44', key, sel: it.sel, w: ew, h: eh, detail: `elementFromPoint 实测有效热区 ${ew}x${eh} < ${minTarget}x${minTarget}` });
    }
    if (belowThis) below44TargetCount++;
    if (it.centerHit !== true) {
      violations.push({ code: 'center-hit-miss', key, sel: it.sel, detail: '中心点 elementFromPoint 未命中自身或其后代' });
    }
    const ih = Array.isArray(it.innerEdgeHits) ? it.innerEdgeHits : [];
    if (ih.length !== 4 || ih.some((v) => v !== true)) {
      violations.push({ code: 'inner-edge-2px-miss', key, sel: it.sel, innerEdgeHits: ih, innerHitTargets: it.innerHitTargets || [], detail: `按钮边缘内 2px elementFromPoint 未全部命中自身: ${JSON.stringify(it.innerHitTargets || [])}` });
    }
  }

  // 相邻/非豁免目标有效热区重叠检查（document 坐标系对非 fixed，视口坐标系对 fixed 同类）
  for (let i = 0; i < nonExempt.length; i++) {
    for (let j = i + 1; j < nonExempt.length; j++) {
      const a = nonExempt[i], b = nonExempt[j];
      const fixedA = !!a.it.isFixed, fixedB = !!b.it.isFixed;
      if (fixedA !== fixedB) continue;
      const ra = rectEdgesFromBox(fixedA ? a.it.effRect : (a.it.effDocRect || a.it.effRect));
      const rb = rectEdgesFromBox(fixedB ? b.it.effRect : (b.it.effDocRect || b.it.effRect));
      if (!ra || !rb) continue;
      const hit = intersectionArea(ra, rb);
      if (hit) {
        violations.push({ code: 'hit-area-overlap', sel: `${a.key} <-> ${b.key}`, area: Math.round(hit.area), detail: `非豁免目标有效热区重叠 ${hit.iw.toFixed(1)}x${hit.ih.toFixed(1)}px aEff=${JSON.stringify(fixedA ? a.it.effRect : a.it.effDocRect)} bEff=${JSON.stringify(fixedB ? b.it.effRect : b.it.effDocRect)} aRect=${JSON.stringify(a.it.rect)} bRect=${JSON.stringify(b.it.rect)}` });
      }
    }
  }

  const missingReasonIdx = validateExemptionEntries(exemptions);
  if (missingReasonIdx.length) {
    violations.push({ code: 'exemption-missing-reason', detail: `豁免白名单元素缺少豁免原因: index=${missingReasonIdx.join(',')}` });
  }

  return {
    ok: violations.length === 0,
    totalInteractive: items.length,
    nonExemptCount: nonExempt.length,
    exemptCount: exemptions.length,
    nonExemptBelow44Count: below44TargetCount,
    overlapCount: violations.filter((v) => v.code === 'hit-area-overlap').length,
    exemptionMissingReasonCount: missingReasonIdx.length,
    exemptions,
    violations,
  };
}

/**
 * 浏览器内执行（通过 fn.toString() 注入，禁止引用闭包外部变量）。
 * 仅采集 DOM 几何、样式与 elementFromPoint 归属，策略全部在 Node 侧判定。
 */
export function collectTouchPageInBrowser(cfg) {
  const SELECTOR = cfg.selector;
  const doc = document;
  const root = doc.documentElement;
  // 测量期间瞬时冻结 CSS transition/animation（不覆盖 transform 终值），避免滚动揭示动画中途造成瞬态边缘遮挡误判
  const freezeStyle = doc.createElement('style');
  freezeStyle.id = 'e214-touch-measure-freeze';
  freezeStyle.textContent = '*,*::before,*::after{animation-duration:0s !important;animation-delay:0s !important;transition-duration:0s !important;transition-delay:0s !important;}';
  (doc.head || root).appendChild(freezeStyle);
  const origX = window.scrollX, origY = window.scrollY;
  const prevSB = root.style.scrollBehavior;
  root.style.scrollBehavior = 'auto';
  window.scrollTo(0, 0);

  const isFixedEl = (el) => getComputedStyle(el).position === 'fixed';
  const visibleBase = (el) => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
    if (cs.pointerEvents === 'none') return false;
    if (cs.opacity !== undefined && Number(cs.opacity) === 0) return false;
    if (typeof el.checkVisibility === 'function') {
      try { if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false; } catch (e) {}
    }
    if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
    if (el.closest('details:not([open])') && !el.closest('details:not([open]) > summary')) return false;
    if (el.matches('button:disabled, input:disabled, select:disabled, [aria-disabled="true"]')) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    // 水平完全在视口外（关闭态抽屉）或 fixed 且垂直完全在视口外（如未聚焦 skip-link）不视为当前可见控件
    if (r.right <= 0 || r.left >= window.innerWidth) return false;
    if (cs.position === 'fixed' && (r.bottom <= 0 || r.top >= window.innerHeight)) return false;
    if (cs.position === 'sticky' && r.bottom <= 0) return false;
    return true;
  };

  const allEls = Array.from(doc.querySelectorAll(SELECTOR)).filter(visibleBase);
  const topEls = allEls.filter((el) => !allEls.some((other) => other !== el && other.contains(el)));

  const selOf = (el) => {
    if (el.id) return '#' + el.id;
    const tag = el.tagName.toLowerCase();
    const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return tag + cls;
  };

  const items = [];
  for (let idx = 0; idx < topEls.length; idx++) {
    const el = topEls[idx];
    if (!visibleBase(el)) continue;
    const beforeCs = getComputedStyle(el);
    if (beforeCs.position !== 'fixed') {
      try { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch (e) { el.scrollIntoView(false); }
    }
    const r = el.getBoundingClientRect();
    const sx = window.scrollX, sy = window.scrollY;
    const cs = getComputedStyle(el);
    const vw = window.innerWidth, vh = window.innerHeight;
    const cx = Math.min(vw - 1, Math.max(0, r.left + r.width / 2));
    const cy = Math.min(vh - 1, Math.max(0, r.top + r.height / 2));

    const hitSelf = (x, y) => {
      if (x < 0 || x >= vw || y < 0 || y >= vh) return false;
      const h = doc.elementFromPoint(x, y);
      return !!h && (h === el || el.contains(h));
    };

    const centerHit = hitSelf(Math.round(cx), Math.round(cy));
    const insetX = Math.min(2, Math.max(0.5, r.width / 4));
    const insetY = Math.min(2, Math.max(0.5, r.height / 4));
    const innerPts = [
      [r.left + insetX, cy],
      [r.right - insetX, cy],
      [cx, r.top + insetY],
      [cx, r.bottom - insetY],
    ];
    const innerEdgeHits = innerPts.map(([x, y]) => hitSelf(Math.round(x), Math.round(y)));
    const describeHit = (x, y) => {
      if (x < 0 || x >= vw || y < 0 || y >= vh) return 'outside-viewport';
      const h = doc.elementFromPoint(x, y);
      if (!h) return 'null';
      if (h === el || el.contains(h)) return 'self';
      const b = h.getBoundingClientRect();
      return `${h.tagName.toLowerCase()}#${h.id || ''}.${typeof h.className === 'string' ? h.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}@${b.left.toFixed(1)},${b.top.toFixed(1)},${b.width.toFixed(1)}x${b.height.toFixed(1)}`;
    };
    const innerHitTargets = innerPts.map(([x, y]) => describeHit(Math.round(x), Math.round(y)));

    // 从中心行/列向四周射线探测 elementFromPoint 实际可点击归属（含 ::after 扩区，且自然排除被他人覆盖区）
    let effLeft = r.left, effRight = r.right, effTop = r.top, effBottom = r.bottom;
    if (centerHit) {
      const rcx = Math.round(cx), rcy = Math.round(cy);
      let l = Math.floor(r.left), rr = Math.ceil(r.right) - 1;
      let u = Math.floor(r.top), d = Math.ceil(r.bottom) - 1;
      const maxStep = 40;
      while (l - 1 >= 0 && l - 1 >= r.left - maxStep && hitSelf(l - 1, rcy)) l--;
      while (rr + 1 <= vw - 1 && rr + 1 <= r.right + maxStep && hitSelf(rr + 1, rcy)) rr++;
      while (u - 1 >= 0 && u - 1 >= r.top - maxStep && hitSelf(rcx, u - 1)) u--;
      while (d + 1 <= vh - 1 && d + 1 <= r.bottom + maxStep && hitSelf(rcx, d + 1)) d++;
      effLeft = l; effRight = rr + 1; effTop = u; effBottom = d + 1;
    }
    const effW = effRight - effLeft, effH = effBottom - effTop;

    const outerPts = [
      [r.left - 2, cy],
      [r.right + 2, cy],
      [cx, r.top - 2],
      [cx, r.bottom + 2],
    ];
    const outerEdgeHits = outerPts.map(([x, y]) => {
      if (x < 0 || x >= vw || y < 0 || y >= vh) return 'outside-viewport';
      const h = doc.elementFromPoint(x, y);
      if (!h) return 'none';
      if (h === el || el.contains(h)) return 'self';
      if (h.closest && h.closest('button, [role="button"], a[href], summary, input, select')) return 'other-control';
      return 'non-control';
    });

    const lhRaw = cs.lineHeight;
    const lhPx = Number.isFinite(parseFloat(lhRaw)) ? parseFloat(lhRaw) : null;
    const fsPx = Number.isFinite(parseFloat(cs.fontSize)) ? parseFloat(cs.fontSize) : 0;
    const afterCs = getComputedStyle(el, '::after');

    items.push({
      idx,
      sel: selOf(el),
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || '',
      text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 32),
      display: cs.display,
      position: cs.position,
      isFixed: cs.position === 'fixed',
      inNav: !!el.closest('nav'),
      fontSize: fsPx,
      lineHeightPx: lhPx,
      hasAfterBox: afterCs.content !== 'none' && afterCs.position === 'absolute',
      rect: { x: Number(r.left.toFixed(1)), y: Number(r.top.toFixed(1)), w: Number(r.width.toFixed(1)), h: Number(r.height.toFixed(1)) },
      rectDoc: { x: Number((r.left + sx).toFixed(1)), y: Number((r.top + sy).toFixed(1)), w: Number(r.width.toFixed(1)), h: Number(r.height.toFixed(1)) },
      effRect: { left: effLeft, top: effTop, right: effRight, bottom: effBottom, width: effW, height: effH },
      effDocRect: { x: Number((effLeft + sx).toFixed(1)), y: Number((effTop + sy).toFixed(1)), w: effW, h: effH },
      centerHit,
      innerEdgeHits,
      innerHitTargets,
      outerEdgeHits,
    });
  }

  window.scrollTo(origX, origY);
  root.style.scrollBehavior = prevSB;
  try { freezeStyle.remove(); } catch (e) {}
  return {
    url: location.href,
    pathname: location.pathname,
    title: doc.title,
    viewport: { w: window.innerWidth, h: window.innerHeight },
    items,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 浏览器 / 静态服务 / 门禁运行器（零第三方依赖）
// ─────────────────────────────────────────────────────────────────────────────
const SLEEP = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.gif': 'image/gif',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wav': 'audio/wav', '.mp3': 'audio/mpeg',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
};

export function startStaticServer(distDir) {
  const server = http.createServer((req, res) => {
    try {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
      const tryPaths = [];
      if (!rel) tryPaths.push('index.html');
      else {
        tryPaths.push(rel);
        if (rel.endsWith('/')) tryPaths.push(rel + 'index.html');
        else { tryPaths.push(rel + '.html'); tryPaths.push(rel + '/index.html'); }
      }
      for (const p of tryPaths) {
        const abs = path.resolve(distDir, p);
        if (!abs.startsWith(distDir)) continue;
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          const ext = path.extname(abs).toLowerCase();
          res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-store' });
          fs.createReadStream(abs).pipe(res);
          return;
        }
      }
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end('{"ok":false,"error":"not_found_touch_targets_gate"}');
    } catch (e) {
      res.writeHead(500); res.end(String(e));
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` })));
}

function findChrome(override) {
  const cands = [
    override, process.env.CHROME_BIN,
    '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const c of cands) if (fs.existsSync(String(c))) return String(c);
  for (const name of ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser']) {
    try { execSync(`command -v ${name}`, { stdio: 'ignore' }); return name; } catch { /* next */ }
  }
  return 'chromium';
}

class TouchCdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(new Error('WS error: ' + (e.message || 'unknown'))));
    });
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.resolve(msg.result || {});
      } else if (msg.method) {
        for (const h of this.handlers) h(msg);
      }
    });
  }
  on(fn) { this.handlers.push(fn); }
  async send(method, params = {}, sessionId) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); } }, 25000).unref();
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

export async function launchChrome(chromeBin) {
  const bin = findChrome(chromeBin);
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-tt-chrome-'));
  const proc = spawn(bin, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--remote-debugging-port=0', `--user-data-dir=${userDir}`, 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let err = '';
    const t = setTimeout(() => reject(new Error('Chromium DevTools timeout\n' + err)), 20000);
    proc.stderr.on('data', (d) => {
      err += String(d);
      const m = err.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { clearTimeout(t); resolve(m[1]); }
    });
    proc.on('exit', (code) => { clearTimeout(t); reject(new Error(`Chromium exited early (${code})\n${err}`)); });
  });
  const cdp = new TouchCdp(wsUrl);
  await cdp.ready;
  return {
    cdp,
    async close() {
      cdp.close();
      try { proc.kill('SIGKILL'); } catch {}
      await SLEEP(150);
      try { fs.rmSync(userDir, { recursive: true, force: true }); } catch {}
    },
  };
}

export function enQuizPayload() {
  const questions = Array.from({ length: 12 }, (_, i) => ({
    qid: `tt-en-${i}`, category: 'general', difficulty: 'medium',
    q: `Question ${i + 1}: Which ocean is the largest on planet Earth?`,
    options: ['Pacific Ocean', 'Atlantic Ocean', 'Indian Ocean', 'Arctic Ocean'],
    correct_index: 0, explain: 'Pacific Ocean is the largest.',
  }));
  return {
    ok: true,
    data: {
      duelId: `tt-duel-${Date.now()}`, category: 'general',
      bot: questions.map(() => ({ thinkMs: 20000, option: 0, correct: true, gained: 10, streak: 1 })),
      hint: { maxPerDuel: 2, cost: 20 }, questions, total: 12,
    },
  };
}

export async function openTouchPage(cdp, { viewport, mockMdApi }) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext');
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Network.enable', {}, sessionId);
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true }, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: viewport.w, height: viewport.h, deviceScaleFactor: 2, mobile: true }, sessionId);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId).catch(() => {});
  await cdp.send('Emulation.setLocaleOverride', { locale: 'en-US' }).catch(() => {});
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try{Object.defineProperty(navigator,'language',{get:function(){return 'en-US'},configurable:true});Object.defineProperty(navigator,'languages',{get:function(){return ['en-US','en']},configurable:true});}catch(e){}window.addEventListener('beforeinstallprompt',function(e){e.preventDefault();},true);`,
  }, sessionId);

  const handler = (msg) => {
    if (msg.sessionId !== sessionId || msg.method !== 'Fetch.requestPaused') return;
    const { requestId } = msg.params;
    const url = msg.params.request.url || '';
    const reply = (obj) => cdp.send('Fetch.fulfillRequest', {
      requestId, responseCode: 200,
      responseHeaders: [{ name: 'content-type', value: 'application/json; charset=utf-8' }, { name: 'access-control-allow-origin', value: '*' }],
      body: Buffer.from(JSON.stringify(obj)).toString('base64'),
    }, sessionId).catch(() => {});
    if (mockMdApi && /\/api\/md\//.test(url)) {
      if (url.includes('/api/md/session')) { reply({ ok: true, data: { pid: 'tt-pid', token: 'tt-tok' } }); return; }
      if (url.includes('/api/md/duel/start')) { reply(enQuizPayload()); return; }
      if (url.includes('/api/md/quiz/bundle')) { reply({ ok: true, data: { total: 100, questions: enQuizPayload().data.questions } }); return; }
      reply({ ok: true, data: {} }); return;
    }
    cdp.send('Fetch.continueRequest', { requestId }, sessionId).catch(() => {});
  };
  cdp.on(handler);
  if (mockMdApi) await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/md/*', requestStage: 'Request' }] }, sessionId);

  const evaluate = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails) throw new Error('Eval error: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result ? r.result.value : undefined;
  };
  const close = async () => { await cdp.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {}); };
  return { sessionId, evaluate, close };
}

export async function waitForExpr(evaluate, expr, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if (await evaluate(expr)) return true; } catch { /* navigation in progress */ }
    await SLEEP(200);
  }
  return false;
}

export function readinessExprFor(site, route) {
  if (site === 'md' && route.startsWith('/train')) {
    return `document.readyState === 'complete' && document.querySelectorAll('#battleOptions .battle-opt[data-idx]').length >= 4 && !document.getElementById('battleCard').classList.contains('is-skeleton')`;
  }
  if (site === 'bd' && route.includes('?mode=')) {
    return `document.documentElement.getAttribute('data-i18n-ready') === 'true' && document.querySelector('#bd-board') && document.querySelector('#bd-board').children.length > 0`;
  }
  if (site === 'nd' && route.startsWith('/games/sudoku/?')) {
    return `document.readyState === 'complete' && !!document.getElementById('autoBtn')`;
  }
  return `document.readyState === 'complete'`;
}

export async function runTouchTargetsGate(opts = {}) {
  const t0 = Date.now();
  const startedAt = new Date().toISOString();
  const site = opts.site || 'bd';
  const pages = opts.pages || TOUCH_CORE_PAGES[site];
  if (!pages) throw new Error('未知站点: ' + site);
  const viewports = opts.viewports || DEFAULT_TOUCH_VIEWPORTS;
  const minTarget = opts.minTarget || TOUCH_TARGET_MIN;
  const distDir = opts.distDir;
  let origin = (opts.baseUrl || '').replace(/\/$/, '');
  let srv = null;
  if (!origin) {
    if (!distDir || !fs.existsSync(path.join(distDir, 'index.html'))) throw new Error(`缺少 dist/index.html (${distDir})，请先 pnpm build 或传 --base-url`);
    srv = await startStaticServer(distDir);
    origin = srv.origin;
  }
  const chrome = await launchChrome(opts.chrome);
  const results = [];
  let fatal = '';
  try {
    for (const pg of pages) {
      for (const vp of viewports) {
        const p = await openTouchPage(chrome.cdp, { viewport: vp, mockMdApi: site === 'md' });
        const name = `${site} ${pg.slot} ${pg.path} @${vp.w}x${vp.h}`;
        try {
          await chrome.cdp.send('Page.navigate', { url: `${origin}${pg.path}` }, p.sessionId);
          const ready = await waitForExpr(p.evaluate, readinessExprFor(site, pg.path), 12000);
          await SLEEP(site === 'bd' && pg.path.includes('?mode=') ? 2600 : 1800);
          // 触发懒渲染/下方折叠区测量后回到顶部
          await p.evaluate(`(async()=>{const h=document.documentElement.scrollHeight;for(let y=0;y<h;y+=600){window.scrollTo(0,y);await new Promise(r=>setTimeout(r,40));}window.scrollTo(0,0);})()`);
          await SLEEP(250);
          if (opts.injectTouchStub) {
            await p.evaluate(`(()=>{const b=document.createElement('button');b.id='e214InjectedSmallBtn';b.textContent='stub';b.style.cssText='position:fixed;left:6px;bottom:140px;width:22px;height:18px;z-index:2147483647;padding:0;margin:0;';document.body.appendChild(b);return true;})()`);
          }
          const collectSrc = `(${collectTouchPageInBrowser.toString()})(${JSON.stringify({ selector: TOUCH_CANDIDATE_SELECTOR })})`;
          const scan = await p.evaluate(collectSrc);
          const ev = evaluateTouchScan(scan, { minTarget, eps: TOUCH_EPS });
          const errs = [];
          if (!ready) errs.push('页面核心内容等待超时（未进入预期可交互状态）');
          if (scan.pathname.startsWith('/404')) errs.push('落到 404 页面: ' + scan.pathname);
          results.push({
            name, site, slot: pg.slot, path: pg.path, viewport: vp, originIsRemote: !!opts.baseUrl,
            ok: ev.ok && errs.length === 0, ready,
            totalInteractive: ev.totalInteractive, nonExemptCount: ev.nonExemptCount,
            nonExemptBelow44Count: ev.nonExemptBelow44Count, overlapCount: ev.overlapCount,
            exemptCount: ev.exemptCount, exemptionMissingReasonCount: ev.exemptionMissingReasonCount,
            errs, exemptions: ev.exemptions, violations: ev.violations,
          });
        } catch (e) {
          results.push({ name, site, slot: pg.slot, path: pg.path, viewport: vp, ok: false, errs: ['exception: ' + (e && e.message ? e.message : String(e))], violations: [], exemptions: [], nonExemptBelow44Count: 0, overlapCount: 0, exemptionMissingReasonCount: 0 });
        } finally {
          await p.close();
        }
      }
    }
  } catch (e) {
    fatal = e && e.stack ? e.stack : String(e);
  } finally {
    await chrome.close();
    if (srv) srv.server.close();
  }
  const failed = results.filter((r) => !r.ok);
  return {
    ok: !fatal && results.length > 0 && failed.length === 0,
    site,
    mode: 'touch-targets',
    startedAt,
    durationMs: Date.now() - t0,
    origin,
    minTarget,
    eps: TOUCH_EPS,
    inlineLinkMinLineHeightRatio: INLINE_LINK_MIN_LH_RATIO,
    exemptionRules: EXEMPTION_RULES.map((r) => ({ ...r })),
    exemptionReasons: [...EXEMPTION_REASONS],
    pages: pages.map((p) => ({ ...p })),
    viewports,
    totalCases: results.length,
    passedCases: results.length - failed.length,
    failedCases: failed.length,
    nonExemptBelow44Total: results.reduce((s, r) => s + (r.nonExemptBelow44Count || 0), 0),
    overlapTotal: results.reduce((s, r) => s + (r.overlapCount || 0), 0),
    exemptionMissingReasonTotal: results.reduce((s, r) => s + (r.exemptionMissingReasonCount || 0), 0),
    exemptionsTotal: results.reduce((s, r) => s + (r.exemptCount || 0), 0),
    results,
    ...(fatal ? { fatal } : {}),
  };
}

export function parseTouchArgv(argv = process.argv.slice(2)) {
  const out = {};
  for (const a of argv) {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    if (m) out[m[1]] = m[2] === undefined ? true : m[2];
  }
  return out;
}

export async function runTouchTargetsCli(defaults = {}) {
  const argv = parseTouchArgv();
  const site = String(argv.site || defaults.defaultSite || 'bd');
  const viewports = argv['touch-viewports']
    ? String(argv['touch-viewports']).split(',').map((s) => {
      const [w, h] = s.trim().toLowerCase().split('x').map(Number);
      return { w: w || 390, h: h || 844 };
    })
    : (defaults.viewports || [...DEFAULT_TOUCH_VIEWPORTS]);
  const outPath = path.resolve(process.cwd(), String(argv.out || (argv['check-touch-targets'] ? 'touch-targets-report.json' : defaults.defaultOut || 'touch-targets-report.json')));
  try {
    const report = await runTouchTargetsGate({
      site,
      baseUrl: argv['base-url'] || process.env.PREVIEW_BASE_URL || '',
      distDir: argv['dist-dir'] ? path.resolve(String(argv['dist-dir'])) : defaults.defaultDistDir,
      chrome: argv.chrome || process.env.CHROME_BIN || undefined,
      viewports,
      injectTouchStub: Boolean(argv['inject-touch-stub']),
    });
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    for (const r of report.results) {
      console.log(`[touch-targets] ${r.ok ? 'PASS' : 'FAIL'} ${r.name} interactive=${r.totalInteractive || 0} nonExempt=${r.nonExemptCount || 0} below44=${r.nonExemptBelow44Count || 0} overlap=${r.overlapCount || 0} exempt=${r.exemptCount || 0} missingReason=${r.exemptionMissingReasonCount || 0}`);
      for (const e of (r.errs || [])) console.log(`  ERROR ${e}`);
      for (const v of (r.violations || []).slice(0, 20)) console.log(`  VIOLATION [${v.code}] ${v.sel || ''} ${v.detail || ''}`);
      for (const ex of (r.exemptions || []).slice(0, 5)) console.log(`  EXEMPT [${ex.reason}] ${ex.sel} ratio=${ex.lineHeightRatio} text="${ex.text}"`);
    }
    console.log(`[touch-targets] summary cases=${report.passedCases}/${report.totalCases} below44=${report.nonExemptBelow44Total} overlap=${report.overlapTotal} missingReason=${report.exemptionMissingReasonTotal} exemptions=${report.exemptionsTotal} report=${outPath}`);
    if (report.ok) {
      console.log('ALL_TOUCH_TARGETS_GREEN');
      return 0;
    }
    return 1;
  } catch (e) {
    console.error('[touch-targets] fatal:', e && e.stack ? e.stack : e);
    return 1;
  }
}
