import type { Note, TaskList } from '@/lib/types';
import { DRAFT_PREFIX, parseDraft, type NoteDraft, type NoteSaveResult } from './notes-logic';

type Method = 'POST' | 'PATCH' | 'DELETE';
export type TaskSendResult = { ok: true; list: TaskList } | { ok: false; error: string };

const NOTE_FAILED = 'THE SERVER DID NOT SAVE THE NOTE';
const TASK_FAILED = 'TASK REQUEST FAILED';

function request(url: string, method: string, body?: object): Promise<Response> {
  return fetch(url, {
    method,
    cache: 'no-store',
    headers: body && { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
}

export async function sendNote(method: Method, body: object): Promise<NoteSaveResult> {
  try {
    const res = await request('/api/notes', method, body);
    const json = (await res.json()) as { note?: Note; ok?: boolean; error?: unknown };
    if (res.ok && (json.note || json.ok)) return { ok: true, note: json.note ?? null };
    const error = !res.ok && typeof json.error === 'string' ? json.error : NOTE_FAILED;
    return { ok: false, status: res.status, error, note: json.note };
  } catch {
    return { ok: false, status: 0, error: 'THE SERVER CANNOT BE REACHED' };
  }
}

export async function sendTask(method: Method, body: object): Promise<TaskSendResult> {
  try {
    const res = await request('/api/tasks', method, body);
    const json = (await res.json()) as Partial<TaskList> & { error?: unknown };
    if (res.ok && Array.isArray(json.tasks) && Array.isArray(json.suggestions)) {
      return { ok: true, list: { tasks: json.tasks, suggestions: json.suggestions } };
    }
    return { ok: false, error: typeof json.error === 'string' ? json.error : TASK_FAILED };
  } catch {
    return { ok: false, error: TASK_FAILED };
  }
}

export async function loadNotes(): Promise<Note[] | null> {
  try {
    const res = await request('/api/notes', 'GET');
    const json = (await res.json()) as { notes?: Note[] };
    return res.ok && Array.isArray(json.notes) ? json.notes : null;
  } catch {
    return null;
  }
}

export async function loadTasks(): Promise<TaskList | null> {
  try {
    const res = await request('/api/tasks', 'GET');
    const json = (await res.json()) as Partial<TaskList>;
    if (!res.ok || !Array.isArray(json.tasks) || !Array.isArray(json.suggestions)) return null;
    return { tasks: json.tasks, suggestions: json.suggestions };
  } catch {
    return null;
  }
}

// Storage can be blocked or full, and then every access may throw.
export function readDrafts(): NoteDraft[] {
  try {
    return Object.keys(window.localStorage).flatMap((key) => {
      const draft = parseDraft(key, window.localStorage.getItem(key));
      return draft ? [draft] : [];
    });
  } catch {
    return [];
  }
}

export function writeDraft({ id, body, base, item }: NoteDraft): boolean {
  try {
    window.localStorage.setItem(DRAFT_PREFIX + id, JSON.stringify({ body, base, item }));
    return true;
  } catch {
    return false;
  }
}

/** With `onlyIfBody`, a newer draft from another tab stays. */
export function removeDraft(id: string, onlyIfBody?: string): void {
  try {
    const key = DRAFT_PREFIX + id;
    if (onlyIfBody !== undefined) {
      const draft = parseDraft(key, window.localStorage.getItem(key));
      if (draft && draft.body !== onlyIfBody) return;
    }
    window.localStorage.removeItem(key);
  } catch {
    // nothing to remove when storage is blocked
  }
}
