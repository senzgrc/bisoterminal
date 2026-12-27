'use client';

import React, { useContext } from 'react';
import type { IntelItem } from '@/lib/types';
import { NoteRow } from './NoteRow';
import { NotesContext } from './NotesProvider';
import { useText } from './useText';

export function ItemNotes({ item }: Readonly<{ item: IntelItem }>) {
  const { t } = useText();
  const { entries, addNote } = useContext(NotesContext);
  const own = entries.filter((e) => e.item?.id === item.id);

  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-[10px] uppercase tracking-widest text-[#7d8b9d]">{t('NOTES')} ({own.length})</span>
        <button
          type="button"
          className="terminal-btn text-[10px]"
          onClick={() => addNote({ id: item.id, title: item.title })}
        >
          {t('ADD NOTE')}
        </button>
      </div>
      <ul className="space-y-1">
        {own.map((e) => (
          <NoteRow key={e.id} entry={e} />
        ))}
      </ul>
    </div>
  );
}
