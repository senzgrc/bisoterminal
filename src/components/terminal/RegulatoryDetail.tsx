'use client';

import React, { useContext, useEffect, useRef, useState } from 'react';
import type { RegulatoryRule } from '@/lib/config/sector-schema';
import type { ViewChange } from '@/lib/regulatory';
import type { ChatAnswer, ChatStatus } from '@/lib/chat/types';
import { ChatContext } from './useChat';
import { useText } from './useText';

export interface ChangeDetail {
  change: ViewChange;
  rule: RegulatoryRule | null;
}

const BOX = 'bg-[#0d121a] border border-[#1e2633] p-3 space-y-1.5 [overflow-wrap:anywhere]';
const LABEL = 'text-[10px] font-bold uppercase tracking-wider text-[var(--accent)]';

/** History, rule and the paid explanation of one change. Claude is called only by the button. */
export function RegulatoryDetail({ change, rule }: Readonly<ChangeDetail>) {
  const { t, num, en, known, say } = useText();
  const { chat } = useContext(ChatContext);
  const [status, setStatus] = useState<ChatStatus['api'] | null>(null);
  const [answer, setAnswer] = useState<ChatAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const running = useRef(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/chat', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: ChatStatus | null) => {
        if (!cancelled && json) setStatus(json.api);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const ask = async () => {
    // A ref: a double click arrives before the button is disabled.
    if (running.current) return;
    running.current = true;
    setAsking(true);
    setError(null);
    try {
      const res = await fetch('/api/regulatory/explain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: change.id }),
      });
      const json = (await res.json()) as { answer?: ChatAnswer; status?: ChatStatus; error?: string };
      if (json.status) setStatus(json.status.api);
      if (res.ok && json.answer) setAnswer(json.answer);
      else setError(json.error ?? 'The question could not be answered');
    } catch {
      setError('The question could not be answered');
    } finally {
      running.current = false;
      setAsking(false);
      void chat.refresh();
    }
  };

  const history = change.changed;

  return (
    <>
      <div className={`${BOX} text-[11px] text-[#cfd9e6]`}>
        <div className={LABEL}>{t('LEGAL CHANGE')}</div>
        <div>
          {known(change.priority)} · {known(change.type)} · {change.jurisdictions.map(known).join(', ')}
          {change.lang === 'fr' ? ' · FR' : ''}
        </div>
        <div>{t('Date:')}{' '}{change.published_at.slice(0, 10)}</div>
        {change.deadline && (
          <div>
            {t('Deadline:')}{' '}{change.deadline}
            {change.next_deadline ? '' : ` ${t('(past)')}`}
          </div>
        )}
        {change.stage_unknown && (
          <div>{t('The source does not state the stage. Last activity:')}{' '}{change.published_at.slice(0, 10)}.</div>
        )}
        {history && <div className="text-[#ff9900]">{t('CHANGED')}{' '}{history.at.slice(0, 10)}</div>}
        {history?.type && (
          <div>
            {t('Type:')}{' '}{known(history.type.from)} → {known(history.type.to)}
          </div>
        )}
        {history?.deadline && (
          <div>
            {t('Deadline:')}{' '}{history.deadline.from ?? t('none')} → {history.deadline.to ?? t('none')}
          </div>
        )}
      </div>

      {rule && (
        <div className={`${BOX} text-[11px] text-[#cfd9e6]`}>
          <div className={LABEL}>
            {t('RULE')}{' '}{rule.code}: {known(rule.status)}
          </div>
          <div lang={en}>{rule.name}</div>
          {rule.facts.map((fact) => (
            <div key={fact} lang={en}>{fact}</div>
          ))}
          <div className="text-[10px] text-[#7d8b9d]">
            {rule.source.name}
            {rule.secondary ? ` ${t('(secondary source)')}` : ''}{t(', checked')}{' '}{rule.checked}
          </div>
        </div>
      )}

      <div className={BOX}>
        <p className="text-[11px] text-[#7d8b9d]">
          {t('Sends this change, the matching rule and the sector to Anthropic. This costs money.')}
        </p>
        <button
          type="button"
          onClick={ask}
          disabled={asking || status?.state !== 'ACTIVE'}
          className="terminal-btn terminal-btn-accent px-3 py-1.5 font-bold disabled:opacity-40"
        >
          {asking ? t('ASKING CLAUDE...') : t('EXPLAIN WITH CLAUDE')}
        </button>
        {status?.reason && <p className="text-[11px] text-[#ff6b63]">{say(status.reason)}</p>}
        {error && error !== status?.reason && <p className="text-[11px] text-[#ff6b63]">{say(error)}</p>}
        {answer && (
          <>
            <p className="font-prose text-[13px] text-[#dce4ee] whitespace-pre-wrap" lang={en}>{answer.text}</p>
            <p className="text-[10px] text-[#7d8b9d]">
              {t('COST: ${n}', { n: num(answer.cost_usd ?? 0, 4) })}
              {answer.incomplete ? ` · ${known(answer.incomplete)}` : ''}
            </p>
          </>
        )}
      </div>
    </>
  );
}
