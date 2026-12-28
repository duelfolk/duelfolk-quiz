#!/usr/bin/env node
/**
 * E1-04：chrome（按钮/导航）词条纯净度门禁。
 * chrome 词条一律纯文本，禁止 emoji、异体图形字符、HTML <span 标签。
 * 非 chrome 白名单（不在本清单、允许保留 emoji）：
 *   - 庆祝/结果反馈：status.win_emoji（BD/ND）、battle.you_win（MD，src/train/ai.ts 与 online.ts 在用）
 *   - 社交/分享/聊天表情：common.share_*、chat.emoji 类词条
 * 本清单为固化的显式 chrome 键集合（来自 <button data-i18n>、<button data-i18n-aria-label>、本站 nav.* 与对局 CTA）。
 * MD nav.ttt/gomoku/chess/checkers 等被线上 /js/sidebar.js 引用，保留键名仅清理符号前缀，不删除
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LANGS = ['zh', 'en', 'ja', 'es', 'fr', 'de'];
export const CHROME_KEYS = [
  "bd.play_again",
  "bd.share_card",
  "bd.share_copy",
  "challenge.create",
  "challenge.pf_wechat",
  "daily.restart_btn",
  "daily.resume_btn",
  "daily.retry_submit",
  "home.create_1v1",
  "home.create_multi",
  "home.create_room",
  "home.mode_ai",
  "home.mode_online",
  "home.quick_match",
  "home.start_ai",
  "home.start_duel",
  "home.start_match",
  "home_v2.eco_checkin",
  "home_v2.join_room",
  "home_v3.cta_challenge",
  "home_v3.cta_main",
  "leaderboard.tab_global",
  "leaderboard.tab_lang",
  "lobby_ui.fb_cancel",
  "lobby_ui.fb_create",
  "md.share_copy",
  "md.share_save",
  "md.share_sys",
  "me.login_btn",
  "nav.1v1_duel",
  "nav.about",
  "nav.blog",
  "nav.board",
  "nav.checkers",
  "nav.chess",
  "nav.connect",
  "nav.contact",
  "nav.features",
  "nav.features_group",
  "nav.gomoku",
  "nav.home",
  "nav.killer",
  "nav.lang",
  "nav.lobby",
  "nav.lobby_group",
  "nav.online_match",
  "nav.othello",
  "nav.privacy",
  "nav.pyramid",
  "nav.register",
  "nav.sudoku",
  "nav.terms",
  "nav.train",
  "nav.ttt",
  "plus.submit",
  "quizidx.search_btn",
  "train.ai_battle",
  "train.restart"
];
export const REMOVED_KEYS = ["nav.g_title"];
export const CELEBRATION_KEY = "battle.you_win";
export const BAD_CHROME_RE = /\p{Extended_Pictographic}|[\u{1F000}-\u{1FAFF}]|[\u{25A0}-\u{25FF}\u{2600}-\u{27BF}\u{2660}-\u{266F}\u{2B00}-\u{2BFF}]|<span/iu;
const EMOJI_RE = /\p{Extended_Pictographic}/u;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'legacy', 'vendor', 'i18n']);

function getPath(obj, dotted) {
  let cur = obj;
  for (const part of dotted.split('.')) {
    if (!cur || typeof cur !== 'object' || !(part in cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function walkCodeFiles(root, out = []) {
  for (const name of fs.readdirSync(root)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = path.join(root, name);
    if (fs.statSync(p).isDirectory()) { if (name !== 'tests') walkCodeFiles(p, out); }
    else if (name !== 'check-i18n-chrome.mjs' && /\.(ts|js|mjs|cjs|html)$/.test(name) && !p.includes('/public/i18n/')) out.push(p);
  }
  return out;
}

export function runChromeCheck(rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')) {
  const dicts = {};
  for (const l of LANGS) dicts[l] = JSON.parse(fs.readFileSync(path.join(rootDir, 'public/i18n', l + '.json'), 'utf8'));
  const errors = [];

  for (const key of CHROME_KEYS) {
    for (const l of LANGS) {
      const v = getPath(dicts[l], key);
      if (typeof v !== 'string' || !v.trim()) {
        errors.push(key + ' [' + l + '] 缺失或非字符串: ' + JSON.stringify(v));
      } else if (BAD_CHROME_RE.test(v)) {
        errors.push(key + ' [' + l + '] 含 emoji/异体图形字符/HTML: ' + JSON.stringify(v));
      }
    }
  }

  for (const key of REMOVED_KEYS) {
    for (const l of LANGS) {
      if (getPath(dicts[l], key) !== undefined) errors.push('已删除键仍存在: ' + key + ' [' + l + ']');
    }
  }

  // 全仓（排除 legacy/vendor/i18n 目录与构建产物）业务代码引用检查：被删导航键引用必须为 0
  for (const file of walkCodeFiles(rootDir)) {
    const txt = fs.readFileSync(file, 'utf8');
    for (const key of REMOVED_KEYS) {
      if (txt.includes(key)) errors.push('已删导航键在业务代码仍有引用: ' + key + ' -> ' + path.relative(rootDir, file));
    }
  }

  // 庆祝/社交词条白名单：必须保留且仍含表情符号，不被 chrome 清洗误删
  const zhCeleb = getPath(dicts.zh, CELEBRATION_KEY);
  if (typeof zhCeleb !== 'string' || !EMOJI_RE.test(zhCeleb)) {
    errors.push('庆祝词条被误删或丢失 emoji: ' + CELEBRATION_KEY + ' = ' + JSON.stringify(zhCeleb));
  }
  if (dicts.zh.mg && typeof dicts.zh.mg.shared_clear === 'string') {
    const want = { zh: '清除', en: 'Clear', ja: 'クリア', es: 'Borrar', fr: 'Effacer', de: 'Löschen' };
    for (const l of LANGS) {
      if (dicts[l].mg?.shared_clear !== want[l]) errors.push('mg.shared_clear [' + l + '] 期望 ' + want[l] + ' 实际 ' + dicts[l].mg?.shared_clear);
    }
  }

  return { ok: errors.length === 0, errors, count: CHROME_KEYS.length };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const r = runChromeCheck();
  if (!r.ok) {
    console.error('[check-i18n-chrome] FAILED (' + r.errors.length + '):');
    for (const e of r.errors.slice(0, 50)) console.error('  - ' + e);
    process.exitCode = 1;
  } else {
    console.log('[check-i18n-chrome] OK: ' + r.count + ' chrome keys x 6 locales = 0 emoji/pictographic/<span; removed keys 0 refs; celebration ' + CELEBRATION_KEY + ' intact.');
  }
}
