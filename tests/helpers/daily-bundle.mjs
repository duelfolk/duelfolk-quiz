import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function stripEsmExports(src) {
  return src.replace(/^export\s+/gm, '');
}

function stripSingleLineImport(src, specSubstr) {
  const lines = src.split('\n');
  return lines.filter((l) => !(l.trim().startsWith('import ') && l.includes(specSubstr))).join('\n');
}

/**
 * 把 Rollup 产物开头的静态 ESM import 改写为经典 <script> 可执行的局部变量绑定。
 * - modulepreload polyfill 在 JSDOM 中无需执行；
 * - /js/share-benchmark.mjs 与 /js/share-platform-copy.mjs 以真实源码包在独立闭包内求值，
 *   导出映射写入 __e107_vend，再按 Rollup 输出的局部别名（如 ue）绑定回主代码同一作用域。
 */
export function toClassicDailyScript(rawCode) {
  const imports = [];
  const leadRe = /\s*import\s*(?:\{([^}]*)\}\s*from\s*)?["']([^"']+)["']\s*;?/g;
  let pos = 0;
  for (;;) {
    leadRe.lastIndex = pos;
    const m = leadRe.exec(rawCode);
    if (!m || m.index !== pos) break;
    imports.push({ clause: m[1] || null, spec: m[2] });
    pos = m.index + m[0].length;
  }

  const rest = rawCode.slice(pos);
  const bindings = imports.map((imp) => {
    if (imp.spec.includes('modulepreload-polyfill')) return '';
    const ref = '__e107_vend[' + JSON.stringify(imp.spec) + ']';
    if (!imp.clause) return 'void ' + ref + ';';
    const decls = [];
    for (const part of imp.clause.split(',').map((s) => s.trim()).filter(Boolean)) {
      const mm = part.match(/^([\w$]+)\s+as\s+([\w$]+)$/) || part.match(/^([\w$]+)$/);
      if (!mm) throw new Error('Unsupported import binding: ' + part);
      const imported = mm[1];
      const local = mm[2] || mm[1];
      decls.push('var ' + local + ' = ' + ref + '.' + imported + ';');
    }
    return decls.join('\n');
  }).join('\n');

  const bmSrc = stripEsmExports(fs.readFileSync(path.join(ROOT, 'public/js/share-benchmark.mjs'), 'utf8'));
  const scSrc = stripEsmExports(stripSingleLineImport(
    fs.readFileSync(path.join(ROOT, 'public/js/share-platform-copy.mjs'), 'utf8'),
    'share-benchmark.mjs'
  ));

  return '(function(){\n' +
    'var __e107_vend = (function(){\n' +
    'var __prevBm = window.MD_BENCHMARK;\n' +
    bmSrc + '\n' +
    'if (__prevBm) window.MD_BENCHMARK = __prevBm;\n' +
    scSrc + '\n' +
    'return { "/js/share-benchmark.mjs?v=1": window.MD_BENCHMARK, "/js/share-platform-copy.mjs?v=1": window.MD_SHARE_PLATFORMS };\n' +
    '})();\n' +
    bindings + '\n' +
    rest + '\n})();';
}

/**
 * E1-07：读取 Vite 构建后的真实 /daily/ 产物（dist/daily/index.html + 带内容 hash 的外链 JS bundle）。
 * CI 与容器均先 pnpm build 后 pnpm test（与 tests/helpers/train-bundle.mjs 同一契约）。
 */
export function loadDailyBundle() {
  const htmlPath = path.join(ROOT, 'dist/daily/index.html');
  if (!fs.existsSync(htmlPath)) {
    throw new Error('缺少 dist/daily/index.html —— 请先运行 pnpm build（CI 与容器均先 build 后 test）');
  }
  const html = fs.readFileSync(htmlPath, 'utf8');
  const manifestPath = path.join(ROOT, 'dist/.vite/manifest.json');
  let src = null;
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const key of Object.keys(manifest)) {
      const entry = manifest[key];
      if (entry && entry.isEntry && (key === 'daily/index.html' || entry.src === 'daily/index.html')) {
        src = '/' + entry.file;
        break;
      }
    }
  }
  if (!src) {
    const tags = html.match(/<script\b[^>]*>/gi) || [];
    for (const tag of tags) {
      if (!/\btype=["']module["']/.test(tag)) continue;
      const sm = tag.match(/\bsrc=["']([^"']+)["']/);
      if (sm && /^\/assets\/daily-[A-Za-z0-9_-]+\.js$/.test(sm[1])) { src = sm[1]; break; }
    }
  }
  if (!src) throw new Error('dist/daily/index.html 未找到注入的带 hash daily module script');
  const bundlePath = path.join(ROOT, 'dist', src.replace(/^\//, ''));
  if (!fs.existsSync(bundlePath)) throw new Error('bundle 文件不存在: ' + src);
  const rawCode = fs.readFileSync(bundlePath, 'utf8');
  const code = toClassicDailyScript(rawCode);
  const templateHtml = fs.readFileSync(path.join(ROOT, 'daily/index.html'), 'utf8');
  const tsSource = fs.readFileSync(path.join(ROOT, 'src/pages/daily-today.ts'), 'utf8');
  return { html, templateHtml, tsSource, src, bundlePath, rawCode, code };
}

export function dailyHtmlWithoutScripts(html) {
  return html.replace(/<script(?:\s[^>]*)?>[\s\S]*?<\/script>/gi, '');
}

/** 生成可在 JSDOM 直接解析执行的 HTML：保留模板全部 DOM，移除所有 script 后注入编译后的主 bundle。 */
export function dailyJsdomeHtml(bundle) {
  const b = bundle || loadDailyBundle();
  const safeCode = b.code.replace(/<\/script/gi, '<\\/script');
  return dailyHtmlWithoutScripts(b.html) + '<script>' + safeCode + '</script>';
}

export function readDailyTs() {
  return fs.readFileSync(path.join(ROOT, 'src/pages/daily-today.ts'), 'utf8');
}
