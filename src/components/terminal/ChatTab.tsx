'use client';

import React, { useContext, useEffect } from 'react';
import type { ModelChoice } from '@/lib/chat/types';
import { ChatHistory } from './ChatHistory';
import { answerMeta, API_NOTICE, fmtUsd, splitAnswer } from './chat-logic';
import { ChatContext } from './useChat';
import { useText } from './useText';

interface ChatTabProps {
  /** The status and prompts are read again when this changes. */
  refreshKey: unknown;
  onInspectId: (id: string) => void;
}

const SELECTED = 'terminal-btn terminal-btn-accent text-[10px]';
const BUTTON = 'terminal-btn text-[10px] disabled:opacity-40';

export function ChatTab({ refreshKey, onInspectId }: Readonly<ChatTabProps>) {
  const { t, en, known, say } = useText();
  const { state, chat } = useContext(ChatContext);
  const { engine, choice, draft, turns, pending, status, message } = state;
  const api = status?.api;

  useEffect(() => {
    void chat.refresh();
  }, [chat, refreshKey]);

  const handleSubmit = (e: React.SubmitEvent) => {
    e.preventDefault();
    void chat.submit();
  };

  return (
    <div className="space-y-2 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          aria-pressed={engine === 'LOCAL'}
          onClick={() => chat.setEngine('LOCAL')}
          className={engine === 'LOCAL' ? SELECTED : BUTTON}
        >
          {t('LOCAL')}
        </button>
        <button
          type="button"
          aria-pressed={engine === 'API'}
          disabled={!api || api.state === 'UNAVAILABLE'}
          onClick={() => chat.setEngine('API')}
          className={engine === 'API' ? SELECTED : BUTTON}
        >
          {t('CLAUDE API')}
        </button>
        {engine === 'API' && (
          <select
            value={choice}
            onChange={(e) => chat.setChoice(e.target.value as ModelChoice)}
            aria-label={t('Model')}
            className="bg-black border border-[#2d3849] text-[10px] text-[#ffb020] px-1 py-1"
          >
            <option value="AUTO">AUTO</option>
            <option value="HAIKU">HAIKU</option>
            <option value="SONNET">SONNET</option>
          </select>
        )}
        <ChatHistory chat={chat} />
        <button type="button" onClick={chat.newConversation} className={BUTTON}>
          {t('NEW CONVERSATION')}
        </button>
      </div>

      {api?.state === 'UNAVAILABLE' && (
        <p className="text-[10px] text-[#7d8b9d]">{t('CLAUDE API UNAVAILABLE:')}{' '}{say(api.reason)}</p>
      )}

      {api && api.state !== 'UNAVAILABLE' && (
        <div className="flex flex-wrap items-center gap-2 text-[10px] text-[#7d8b9d]">
          <span>
            {t('SPENT')}{' '}{known(fmtUsd(api.spent_usd))}{' '}{t('· REMAINING')}{' '}{known(fmtUsd(api.remaining_usd))}
          </span>
          <button
            type="button"
            onClick={() => void chat.control(api.state === 'STOPPED' ? 'resume' : 'stop')}
            className={BUTTON}
          >
            {api.state === 'STOPPED' ? t('RESUME API') : t('STOP API')}
          </button>
          {api.state === 'STOPPED' && <span className="text-[#ff6b63]">{say(api.reason)}</span>}
        </div>
      )}
      {message && <p className="text-[11px] text-[#ff6b63]">{say(message)}</p>}

      {engine === 'API' && <p className="font-prose text-[11px] text-[#ffbe42]">{say(API_NOTICE)}</p>}

      <div className="flex flex-wrap gap-1.5">
        {status?.suggested.map((prompt) => (
          <button
            key={prompt}
            type="button"
            disabled={pending[engine]}
            onClick={() => void chat.ask(prompt)}
            className={BUTTON}
          >
            {say(prompt)}
          </button>
        ))}
      </div>

      {turns.map((turn, i) => (
        <div key={i} className="bg-[#0d121a] border border-[#1d2634] px-2.5 py-1.5 space-y-1">
          <p className="text-[11px] text-[#ffb020] whitespace-pre-wrap">{turn.question}</p>
          {turn.answer && (
            <>
              <p lang={turn.answer.engine === 'LOCAL' ? en : undefined} className="font-prose text-[12px] text-[#e6edf3] whitespace-pre-wrap">
                {splitAnswer(turn.answer.text, turn.answer.ids).map((part, j) =>
                  part.id ? (
                    <button
                      key={j}
                      type="button"
                      onClick={() => onInspectId(part.id!)}
                      className="text-[#00d4ff] hover:underline cursor-pointer"
                    >
                      {part.text}
                    </button>
                  ) : (
                    <React.Fragment key={j}>{part.text}</React.Fragment>
                  )
                )}
              </p>
              {turn.answer.incomplete && (
                <p className="text-[11px] text-[#ff6b63]">{say(turn.answer.incomplete)}</p>
              )}
              <p className="text-[10px] text-[#7d8b9d]">{say(answerMeta(turn.answer))}</p>
            </>
          )}
          {turn.error && <p className="text-[11px] text-[#ff6b63]">{say(turn.error)}</p>}
          {turn.notSaved && <p className="text-[11px] text-[#ff6b63]">{t('NOT SAVED:')}{' '}{say(turn.notSaved)}</p>}
        </div>
      ))}

      <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
        <input
          type="text"
          value={draft}
          maxLength={500}
          onChange={(e) => chat.setDraft(e.target.value)}
          aria-label={t('Ask a question')}
          placeholder={t('ASK THE DESK')}
          className="flex-1 min-w-0 bg-black border border-[#2d3849] focus:border-[var(--accent)] px-2 py-1 text-xs text-[#ffb020] placeholder-[#566375] focus:outline-none"
        />
        <button type="submit" disabled={pending[engine] || !draft.trim()} className={BUTTON}>
          {pending[engine] ? t('WORKING...') : t('ASK')}
        </button>
      </form>
    </div>
  );
}
