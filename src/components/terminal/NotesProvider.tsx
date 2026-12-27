'use client';

import React, { createContext, useCallback, useEffect, useRef, useState } from 'react';
import type { BriefActionItem, Task } from '@/lib/types';
import {
  applySaveResult,
  draftEntries,
  filterNotes,
  isClean,
  mergeNotes,
  validateNote,
  type NoteEntry,
  type NoteItemRef,
} from './notes-logic';
import {
  loadNotes,
  loadTasks,
  readDrafts,
  removeDraft,
  sendNote,
  sendTask,
  writeDraft,
} from './notes-client';

export interface NotesApi {
  entries: NoteEntry[];
  tasks: Task[];
  suggestions: BriefActionItem[];
  openId: string | null;
  query: string;
  newTask: string;
  setQuery: (query: string) => void;
  setNewTask: (text: string) => void;
  open: (id: string | null) => void;
  /** With `text` the note is saved at once and stays closed. */
  addNote: (item: NoteItemRef | null, text?: string) => void;
  setText: (id: string, text: string) => void;
  deleteNote: (id: string) => void;
  keepSaved: (id: string) => void;
  replaceWithDraft: (id: string) => void;
  saveAsNew: (id: string) => void;
  discard: (id: string) => void;
  addTask: () => void;
  acceptSuggestion: (action: BriefActionItem) => void;
  dismissSuggestion: (action: BriefActionItem) => void;
  setDone: (id: string, done: boolean) => void;
  deleteTask: (id: string) => void;
}

const noop = () => {};

export const NotesContext = createContext<NotesApi>({
  entries: [],
  tasks: [],
  suggestions: [],
  openId: null,
  query: '',
  newTask: '',
  setQuery: noop,
  setNewTask: noop,
  open: noop,
  addNote: noop,
  setText: noop,
  deleteNote: noop,
  keepSaved: noop,
  replaceWithDraft: noop,
  saveAsNew: noop,
  discard: noop,
  addTask: noop,
  acceptSuggestion: noop,
  dismissSuggestion: noop,
  setDone: noop,
  deleteTask: noop,
});

const SAVE_PAUSE_MS = 1000;
const RETRY_MS = 10_000;

interface NotesProviderProps {
  /** A new value means: read the stored notes and tasks again. */
  refreshKey: unknown;
  notify: (msg: string) => void;
  children: React.ReactNode;
}

