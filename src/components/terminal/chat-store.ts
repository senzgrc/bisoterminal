import type {
  ChatAnswer,
  ChatEngine,
  ChatStatus,
  Conversation,
  ConversationSummary,
  ModelChoice,
  SaveResult,
} from '@/lib/chat/types';
import { apiHistory, type ShownTurn } from './chat-logic';

export interface ChatState {
  engine: ChatEngine;
  choice: ModelChoice;
  draft: string;
  turns: ShownTurn[];
  pending: Record<ChatEngine, boolean>;
  /** AUTO has used the analysis model in this conversation. */
  analysisLocked: boolean;
  status: ChatStatus | null;
  /** Why STOP or RESUME did not work. */
  message: string | null;
}

export const initialChatState: ChatState = {
  engine: 'LOCAL',
  choice: 'AUTO',
  draft: '',
  turns: [],
  pending: { LOCAL: false, API: false },
  analysisLocked: false,
  status: null,
  message: null,
};

interface Reply {
  answer?: ChatAnswer;
  analysis_used?: boolean;
  save?: SaveResult;
  status?: ChatStatus;
  error?: string;
}

const UNREACHABLE = 'The terminal server could not be reached';
const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const HISTORY_URL = '/api/chat/history';
const newConversationRef = () => ({
  id: crypto.randomUUID() as string,
  /** The server has a saved turn or has lost the conversation: never start it again. */
  known: false,
  inFlight: 0,
  /** Saved turns that were read when it was opened. */
  loaded: 0,
});

/** A reply that came in while a conversation was being opened. */
interface Arrived {
  id: string;
  position?: number;
  turn: ShownTurn;
  analysisUsed: boolean;
}

/**
 * The open conversation. The server saves answered turns; nothing is kept in the browser.
 * A question is sent only by `submit` and `ask`; nothing is retried.
 */
