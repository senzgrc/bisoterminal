'use client';

import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { ChatTab } from './ChatTab';
import { usePanelFocus } from './NotesPanel';
import { useText } from './useText';

interface AskPanelProps {
  open: boolean;
  onClose: () => void;
  onInspectId: (id: string) => void;
  /** Passed to the chat view: the status and prompts are read again when it changes. */
  refreshKey: unknown;
}

/** In the same place as the notes panel; the inspector stays usable beside it. */
export function AskPanel({ open, onClose, onInspectId, refreshKey }: Readonly<AskPanelProps>) {
  const { t } = useText();
  const panel = usePanelFocus(open);
  const body = useRef<HTMLDivElement | null>(null);

  // Show the newest answer and the question field. scrollIntoView could also scroll pane 01.
  useEffect(() => {
    const node = body.current;
    if (open && node) node.scrollTop = node.scrollHeight;
  }, [open]);

  if (!open) return null;

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label={t('Ask')}
      onClick={() => {
        // A button that switches off while it works drops the focus, and Escape would miss the panel.
        setTimeout(() => {
          const active = document.activeElement;
          if (active === document.body || active?.matches(':disabled')) panel.current?.focus();
        }, 0);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        // The app listens on the window; Escape here closes only the panel.
        e.stopPropagation();
        onClose();
      }}
      className="fixed inset-y-0 left-0 z-[55] w-full max-w-[400px] bg-[#080c12] border-r border-[#00d4ff]/60 flex flex-col shadow-2xl outline-none"
    >
      <div className="px-3 py-2 bg-[#0c111a] border-b border-[#1e2633] flex items-center justify-between">
        <span className="text-[11px] font-bold tracking-wider text-[#00d4ff]">{t('ASK THE DESK')}</span>
        <button type="button" onClick={onClose} className="terminal-btn p-1" aria-label={t('Close ask')}>
          <X className="w-3 h-3" />
        </button>
      </div>
      <div ref={body} className="flex-1 overflow-y-auto p-3">
        <ChatTab refreshKey={refreshKey} onInspectId={onInspectId} />
      </div>
    </aside>
  );
}
