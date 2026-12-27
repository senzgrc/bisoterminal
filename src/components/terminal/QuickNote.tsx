'use client';

import React, { useContext, useId, useSyncExternalStore } from 'react';
import { NotesContext } from './NotesProvider';
import { QUICK_NOTE_MAX, validateNote } from './notes-logic';
import { useText } from './useText';

const KEY = 'biso-quick-note';
const listeners = new Set<() => void>();
let text: string | null = null;

/** One text for the panel and the NOTES tab. It is also kept in the browser, so that a reload loses nothing. */
function read(): string {
  if (text === null) {
    try {
      text = window.localStorage.getItem(KEY) ?? '';
    } catch {
      text = '';
    }
  }
  return text;
}
function write(next: string) {
  text = next;
  try {
    if (next) window.localStorage.setItem(KEY, next);
    else window.localStorage.removeItem(KEY);
  } catch {
    // storage is blocked or full: the text stays until the page closes
  }
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function QuickNote() {
  const { t, int } = useText();
  const { addNote } = useContext(NotesContext);
  const value = useSyncExternalStore(subscribe, read, () => '');
  const countId = useId();
  const over = value.length > QUICK_NOTE_MAX;
  const blocked = over || validateNote(value) !== null;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (blocked) return;
        addNote(null, value);
        write('');
      }}
    >
      <textarea
        aria-label={t('Quick note')}
        aria-describedby={countId}
        aria-invalid={over || undefined}
        placeholder={t('Write a quick note')}
        value={value}
        onChange={(e) => write(e.target.value)}
        rows={4}
        className="w-full bg-black border border-[#2d3849] focus:border-[var(--accent)] outline-none px-2 py-1 font-prose text-[12px] text-[#e6edf3]"
      />
      <div className="flex items-center justify-between gap-2">
        {/* No hard stop at the limit: a long paste would lose its end without a word. */}
        <span id={countId} className={`text-[10px] ${over ? 'text-[#ff6b63] font-bold' : 'text-[#7d8b9d]'}`}>
          {t('{n} of 1,000 characters', { n: int(value.length) })}
        </span>
        <button type="submit" disabled={blocked} className="terminal-btn text-[10px] disabled:opacity-50">
          {t('SAVE NOTE')}
        </button>
      </div>
    </form>
  );
}
