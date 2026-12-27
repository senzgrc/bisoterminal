'use client';

import React, { useContext } from 'react';
import { NotesContext } from './NotesProvider';
import { noteState, type NoteEntry } from './notes-logic';
import { useText } from './useText';

function Version({ label, text }: Readonly<{ label: string; text: string }>) {
  return (
    <div>
      <div className="text-[9px] uppercase tracking-widest text-[#7d8b9d]">{label}</div>
      <p className="font-prose text-[12px] text-[#d4dde8] whitespace-pre-wrap [overflow-wrap:anywhere] max-h-40 overflow-y-auto bg-black border border-[#1d2634] px-2 py-1">
        {text}
      </p>
    </div>
  );
}

export function NoteEditor({ entry }: Readonly<{ entry: NoteEntry }>) {
  const { t, known } = useText();
  const { setText, keepSaved, replaceWithDraft, saveAsNew, discard, deleteNote } =
    useContext(NotesContext);
  const state = noteState(entry);
  const problem = entry.problem?.kind;

  return (
    <div className="space-y-1.5">
      <textarea
        aria-label={t('Note text')}
        value={entry.text}
        onChange={(e) => setText(entry.id, e.target.value)}
        rows={5}
        className="w-full bg-black border border-[#2d3849] focus:border-[var(--accent)] outline-none px-2 py-1 font-prose text-[12px] text-[#e6edf3]"
      />
      <div aria-live="polite" className="text-[10px]">
        <span className={state.label === 'SAVED' ? 'text-[#00e676]' : 'text-[#ffbe42] font-bold'}>
          {t(state.label)}
        </span>
        {state.reason && <span className="text-[#9aa8ba]"> · {state.reason.split(' · ').map(known).join(' · ')}</span>}
      </div>

      {problem === 'conflict' && entry.saved && (
        <div className="space-y-1.5">
          <Version label={t('Saved text')} text={entry.saved.body} />
          <Version label={t('Your draft')} text={entry.text} />
          <div className="flex flex-wrap gap-1">
            <button type="button" className="terminal-btn text-[10px]" onClick={() => keepSaved(entry.id)}>
              {t('KEEP SAVED')}
            </button>
            <button type="button" className="terminal-btn text-[10px]" onClick={() => replaceWithDraft(entry.id)}>
              {t('REPLACE WITH DRAFT')}
            </button>
            <button type="button" className="terminal-btn text-[10px]" onClick={() => saveAsNew(entry.id)}>
              {t('SAVE DRAFT AS NEW')}
            </button>
          </div>
        </div>
      )}

      {problem === 'deleted' ? (
        <div className="flex flex-wrap gap-1">
          <button type="button" className="terminal-btn text-[10px]" onClick={() => saveAsNew(entry.id)}>
            {t('SAVE AS NEW NOTE')}
          </button>
          <button type="button" className="terminal-btn text-[10px]" onClick={() => discard(entry.id)}>
            {t('DISCARD')}
          </button>
        </div>
      ) : (
        <button
          type="button"
          aria-label={t('Delete note')}
          className="terminal-btn text-[10px]"
          onClick={() => {
            if (window.confirm(t('Delete this note?'))) deleteNote(entry.id);
          }}
        >
          {t('DELETE')}
        </button>
      )}
    </div>
  );
}