/** One state for every view of the notes, so that two views cannot conflict. */
export function NotesProvider({ refreshKey, notify, children }: Readonly<NotesProviderProps>) {
  const [entries, setEntries] = useState<NoteEntry[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [suggestions, setSuggestions] = useState<BriefActionItem[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [newTask, setNewTask] = useState('');

  // The refs are read by queued requests and timers, which outlive a render.
  const list = useRef<NoteEntry[]>([]);
  const openRef = useRef<string | null>(null);
  const loaded = useRef(false);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const removed = useRef(new Set<string>());
  /** New notes that were never typed in; they are not kept once another note opens. */
  const untouched = useRef(new Set<string>());
  const noteQueue = useRef<Promise<unknown>>(Promise.resolve());
  const taskQueue = useRef<Promise<unknown>>(Promise.resolve());
  // `revision` changes when a write starts and ends, so that an older read can be recognised.
  const noteWrites = useRef({ revision: 0, running: 0 });
  const taskWrites = useRef({ revision: 0, running: 0 });

  const update = useCallback((change: (prev: NoteEntry[]) => NoteEntry[]) => {
    list.current = change(list.current);
    setEntries(list.current);
  }, []);
  const find = useCallback((id: string) => list.current.find((e) => e.id === id), []);
  const put = useCallback(
    (entry: NoteEntry) => update((prev) => prev.map((e) => (e.id === entry.id ? entry : e))),
    [update]
  );
  const drop = useCallback(
    (id: string) => {
      update((prev) => prev.filter((e) => e.id !== id));
      removeDraft(id);
      if (openRef.current === id) {
        openRef.current = null;
        setOpenId(null);
      }
    },
    [update]
  );

  /** Keeps the browser draft in step with the entry, and returns the entry. */
  const keep = useCallback((entry: NoteEntry): NoteEntry => {
    if (isClean(entry)) {
      removeDraft(entry.id, entry.text);
      return entry;
    }
    const { id, text: body, base, item } = entry;
    return { ...entry, draftKept: writeDraft({ id, body, base, item }) };
  }, []);

  const save = useCallback(
    function save(id: string) {
      clearTimeout(timers.current.get(id));
      timers.current.delete(id);
      noteQueue.current = noteQueue.current.then(async () => {
        const entry = find(id);
        if (!loaded.current || !entry || removed.current.has(id)) return;
        if (isClean(entry) || validateNote(entry.text)) return;
        if (entry.problem && entry.problem.kind !== 'error') return;

        const sent = entry.text;
        const writes = noteWrites.current;
        writes.revision += 1;
        writes.running += 1;
        const result = await (entry.base === 0
          ? sendNote('POST', { id, body: sent, item_id: entry.item?.id })
          : sendNote('PATCH', { id, body: sent, revision: entry.base }));
        writes.revision += 1;
        writes.running -= 1;

        const now = find(id);
        if (!now) return;
        const next = keep(applySaveResult(now, sent, result));
        put(next);
        // A queued delete needs this result: it tells whether the server may hold the note.
        if (removed.current.has(id)) return;
        if (!next.problem && !isClean(next) && !timers.current.has(id)) save(id);
      });
    },
    [find, keep, put]
  );

  const schedule = useCallback(
    (id: string) => {
      clearTimeout(timers.current.get(id));
      timers.current.set(id, setTimeout(() => save(id), SAVE_PAUSE_MS));
    },
    [save]
  );

  const saveUnsaved = useCallback(() => {
    for (const e of list.current) {
      if (!isClean(e) && !timers.current.has(e.id)) save(e.id);
    }
  }, [save]);

  const reloadNotes = useCallback(async () => {
    const writes = noteWrites.current;
    const startedAt = writes.revision;
    const notes = await loadNotes();
    if (!notes) {
      if (loaded.current) return;
      const problem = { kind: 'error', message: 'THE SERVER CANNOT BE REACHED' } as const;
      update((prev) => prev.map((e) => (e.problem ? e : { ...e, problem })));
      return;
    }
    if (writes.revision !== startedAt || writes.running > 0) return;
    update((prev) =>
      mergeNotes(prev, notes, openRef.current).map((e) => {
        if (isClean(e)) removeDraft(e.id, e.text);
        return e;
      })
    );
    loaded.current = true;
    saveUnsaved();
  }, [update, saveUnsaved]);

  const reloadTasks = useCallback(async () => {
    const writes = taskWrites.current;
    const startedAt = writes.revision;
    const next = await loadTasks();
    if (!next || writes.revision !== startedAt || writes.running > 0) return;
    setTasks(next.tasks);
    setSuggestions(next.suggestions);
  }, []);

  useEffect(() => {
    if (list.current.length === 0) update(() => draftEntries(readDrafts()));
    const retry = setInterval(() => {
      if (loaded.current) saveUnsaved();
      else void reloadNotes();
    }, RETRY_MS);
    const pending = timers.current;
    return () => {
      clearInterval(retry);
      pending.forEach(clearTimeout);
      pending.clear();
    };
  }, [update, saveUnsaved, reloadNotes]);

  useEffect(() => {
    void reloadNotes();
    void reloadTasks();
  }, [refreshKey, reloadNotes, reloadTasks]);

  const open = useCallback(
    (id: string | null) => {
      openRef.current = id;
      setOpenId(id);
      update((prev) => prev.filter((e) => e.id === id || !untouched.current.has(e.id)));
    },
    [update]
  );

  /** A search that would hide the note being written is cleared. */
  const showInSearch = useCallback((entry: NoteEntry) => {
    setQuery((q) => (filterNotes([entry], q).length > 0 ? q : ''));
  }, []);

  const addNote = useCallback(
    (item: NoteItemRef | null, text = '') => {
      const id = crypto.randomUUID();
      const entry: NoteEntry = {
        id, saved: null, text, base: 0, item, sent: null, problem: null, draftKept: true,
      };
      if (text) {
        update((prev) => [keep(entry), ...prev]);
        showInSearch(entry);
        save(id);
        return;
      }
      untouched.current.add(id);
      update((prev) => [entry, ...prev]);
      showInSearch(entry);
      open(id);
    },
    [update, open, showInSearch, keep, save]
  );

  const setText = useCallback(
    (id: string, text: string) => {
      const entry = find(id);
      if (!entry) return;
      untouched.current.delete(id);
      let next: NoteEntry = {
        ...entry,
        text,
        problem: entry.problem?.kind === 'invalid' ? null : entry.problem,
      };
      if (isClean(next) && next.saved) {
        next = { ...next, base: next.saved.revision, problem: null };
        removeDraft(id);
      }
      put(keep(next));
      showInSearch(next);
      schedule(id);
    },
    [find, put, keep, schedule, showInSearch]
  );

  const deleteNote = useCallback(
    (id: string) => {
      removed.current.add(id);
      clearTimeout(timers.current.get(id));
      timers.current.delete(id);
      // Queued behind any running save, so that a late create cannot bring the note back.
      noteQueue.current = noteQueue.current.then(async () => {
        const entry = find(id);
        if (!entry) return;
        if (entry.base === 0 && entry.saved === null && entry.sent === null) return drop(id);
        const writes = noteWrites.current;
        writes.revision += 1;
        writes.running += 1;
        const result = await sendNote('DELETE', { id });
        writes.revision += 1;
        writes.running -= 1;
        if (result.ok) return drop(id);
        removed.current.delete(id);
        notify(result.error);
      });
    },
    [find, drop, notify]
  );

  const keepSaved = useCallback(
    (id: string) => {
      const entry = find(id);
      if (!entry?.saved) return;
      removeDraft(id);
      const { body: text, revision: base } = entry.saved;
      put({ ...entry, text, base, sent: null, problem: null });
    },
    [find, put]
  );

  const replaceWithDraft = useCallback(
    (id: string) => {
      const entry = find(id);
      if (!entry?.saved) return;
      put(keep({ ...entry, base: entry.saved.revision, sent: null, problem: null }));
      save(id);
    },
    [find, put, keep, save]
  );

  const saveAsNew = useCallback(
    (id: string) => {
      const entry = find(id);
      if (!entry) return;
      // "Deleted" at base 0 means that the item was not found when the note was first saved.
      const gone =
        (entry.problem?.kind === 'deleted' && entry.base === 0) || entry.saved?.available === false;
      const copy = keep({
        ...entry,
        id: crypto.randomUUID(),
        saved: null,
        base: 0,
        item: gone ? null : entry.item,
        sent: null,
        problem: null,
      });
      update((prev) => [copy, ...prev]);
      // The old draft goes only once the new one is written.
      if (entry.saved) {
        if (copy.draftKept) removeDraft(id);
        const { body: text, revision: base } = entry.saved;
        put({ ...entry, text, base, sent: null, problem: null });
      } else {
        update((prev) => prev.filter((e) => e.id !== id));
        if (copy.draftKept) removeDraft(id);
      }
      open(copy.id);
      save(copy.id);
    },
    [find, keep, update, put, open, save]
  );

  const writeTask = useCallback(
    (method: 'POST' | 'PATCH' | 'DELETE', body: object, done?: () => void) => {
      taskQueue.current = taskQueue.current.then(async () => {
        const writes = taskWrites.current;
        writes.revision += 1;
        writes.running += 1;
        const result = await sendTask(method, body);
        writes.revision += 1;
        writes.running -= 1;
        if (!result.ok) return notify(result.error);
        setTasks(result.list.tasks);
        setSuggestions(result.list.suggestions);
        done?.();
      });
    },
    [notify]
  );

  const addTask = useCallback(() => {
    if (!newTask.trim()) return;
    // A failed add keeps the text.
    writeTask('POST', { kind: 'manual', text: newTask }, () =>
      setNewTask((current) => (current === newTask ? '' : current))
    );
  }, [newTask, writeTask]);

  const api: NotesApi = {
    entries,
    tasks,
    suggestions,
    openId,
    query,
    newTask,
    setQuery,
    setNewTask,
    open,
    addNote,
    setText,
    deleteNote,
    keepSaved,
    replaceWithDraft,
    saveAsNew,
    discard: drop,
    addTask,
    acceptSuggestion: (action) => writeTask('POST', { kind: 'accept', action }),
    dismissSuggestion: (action) => writeTask('POST', { kind: 'dismiss', action }),
    setDone: (id, done) => writeTask('PATCH', { id, done }),
    deleteTask: (id) => writeTask('DELETE', { id }),
  };

  return <NotesContext.Provider value={api}>{children}</NotesContext.Provider>;
}
