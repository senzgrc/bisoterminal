'use client';

import React, { useContext } from 'react';
import { StickyNote } from 'lucide-react';
import { NotesContext } from './NotesProvider';
import { useText } from './useText';

/** Shown on an item that has notes. It takes no clicks, so it can lie over a row. */
export function NoteMark({ id, className = '' }: Readonly<{ id: string; className?: string }>) {
  const { t } = useText();
  const { entries } = useContext(NotesContext);
  if (!entries.some((e) => e.saved && e.item?.id === id)) return null;

  return (
    <span
      role="img"
      aria-label={t('Has notes')}
      className={`pointer-events-none text-[var(--accent)] ${className}`}
    >
      <StickyNote className="w-2.5 h-2.5" />
    </span>
  );
}
