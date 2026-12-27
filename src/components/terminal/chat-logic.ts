import type { ChatAnswer, ChatEngine, ChatTurn } from '@/lib/chat/types';

export const API_NOTICE =
  'Your question, earlier CLAUDE API turns, the brief and selected public items go to Anthropic. The brief and items can name matched vendors, regulations and actors.';

export interface ShownTurn {
  engine: ChatEngine;
  question: string;
  answer?: ChatAnswer;
  error?: string;
  /** Why this answer is not in the history. */
  notSaved?: string;
}

export interface AnswerPart {
  text: string;
  /** Set when the part is a supplied id and may be a link. */
  id?: string;
}

/** Splits an answer so that only the given ids become links. Everything else stays text. */
export function splitAnswer(text: string, ids: string[]): AnswerPart[] {
  if (ids.length === 0) return [{ text }];
  const alternatives = [...ids]
    .sort((a, b) => b.length - a.length)
    .map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const pattern = new RegExp(`(?<![A-Za-z0-9_-])(${alternatives})(?![A-Za-z0-9_-])`, 'g');
  // With one capture group, the matched ids are at the odd positions.
  return text
    .split(pattern)
    .map((part, i) => (i % 2 ? { text: part, id: part } : { text: part }))
    .filter((part) => part.text);
}

/** Successful CLAUDE API turns only. One more than the server sends, so that it sees a dropped turn. */
export function apiHistory(turns: ShownTurn[]): ChatTurn[] {
  return turns
    .flatMap((t) =>
      t.engine === 'API' && t.answer && !t.answer.incomplete && !t.error
        ? [{ question: t.question, answer: t.answer.text.slice(0, 20_000) }]
        : []
    )
    .slice(-7);
}

export const fmtUsd = (usd: number | null) => (usd === null ? 'UNKNOWN' : `$${usd.toFixed(6)}`);

export const answerMeta = (answer: ChatAnswer) =>
  answer.model
    ? `${answer.model} · ${fmtUsd(answer.cost_usd ?? null)} · ${answer.cached_tokens ?? 0} INPUT TOKENS FROM CACHE`
    : 'LOCAL · $0';
