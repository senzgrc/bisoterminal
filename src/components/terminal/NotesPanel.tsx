'use client';

import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { NotesView } from './NotesView';
import { useText } from './useText';

interface NotesPanelProps {
  open: boolean;
  onClose: () => void;
  onInspectId: (id: string) => void;
}

/** Focuses a side panel when it opens and gives the focus back when it closes. */
export function usePanelFocus(open: boolean) {
  const panel = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const node = panel.current;
    node?.focus();
    return () => {
      // Give the focus back only if it was still in the panel.
      const active = document.activeElement;
      if (active === document.body || node?.contains(active)) previous?.focus();
    };
  }, [open]);

  return panel;
}

/** On the left and above the inspector, so that both can be used at once. */
export function NotesPanel({ open, onClose, onInspectId }: Readonly<NotesPanelProps>) {
  const { t } = useText();
  const panel = usePanelFocus(open);

  if (!open) return null;

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label={t('Notes and tasks')}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        // The app listens on the window; Escape here closes only the panel.
        e.stopPropagation();
        onClose();
      }}
      className="fixed inset-y-0 left-0 z-[55] w-full max-w-[400px] bg-[#080c12] border-r border-[#ff9900]/60 flex flex-col shadow-2xl outline-none"
    >
      <div className="px-3 py-2 bg-[#0c111a] border-b border-[#1e2633] flex items-center justify-between">
        <span className="text-[11px] font-bold tracking-wider text-[var(--accent)]">{t('NOTES & TASKS')}</span>
        <button type="button" onClick={onClose} className="terminal-btn p-1" aria-label={t('Close notes')}>
          <X className="w-3 h-3" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-3">
        <NotesView onInspectId={onInspectId} />
      </div>
    </aside>
  );
}
