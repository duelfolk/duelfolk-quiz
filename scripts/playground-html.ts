import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const PG_EN: Record<string, string> = { play_now: 'Play now' };
function tPgEn(k: string): string { return PG_EN[k] || k; }

function pgNav(): string {
  return `<header class="nav-dock pg-quiz-nav">
    <nav class="top-pill" aria-label="Main navigation">
      <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
        <a class="brand" href="https://duelfolk.com/" aria-label="DuelFolk home">
          <img class="brand-mark" src="/playground-assets/duelfolk-mark.svg" alt="" width="34" height="34" />
          <span class="brand-word">duelf<span class="bw-blue">o</span>lk</span>
        </a>
        <a class="brand-cat" href="/">Quiz</a>
      </div>
      <div class="nav-links cat-nav">
        <a href="https://duelfolk.com/board/"><span class="cat-nav-dot" style="background:#14b8a6"></span>Board</a><a href="https://duelfolk.com/math/"><span class="cat-nav-dot" style="background:#f59e0b"></span>Math</a><a href="https://duelfolk.com/memory/"><span class="cat-nav-dot" style="background:#8b5cf6"></span>Memory</a><a class="is-active" aria-current="page" href="/"><span class="cat-nav-dot" style="background:#ec4899"></span>Quiz</a>
      </div>
      <div class="nav-actions">
        <div id="lang-switcher"></div>
        <a class="pg-play-cta" href="/games/knowledge-duel/lobby/"><span data-pg-text="play_now" data-i18n-skip>${tPgEn('play_now')}</span></a>
      </div>
    </nav>
  </header>`;
}

function stripOldLsw(html: string): string {
  return html.replace(/id="lang-switcher"/g, 'data-pg-old-lsw="1"');
}

function addBodyClasses(html: string, classes: string): string {
  const m = /<body\b([^>]*)>/i.exec(html);
  if (!m) throw new Error('body tag missing');
  const attrs = m[1];
  if (/\sclass\s*=/.test(attrs)) {
    const replaced = attrs.replace(/\sclass\s*=\s*"([^"]*)"/i, (_f, c) => ` class="${(c + ' ' + classes).trim()}"`);
    return html.slice(0, m.index) + `<body${replaced}>` + html.slice(m.index + m[0].length);
  }
  return html.slice(0, m.index) + `<body${attrs} class="${classes}">` + html.slice(m.index + m[0].length);
}

function injectHead(html: string, links: string[]): string {
  return html.replace('</head>', links.join('\n') + '\n</head>');
}

function injectNav(html: string): string {
  const m = /<body\b[^>]*>/i.exec(html);
  if (!m) throw new Error('body tag missing');
  const afterBody = m.index + m[0].length;
  // keep skip-link as the very first focusable element when present
  const rest = html.slice(afterBody);
  const skip = /^\s*<a\b[^>]*class="[^"]*skip-link[^"]*"[^>]*>[\s\S]*?<\/a>/i.exec(rest);
  const insertAt = skip ? afterBody + skip[0].length : afterBody;
  return html.slice(0, insertAt) + '\n' + pgNav() + '\n' + html.slice(insertAt);
}

function injectShellScript(html: string): string {
  if (html.includes('playground-shell.js')) return html;
  return html.replace('</body>', '<script src="/js/playground-shell.js?v=1" defer></script>\n</body>');
}

function transformHome(html: string): string {
  if (html.includes('pg-quiz-home')) return html;
  let out = stripOldLsw(html);
  out = addBodyClasses(out, 'pg-shell pg-home pg-quiz-home');
  out = injectNav(out);
  out = injectHead(out, [
    '<link rel="stylesheet" href="/css/playground-portal.css?v=pg1">',
    '<link rel="stylesheet" href="/css/playground-quiz.css?v=pg1">',
  ]);
  return injectShellScript(out);
}

function transformLobby(html: string): string {
  if (html.includes('pg-quiz-lobby')) return html;
  let out = stripOldLsw(html);
  out = addBodyClasses(out, 'pg-shell pg-lobby pg-quiz-lobby');
  out = injectNav(out);
  out = injectHead(out, [
    '<link rel="stylesheet" href="/css/playground-portal.css?v=pg1">',
    '<link rel="stylesheet" href="/css/playground-quiz.css?v=pg1">',
  ]);
  return injectShellScript(out);
}

function transformDaily(html: string): string {
  if (html.includes('pg-quiz-daily')) return html;
  let out = stripOldLsw(html);
  out = addBodyClasses(out, 'pg-shell pg-content pg-hub-page pg-quiz-daily');
  out = injectNav(out);
  out = injectHead(out, [
    '<link rel="stylesheet" href="/css/playground-portal.css?v=pg1">',
    '<link rel="stylesheet" href="/css/playground-quiz.css?v=pg1">',
  ]);
  return injectShellScript(out);
}

function transformBattle(html: string): string {
  if (html.includes('pg-quiz-battle')) return html;
  let out = addBodyClasses(html, 'pg-game-page pg-quiz-battle');
  out = injectHead(out, ['<link rel="stylesheet" href="/css/playground-quiz.css?v=pg1">']);
  return out;
}

export function playgroundHtmlTransform(html: string, rel: string): string {
  const clean = '/' + rel.replace(/\\/g, '/').replace(/^\/+/, '');
  if (clean === '/index.html') return transformHome(html);
  if (clean === '/games/knowledge-duel/lobby/index.html') return transformLobby(html);
  if (clean === '/daily/index.html') return transformDaily(html);
  if (clean === '/battle.html') return transformBattle(html);
  return html;
}

export function playgroundQuizShell() {
  return {
    name: 'playground-quiz-shell',
    transformIndexHtml: {
      order: 'post' as const,
      handler(html: string, ctx: { filename: string }) {
        const clean = (ctx?.filename || '').replace(/\\/g, '/');
        const rootIdx = clean.lastIndexOf('/pg-quiz/');
        let rel: string;
        if (rootIdx >= 0) rel = '/' + clean.slice(rootIdx + '/pg-quiz/'.length);
        else if (clean.endsWith('/index.html')) {
          if (clean.endsWith('/games/knowledge-duel/lobby/index.html')) rel = '/games/knowledge-duel/lobby/index.html';
          else if (clean.endsWith('/daily/index.html')) rel = '/daily/index.html';
          else rel = '/index.html';
        } else if (clean.endsWith('/battle.html')) rel = '/battle.html';
        else return html;
        return playgroundHtmlTransform(html, rel);
      },
    },
  };
}