export function createChat(
  onChange: (state: ChatState) => void,
  send: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init)
) {
  let state = initialChatState;
  let current = newConversationRef();
  let opens = 0; // the last choice to open wins
  let opening = 0;
  let arrived: Arrived[] = [];
  const asking: Partial<Record<ChatEngine, string>> = {};
  const update = (patch: Partial<ChatState>) => {
    state = { ...state, ...patch };
    onChange(state);
  };

  const ask = async (question: string): Promise<void> => {
    const { engine, choice, analysisLocked, turns } = state;
    if (!question.trim() || question.length > 500 || state.pending[engine]) return;
    const asked = current;
    const conversation = { id: asked.id, start: !asked.known && asked.inFlight === 0 };
    asked.inFlight += 1;
    asking[engine] = question;
    update({ pending: { ...state.pending, [engine]: true }, message: null });

    let reply: Reply;
    try {
      const res = await send(
        '/api/chat',
        post(
          engine === 'LOCAL'
            ? { engine, question, conversation }
            : {
                engine,
                question,
                choice,
                history: apiHistory(turns),
                analysis_locked: analysisLocked,
                conversation,
              }
        )
      );
      reply = (await res.json()) as Reply;
      if (!res.ok) reply.error ??= UNREACHABLE;
    } catch {
      reply = { error: UNREACHABLE };
    }

    asked.inFlight -= 1;
    delete asking[engine];
    const { save } = reply;
    if (save && (save.ok || save.code === 'GONE')) asked.known = true;
    const position = save?.ok ? save.position : undefined;
    const turn: ShownTurn = { engine, question, answer: reply.answer, error: reply.error };
    if (save && !save.ok) turn.notSaved = save.reason;
    const analysisUsed = Boolean(reply.analysis_used);
    if (opening) arrived.push({ id: asked.id, position, turn, analysisUsed });

    update({
      pending: { ...state.pending, [engine]: false },
      status: reply.status ?? state.status,
    });
    if (asked.id !== current.id) return; // another conversation is open now
    // Already there if the conversation was opened again after the server had saved it.
    const shown = position !== undefined && position <= current.loaded;
    const failed = !reply.answer || Boolean(reply.answer.incomplete);
    update({
      turns: shown ? state.turns : [...state.turns, turn],
      analysisLocked: state.analysisLocked || analysisUsed,
      // A failed question stays in the box for the user to submit again.
      draft: failed ? question : state.draft === question ? '' : state.draft,
    });
  };

  /** A question that is still on its way is not unsent text. */
  const unsentDraft = () => (Object.values(asking).includes(state.draft) ? '' : state.draft);

  /** Returns why it did not work, or null. */
  const openConversation = async (id: string): Promise<string | null> => {
    const chosen = ++opens;
    opening += 1;
    try {
      const res = await send(`${HISTORY_URL}?id=${encodeURIComponent(id)}`, { cache: 'no-store' });
      const reply = (await res.json()) as { conversation?: Conversation; error?: string };
      if (chosen !== opens) return null;
      if (!res.ok || !reply.conversation) return reply.error ?? UNREACHABLE;

      const { turns, analysis_locked: analysisLocked } = reply.conversation;
      const late = arrived
        .filter((a) => a.id === id && (a.position === undefined || a.position > turns.length))
        .sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity));
      current = { id, known: true, inFlight: 0, loaded: turns.length };
      update({
        turns: [...turns, ...late.map((a) => a.turn)],
        analysisLocked: analysisLocked || late.some((a) => a.analysisUsed),
        engine: 'LOCAL',
        choice: 'AUTO',
        draft: unsentDraft(),
        message: null,
      });
      return null;
    } catch {
      return chosen === opens ? UNREACHABLE : null;
    } finally {
      opening -= 1;
      if (!opening) arrived = [];
    }
  };

  const listHistory = async (): Promise<{ conversations?: ConversationSummary[]; error?: string }> => {
    try {
      const res = await send(HISTORY_URL, { cache: 'no-store' });
      const reply = (await res.json()) as { conversations?: ConversationSummary[]; error?: string };
      return res.ok && reply.conversations
        ? { conversations: reply.conversations }
        : { error: reply.error ?? UNREACHABLE };
    } catch {
      return { error: UNREACHABLE };
    }
  };

  /** Deletes one conversation or all. Returns why it did not work, or null. */
  const removeHistory = async (id: string): Promise<string | null> => {
    try {
      const body = id === 'all' ? { all: true } : { id };
      const res = await send(HISTORY_URL, { ...post(body), method: 'DELETE' });
      if (!res.ok) return ((await res.json()) as Reply).error ?? UNREACHABLE;
    } catch {
      return UNREACHABLE;
    }
    opens += 1;
    if (id === 'all' || id === current.id) {
      current = newConversationRef();
      update({ turns: [], draft: unsentDraft(), analysisLocked: false, message: null });
    }
    return null;
  };

  return {
    ask,
    openConversation,
    listHistory,
    removeHistory,
    submit: () => ask(state.draft),
    setEngine: (engine: ChatEngine) => update({ engine }),
    setChoice: (choice: ModelChoice) => update({ choice }),
    setDraft: (draft: string) => update({ draft }),
    newConversation: () => {
      current = newConversationRef();
      opens += 1;
      update({ turns: [], draft: '', analysisLocked: false, message: null });
    },
    refresh: async () => {
      try {
        const res = await send('/api/chat', { cache: 'no-store' });
        if (res.ok) update({ status: (await res.json()) as ChatStatus });
      } catch {
        // keep the last status
      }
    },
    control: async (action: 'stop' | 'resume') => {
      try {
        const res = await send('/api/chat/control', post({ action }));
        const reply = (await res.json()) as Reply;
        update({ status: reply.status ?? state.status, message: reply.error ?? null });
      } catch {
        update({ message: UNREACHABLE });
      }
    },
  };
}

export type Chat = ReturnType<typeof createChat>;
