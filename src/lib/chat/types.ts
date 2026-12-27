// Shapes shared by the chat routes and the ASK tab. No runtime code.

export type ChatEngine = 'LOCAL' | 'API';
export type ModelChoice = 'AUTO' | 'HAIKU' | 'SONNET';

export interface ChatTurn {
  question: string;
  answer: string;
}

export interface ChatStatus {
  api: {
    state: 'ACTIVE' | 'STOPPED' | 'UNAVAILABLE';
    reason: string | null;
    /** `null` when the stored amount cannot be read. */
    spent_usd: number | null;
    remaining_usd: number | null;
    cap_usd: number | null;
  };
  suggested: string[];
}

export interface ChatAnswer {
  engine: ChatEngine;
  text: string;
  /** The only ids in the text that may be shown as links. */
  ids: string[];
  model?: string;
  cost_usd?: number;
  cached_tokens?: number;
  /** Set when the answer was cut off. */
  incomplete?: string;
}

export interface StoredTurn {
  engine: ChatEngine;
  question: string;
  answer: ChatAnswer;
}

export interface ConversationSummary {
  id: string;
  first_question: string;
  engine: ChatEngine | 'BOTH';
  turn_count: number;
  updated_at: string;
}

export interface Conversation {
  id: string;
  analysis_locked: boolean;
  turns: StoredTurn[];
}

/** Whether the server kept an answer. `position` is the turn's number in its conversation. */
export type SaveResult =
  | { ok: true; position: number }
  | { ok: false; code: 'GONE' | 'FULL' | 'FAILED'; reason: string };
