/**
 * E3-02 纯视觉预算计算函数（零 DOM、零依赖，可被 node:test 与浏览器 CDP 页面脚本共同复用）
 */

/** 计算一组轴对齐矩形在视口裁剪后的并集面积占视口面积比例（精确扫描线合并，重叠不重复计数）。 */
export function computeUnionAreaRatio(rects, viewportWidth, viewportHeight) {
  const vw = Number(viewportWidth) || 0;
  const vh = Number(viewportHeight) || 0;
  if (vw <= 0 || vh <= 0) return 0;
  const clipped = [];
  for (const r of Array.isArray(rects) ? rects : []) {
    const x0 = Math.max(0, Math.min(vw, Number(r.x) || 0));
    const y0 = Math.max(0, Math.min(vh, Number(r.y) || 0));
    const x1 = Math.max(0, Math.min(vw, (Number(r.x) || 0) + (Number(r.width) || 0)));
    const y1 = Math.max(0, Math.min(vh, (Number(r.y) || 0) + (Number(r.height) || 0)));
    if (x1 - x0 > 1e-6 && y1 - y0 > 1e-6) clipped.push({ x0, y0, x1, y1 });
  }
  if (!clipped.length) return 0;
  const xs = Array.from(new Set(clipped.flatMap((r) => [r.x0, r.x1]))).sort((a, b) => a - b);
  let area = 0;
  for (let i = 0; i < xs.length - 1; i++) {
    const dx = xs[i + 1] - xs[i];
    if (dx <= 1e-9) continue;
    const mid = (xs[i] + xs[i + 1]) / 2;
    const ys = clipped
      .filter((r) => r.x0 <= mid && r.x1 >= mid)
      .map((r) => [r.y0, r.y1])
      .sort((a, b) => a[0] - b[0]);
    let coveredY = 0;
    let curS = -Infinity;
    let curE = -Infinity;
    for (const [s, e] of ys) {
      if (s > curE) {
        if (curE > curS) coveredY += curE - curS;
        curS = s;
        curE = e;
      } else if (e > curE) {
        curE = e;
      }
    }
    if (curE > curS) coveredY += curE - curS;
    area += dx * coveredY;
  }
  return area / (vw * vh);
}

/** 解析 rgb()/rgba()/#hex 为 [r, g, b, a]（0..255, a 0..1）。 */
export function parseCssColor(input) {
  const s = String(input || '').trim().toLowerCase();
  if (!s || s === 'transparent' || s === 'none') return [0, 0, 0, 0];
  if (s.startsWith('#')) {
    let h = s.slice(1);
    if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
    if (h.length === 6 || h.length === 8) {
      const r = parseInt(h.slice(0, 2), 16);
      const g = parseInt(h.slice(2, 4), 16);
      const b = parseInt(h.slice(4, 6), 16);
      const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
      return [r, g, b, a];
    }
    return null;
  }
  const m = s.match(/^rgba?\(([^)]+)\)$/);
  if (!m) return null;
  const parts = m[1].replace(/\//g, ' ').split(/[\s,]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const num = (t, max) => (t.endsWith('%') ? (parseFloat(t) / 100) * max : parseFloat(t));
  const r = num(parts[0], 255);
  const g = num(parts[1], 255);
  const b = num(parts[2], 255);
  const a = parts.length >= 4 ? num(parts[3], 1) : 1;
  if ([r, g, b, a].some((v) => Number.isNaN(v))) return null;
  return [r, g, b, Math.max(0, Math.min(1, a))];
}

/** source-over alpha 合成：fg 覆盖到 bg 上。 */
export function compositeOver(fg, bg) {
  const fa = Math.max(0, Math.min(1, fg[3]));
  const ba = Math.max(0, Math.min(1, bg[3]));
  const outA = fa + ba * (1 - fa);
  if (outA <= 0) return [0, 0, 0, 0];
  const ch = (i) => (fg[i] * fa + bg[i] * ba * (1 - fa)) / outA;
  return [ch(0), ch(1), ch(2), outA];
}

/** WCAG 2.1 相对亮度（输入 [r,g,b,...]，0..255）。 */
export function relativeLuminance(rgb) {
  const lin = (v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}

/** WCAG 对比度（两颜色需先合成到不透明底色，再传 [r,g,b]）。 */
export function contrastRatio(fgRgb, bgRgb) {
  const l1 = relativeLuminance(fgRgb);
  const l2 = relativeLuminance(bgRgb);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}
