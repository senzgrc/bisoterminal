'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ConversationSummary } from '@/lib/chat/types';
import type { Chat } from './chat-store';
import { useDismiss } from './useDismiss';
import { useText } from './useText';

const BUTTON = 'terminal-btn text-[10px]';
const ENGINES = { LOCAL: 'LOCAL', API: 'CLAUDE API', BOTH: 'LOCAL + CLAUDE API' };

/**
 * The HISTORY button and its list. The list is in the normal flow, so that neither the pane
 * nor the panel can clip it. It is read only when the user opens it.
 */
export function ChatHistory({ chat }: Readonly<{ chat: Chat }>) {
  const { t, lang, known, say } = useText();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<ConversationSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wrapper = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const region = useRef<HTMLDivElement | null>(null);
  const busy = useRef(false);

  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, wrapper, close);

  // Otherwise the ASK panel can take the focus, which closes the list.
  useEffect(() => {
    if (open) region.current?.focus();
  }, [open]);

  const load = async () => {
    const result = await chat.listHistory();
    setList(result.conversations ?? null);
    if (result.error) setError(result.error);
  };

  const toggle = () => {
    if (open) return close();
    setList(null);
    setError(null);
    setOpen(true);
    void load();
  };

  const openOne = async (id: string) => {
    setError(null);
    const failed = await chat.openConversation(id);
    if (failed) return setError(failed);
    close();
    trigger.current?.focus();
  };

  const remove = async (id: string) => {
    if (busy.current || !window.confirm(id === 'all' ? t('Delete all conversations?') : t('Delete this conversation?'))) return;
    busy.current = true;
    setError(null);
    const failed = await chat.removeHistory(id);
    if (failed) setError(failed);
    else {
      await load();
      region.current?.focus();
    }
    busy.current = false;
  };

  return (
    <div ref={wrapper} className="contents">
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className={`${BUTTON} ml-auto`}
      >
        {t('HISTORY')}
      </button>
      {open && (
        <div
          ref={region}
          tabIndex={-1}
          role="region"
          aria-label={t('Chat history')}
          className="order-last basis-full min-w-0 max-h-[50vh] overflow-y-auto border border-[#2d3849] bg-[#080c12] p-1.5 space-y-1 outline-none"
        >
          <p className="text-[10px] text-[#7d8b9d]">
            {t('Conversations are kept for 30 days on this computer, at most 500.')}
          </p>
          {error && (
            <p role="alert" className="text-[11px] text-[#ff6b63]">
              {say(error)}
            </p>
          )}
          {!list && !error && <p className="text-[10px] text-[#7d8b9d]">{t('LOADING...')}</p>}
          {list?.length === 0 && (
            <p className="text-[10px] text-[#7d8b9d]">{t('No saved conversations.')}</p>
          )}
          {list && list.length > 0 && (
            <>
              <ul className="space-y-1">
                {list.map((entry) => (
                  <li key={entry.id} className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      aria-label={t('Open conversation: {question}', { question: entry.first_question })}
                      onClick={() => void openOne(entry.id)}
                      className="flex-1 min-w-0 text-left border border-[#1d2634] bg-[#0d121a] px-2 py-1 cursor-pointer hover:border-[var(--accent)]"
                    >
                      <span className="block truncate text-[11px] text-[#ffb020]">
                        {entry.first_question}
                      </span>
                      <span className="block text-[10px] text-[#7d8b9d]">
                        {new Date(entry.updated_at).toLocaleString(lang === 'fr' ? 'fr-CA' : undefined)} · {known(ENGINES[entry.engine])} ·{' '}
                        {entry.turn_count} {entry.turn_count === 1 ? t('TURN') : t('TURNS')}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={t('Delete conversation: {question}', { question: entry.first_question })}
                      onClick={() => void remove(entry.id)}
                      className={BUTTON}
                    >
                      {t('DELETE')}
                    </button>
                  </li>
                ))}
              </ul>
              <button type="button" onClick={() => void remove('all')} className={BUTTON}>
                {t('DELETE ALL')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
