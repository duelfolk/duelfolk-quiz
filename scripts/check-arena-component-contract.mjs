#!/usr/bin/env node
// E4-07: Directory-scoped Arena component contract lint (enforced on src/arena only, legacy untouched).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Remove // and /* */ comments while preserving string/template contents and line breaks.
function stripJsComments(src) {
  let out = '';
  let state = 'code';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const n = src[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; out += '  '; i++; continue; }
      if (c === '/' && n === '*') { state = 'block'; out += '  '; i++; continue; }
      if (c === "'") state = 'sq';
      else if (c === '"') state = 'dq';
      else if (c === '`') state = 'tpl';
      out += c;
    } else if (state === 'line') {
      if (c === '\n') { state = 'code'; out += '\n'; } else out += ' ';
    } else if (state === 'block') {
      if (c === '*' && n === '/') { state = 'code'; out += '  '; i++; } else out += (c === '\n' ? '\n' : ' ');
    } else {
      out += c;
      if (c === '\\') { if (i + 1 < src.length) out += src[++i]; continue; }
      if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"') || (state === 'tpl' && c === '`')) state = 'code';
    }
  }
  return out;
}

function walkFiles(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const name of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walkFiles(p, acc);
    else if (/\.(?:ts|js|mjs|css|html)$/.test(name) && !name.endsWith('.d.ts')) acc.push(p);
  }
  return acc;
}

const CODE_RULES = [
  { rule: 'no-onclick-assignment-or-string', re: /\bonclick\s*=/i },
  { rule: 'no-inline-on-handler-attribute', re: /setAttribute\s*\(\s*['"]on[a-z]+['"]/i },
  { rule: 'no-style-display-state', re: /\.style\s*\.\s*display\b/ },
  { rule: 'no-style-display-bracket-or-setProperty', re: /\.style\s*\[\s*['"]display['"]\s*\]\s*=|style\s*\.\s*setProperty\s*\(\s*['"]display['"]/i },
];

export function checkArenaComponentContract(rootDir = DEFAULT_ROOT) {
  const dir = path.join(rootDir, 'src', 'arena');
  const files = walkFiles(dir);
  const violations = [];
  let cssHasSheetAttr = false;
  let cssHasPhaseAttr = false;
  let coreSrc = '';

  for (const abs of files) {
    const rel = path.relative(rootDir, abs).split(path.sep).join('/');
    const raw = fs.readFileSync(abs, 'utf8');
    if (abs.endsWith('component-core.ts')) coreSrc = raw;
    if (abs.endsWith('.css')) {
      if (raw.includes('[data-sheet=')) cssHasSheetAttr = true;
      if (raw.includes('[data-phase=')) cssHasPhaseAttr = true;
      continue;
    }
    const text = stripJsComments(raw);
    const lines = text.split('\n');
    lines.forEach((lineText, idx) => {
      for (const { rule, re } of CODE_RULES) {
        re.lastIndex = 0;
        if (re.test(lineText)) {
          violations.push({ file: rel, line: idx + 1, rule, snippet: lineText.trim().slice(0, 120) });
        }
      }
    });
  }

  if (!files.length) violations.push({ file: 'src/arena', line: 0, rule: 'directory-must-not-be-empty', snippet: '' });
  if (!coreSrc.includes('export function delegate') || !coreSrc.includes('export function setPhase')) {
    violations.push({ file: 'src/arena/component-core.ts', line: 1, rule: 'core-exports-delegate-and-setPhase', snippet: '' });
  }
  if (!cssHasSheetAttr || !cssHasPhaseAttr) {
    violations.push({ file: 'src/arena', line: 1, rule: 'css-attribute-selectors-required', snippet: `data-sheet=${cssHasSheetAttr} data-phase=${cssHasPhaseAttr}` });
  }

  return { ok: violations.length === 0, filesScanned: files.length, violations };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const rootIdx = process.argv.indexOf('--root');
  const rootDir = rootIdx >= 0 && process.argv[rootIdx + 1] ? path.resolve(process.argv[rootIdx + 1]) : DEFAULT_ROOT;
  const res = checkArenaComponentContract(rootDir);
  if (res.ok) {
    console.log(`ARENA_COMPONENT_CONTRACT_OK files=${res.filesScanned} violations=0`);
    process.exit(0);
  }
  for (const v of res.violations) console.error(`[E4-07] ${v.file}:${v.line} ${v.rule} ${v.snippet}`);
  console.error(`ARENA_COMPONENT_CONTRACT_FAIL files=${res.filesScanned} violations=${res.violations.length}`);
  process.exit(1);
}
