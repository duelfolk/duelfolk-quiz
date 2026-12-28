/**
 * E2-06：/train AI 视觉净化纯文案/标签工具。
 * 不新增/不修改 i18n 词典 key，不 bump dictVersion（保持 94）；直接规避词典里带 🤖 的 train.bot_thinking 旧值。
 */

export interface HintLabels {
  main: string;
  sub: string;
  aria: string;
}

const BOT_THINKING_LABELS: Record<string, string> = {
  zh: '机器人思考中…',
  en: 'Bot is thinking…',
  ja: 'ボットが考え中…',
  es: 'El bot está pensando…',
  fr: 'Le bot réfléchit…',
  de: 'Bot denkt nach…',
};

export function botThinkingLabel(lang: string): string {
  const key = String(lang || '').split('-')[0].toLowerCase();
  return BOT_THINKING_LABELS[key] || BOT_THINKING_LABELS.en;
}

export function buildHintLabels(hintWord: string, coinsWord: string, cost: number, remaining: number): HintLabels {
  const main = String(hintWord || 'Hint').trim() || 'Hint';
  const coins = String(coinsWord || 'coins').trim() || 'coins';
  const sub = '−' + cost + ' ' + coins + ' (' + remaining + ')';
  return { main, sub, aria: main + ' · ' + sub };
}
