import type { Note, Task } from '@/lib/types';

export const NOTE_MAX = 5000;
export const QUICK_NOTE_MAX = 1000;
export const DRAFT_PREFIX = 'biso-note-draft:';

export interface NoteItemRef {
  id: string;
  title: string;
}

/** Unsaved text as kept in the browser. `base` is the revision it started from, 0 if never saved. */
export interface NoteDraft {
  id: string;
  body: string;
  base: number;
  item: NoteItemRef | null;
}

export interface NoteProblem {
  kind: 'error' | 'invalid' | 'conflict' | 'deleted';
  message: string;
}

export interface NoteEntry {
  id: string;
  saved: Note | null;
  text: string;
  base: number;
  item: NoteItemRef | null;
  /** Text of a save that got no answer; it may have arrived. */
  sent: string | null;
  problem: NoteProblem | null;
  draftKept: boolean;
}

export type NoteSaveResult =
  | { ok: true; note: Note | null }
  | { ok: false; status: number; error: string; note?: Note };

const CONFLICT: NoteProblem = { kind: 'conflict', message: 'CHANGED ELSEWHERE, CHOOSE A VERSION' };
const DELETED: NoteProblem = { kind: 'deleted', message: 'THE NOTE WAS DELETED' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isClean(entry: NoteEntry): boolean {
  return entry.saved !== null && entry.text === entry.saved.body;
}

const itemOf = (note: Note): NoteItemRef | null =>
  note.item_id === null ? null : { id: note.item_id, title: note.item_title ?? '' };

function entryOf(note: Note, draftKept = true): NoteEntry {
  return {
    id: note.id,
    saved: note,
    text: note.body,
    base: note.revision,
    item: itemOf(note),
    sent: null,
    problem: null,
    draftKept,
  };
}

/** `null` for anything that is not a draft of this app; storage is shared by the whole origin. */
export function parseDraft(key: string, raw: string | null): NoteDraft | null {
  if (!key.startsWith(DRAFT_PREFIX) || raw === null) return null;
  const id = key.slice(DRAFT_PREFIX.length);
  if (!UUID.test(id)) return null;
  try {
    const { body, base, item } = JSON.parse(raw) as Partial<NoteDraft>;
    if (typeof body !== 'string' || typeof base !== 'number') return null;
    if (!Number.isInteger(base) || base < 0) return null;
    if (item && (typeof item.id !== 'string' || typeof item.title !== 'string')) return null;
    return { id, body, base, item: item ? { id: item.id, title: item.title } : null };
  } catch {
    return null;
  }
}

export function draftEntries(drafts: NoteDraft[]): NoteEntry[] {
  return drafts.map((d) => ({
    id: d.id,
    saved: null,
    text: d.body,
    base: d.base,
    item: d.item,
    sent: null,
    problem: null,
    draftKept: true,
  }));
}

/** Brings the stored notes into the local ones without ever replacing unsaved or open text. */
export function mergeNotes(entries: NoteEntry[], notes: Note[], openId: string | null): NoteEntry[] {
  const local = new Map(entries.map((e) => [e.id, e]));
  const stored = new Set(notes.map((n) => n.id));

  const missing = entries
    .filter((e) => !stored.has(e.id))
    .flatMap((e): NoteEntry[] => {
      if (e.base === 0) return [e];
      if (isClean(e) && e.id !== openId) return [];
      return [{ ...e, saved: null, problem: DELETED }];
    });

  const merged = notes.map((note): NoteEntry => {
    const e = local.get(note.id);
    if (!e || e.text === note.body || (isClean(e) && e.id !== openId)) {
      return entryOf(note, e?.draftKept);
    }
    const problem = e.problem?.kind === 'invalid' ? e.problem : null;
    if (e.base === note.revision) return { ...e, saved: note, problem };
    if (e.sent === note.body) return { ...e, saved: note, base: note.revision, sent: null, problem };
    return { ...e, saved: note, problem: CONFLICT };
  });

  return [...missing, ...merged];
}

/** The text in the editor is never touched; the user may have typed on. */
export function applySaveResult(entry: NoteEntry, sent: string, result: NoteSaveResult): NoteEntry {
  if (result.ok) {
    if (!result.note) return entry;
    const { note } = result;
    return { ...entry, saved: note, base: note.revision, item: itemOf(note), sent: null, problem: null };
  }
  const { status, note, error } = result;
  if (status === 409 && note) {
    // Our own earlier save arrived without an answer, or the texts agree anyway.
    const ours = note.body === sent || note.body === entry.sent || note.body === entry.text;
    return ours
      ? { ...entry, saved: note, base: note.revision, sent: null, problem: null }
      : { ...entry, saved: note, sent: null, problem: CONFLICT };
  }
  if (status === 404) {
    const problem: NoteProblem =
      entry.base === 0 ? { kind: 'deleted', message: 'THE ITEM IS NO LONGER STORED' } : DELETED;
    return { ...entry, saved: null, sent: null, problem };
  }
  if (status === 400) return { ...entry, sent: null, problem: { kind: 'invalid', message: error } };
  return { ...entry, sent, problem: { kind: 'error', message: error } };
}

export function validateNote(text: string): string | null {
  if (!text.trim()) return 'A NOTE CANNOT BE EMPTY';
  if (text.length > NOTE_MAX) return `OVER THE LIMIT OF 5,000 CHARACTERS (${text.length})`;
  if (/[\0\p{Cs}]/u.test(text)) return 'CONTAINS A CHARACTER THAT CANNOT BE STORED';
  return null;
}

export function noteState(entry: NoteEntry): { label: 'SAVED' | 'NOT SAVED'; reason: string | null } {
  if (isClean(entry) && !entry.problem) return { label: 'SAVED', reason: null };
  const reasons = [
    validateNote(entry.text) ?? entry.problem?.message,
    entry.draftKept ? null : 'THE DRAFT IS NOT KEPT IN THIS BROWSER',
  ].filter(Boolean);
  return { label: 'NOT SAVED', reason: reasons.join(' · ') || null };
}

/** Literal text, ignoring case. */
export function filterNotes(entries: NoteEntry[], query: string): NoteEntry[] {
  const q = query.toLowerCase();
  if (!q) return entries;
  return entries.filter((e) =>
    [e.text, e.item?.id, e.item?.title].some((part) => part?.toLowerCase().includes(q))
  );
}

/** The same search for tasks and suggestions. */
export function filterTasks<T extends { owner: string | null; related_ids: string[] | null }>(
  list: T[],
  query: string,
  text: (task: T) => string
): T[] {
  const q = query.toLowerCase();
  if (!q) return list;
  return list.filter((task) =>
    [text(task), task.owner, ...(task.related_ids ?? [])].some((part) => part?.toLowerCase().includes(q))
  );
}

/** Shows the text as typed: all punctuation escaped, line breaks and spacing kept. */
function escapeMarkdown(text: string): string {
  return text
    .split(/\r\n|\r|\n/)
    .map((line) => {
      const escaped = line
        .replace(/[!-/:-@[-`{-~]/g, '\\$&')
        .replaceAll('\t', '    ')
        .replace(/(?:^ +)| {2,}|(?: +$)/g, (run) => '&nbsp;'.repeat(run.length));
      return escaped || '&nbsp;';
    })
    .join('\\\n');
}

export function exportNotesMarkdown(notes: Note[], tasks: Task[]): string {
  const out = ['# Notes and tasks', '', '## Notes', ''];
  for (const n of notes) {
    out.push(`### ${n.updated_at.slice(0, 10)}`, '');
    if (n.item_id !== null) {
      out.push(`Item: ${escapeMarkdown(`${n.item_id} - ${n.item_title ?? ''}`)}`, '');
    }
    out.push(escapeMarkdown(n.body), '');
  }
  out.push('## Tasks', '');
  for (const t of tasks) {
    out.push(`### ${t.done ? 'Done' : 'Open'}${t.priority ? ` ${t.priority}` : ''}`, '');
    out.push(escapeMarkdown(t.text), '');
    const details = [
      `Owner: ${escapeMarkdown(t.owner ?? 'none')}`,
      `Timeline: ${escapeMarkdown(t.timeline ?? 'none')}`,
      `Related: ${escapeMarkdown(t.related_ids?.join(', ') || 'none')}`,
    ];
    out.push(details.join('\\\n'), '');
  }
  return out.join('\n');
}
