'use client';

import React, { useContext } from 'react';
import { NoteEditor } from './NoteEditor';
import { NotesContext } from './NotesProvider';
import { noteState, type NoteEntry } from './notes-logic';
import { useText } from './useText';

/** One line that expands into the editor. */
export function NoteRow({ entry }: Readonly<{ entry: NoteEntry }>) {
  const { t, en } = useText();
  const { openId, open } = useContext(NotesContext);
  const expanded = openId === entry.id;

  return (
    <li className="bg-[#0d121a] border border-[#1d2634]">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => open(expanded ? null : entry.id)}
        className="w-full flex items-center gap-2 px-2 py-1 text-left text-[11px] cursor-pointer hover:bg-[#101722]"
      >
        {entry.item && <span className="text-[#00d4ff] shrink-0 max-w-[40%] truncate">{entry.item.id}</span>}
        <span className="flex-1 min-w-0 truncate text-[#cfd9e6]">{entry.text || t('New note')}</span>
        {noteState(entry).label === 'NOT SAVED' && (
          <span className="text-[9px] font-bold text-[#ffbe42] shrink-0">{t('NOT SAVED')}</span>
        )}
      </button>
      {expanded && (
        <div className="p-2 border-t border-[#1d2634] space-y-1.5">
          {entry.item && (
            <p className="text-[10px] text-[#7d8b9d] [overflow-wrap:anywhere]">
              <span lang={en}>{entry.item.title}</span>
              {entry.saved?.available === false && ` ${t('(ITEM NO LONGER STORED)')}`}
            </p>
          )}
          <NoteEditor entry={entry} />
        </div>
      )}
    </li>
  );
}
