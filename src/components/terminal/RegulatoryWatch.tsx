'use client';

import React, { useState } from 'react';
import { JURISDICTIONS, type Jurisdiction, type RegulatoryView, type ViewChange } from '@/lib/regulatory';
import type { RegulatoryRule } from '@/lib/config/sector-schema';
import type { RegulatorTrigger } from '@/lib/types';
import { useText } from './useText';

interface RegulatoryWatchProps {
  view: RegulatoryView;
  regulators: RegulatorTrigger[];
  renderCards: (regulators: RegulatorTrigger[]) => React.ReactNode;
  onInspectId: (id: string) => void;
}

const HEADING = 'text-[10px] uppercase tracking-widest text-[#7d8b9d]';
const BOX = 'bg-[#0d121a] border border-[#1d2634] p-2 [overflow-wrap:anywhere]';
const LINK = 'text-[#00d4ff] hover:underline';

function ChangeRow({ change, onInspectId }: Readonly<{ change: ViewChange; onInspectId: (id: string) => void }>) {
  const { t, ago, en, known } = useText();
  return (
    <div className={BOX}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-[#9aa8ba]">
        <span className="font-bold text-[#ffb020]">{known(change.priority)}</span>
        <span className="font-bold text-[#00d4ff]">{known(change.type)}</span>
        <span>{change.jurisdictions.map(known).join(' · ')}</span>
        {change.lang === 'fr' && <span className="px-1 border border-[#2d3849]">FR</span>}
        {change.changed && <span className="text-[#ff9900]">{t('CHANGED')}{' '}{change.changed.at.slice(0, 10)}</span>}
        <span>{change.source_name}</span>
        <span>{ago(change.published_at)}</span>
        {change.next_deadline && <span className="text-[#ff6b63]">{t('DEADLINE')}{' '}{change.next_deadline}</span>}
      </div>
      <button
        type="button"
        lang={change.lang === 'fr' ? undefined : en}
        onClick={() => onInspectId(change.id)}
        className="block w-full text-left text-[11px] text-[#e6edf3] hover:underline cursor-pointer mt-0.5"
      >
        {change.title}
      </button>
    </div>
  );
}

function RuleRow({ rule }: Readonly<{ rule: RegulatoryRule }>) {
  const { t, en, known, say } = useText();
  return (
    <div className={BOX}>
      <div className="flex flex-wrap items-center gap-x-2 text-[10px]">
        <span className="text-[11px] font-bold text-[#00d4ff]">{rule.code}</span>
        <span className="font-bold text-[#ffb020]">{known(rule.status)}</span>
        {rule.since && <span className="text-[#9aa8ba]">{t('since')}{' '}{rule.since}</span>}
        <span className="text-[#9aa8ba]">{known(rule.jurisdiction ?? '')}</span>
        {rule.secondary && <span className="px-1 border border-[#2d3849] text-[#9aa8ba]">{t('secondary source')}</span>}
      </div>
      <p lang={en} className="text-[11px] text-[#e6edf3]">{rule.name}</p>
      {rule.facts.map((fact) => (
        <p key={fact} lang={en} className="font-prose text-[11px] text-[#9aa8ba]">
          {fact}
        </p>
      ))}
      <div className="flex flex-wrap gap-x-2 text-[10px] text-[#6d7c90]">
        {rule.source.url ? (
          <a href={rule.source.url} target="_blank" rel="noopener noreferrer" className={LINK}>
            {rule.source.name}
          </a>
        ) : (
          <span>{say(rule.source.name)}</span>
        )}
        <span>{t('checked')}{' '}{rule.checked}</span>
        {rule.link && (
          <a href={rule.link} target="_blank" rel="noopener noreferrer" className={LINK}>
            {rule.link}
          </a>
        )}
      </div>
    </div>
  );
}

/** The feed of legal changes, above the rules. One filter applies to both. */
export function RegulatoryWatch({ view, regulators, renderCards, onInspectId }: Readonly<RegulatoryWatchProps>) {
  const { t, known } = useText();
  const [filter, setFilter] = useState<Jurisdiction | 'ALL'>('ALL');
  const of = <T,>(list: T[], places: (entry: T) => Array<Jurisdiction | undefined>) =>
    filter === 'ALL' ? list : list.filter((entry) => places(entry).includes(filter));

  const changes = of(view.changes, (c) => c.jurisdictions);
  const rules = of(view.rules, (r) => [r.jurisdiction]);
  const pending = of(view.pending, (r) => [r.jurisdiction]);
  const cards = of(regulators, (r) => [view.card_jurisdictions[r.code]]);

  return (
    <div className="space-y-1.5">
      {view.failing > 0 && (
        <p className="text-[11px] text-[#ff6b63]">
          {t(
            view.failing === 1
              ? '{n} regulatory source is failing. See FEEDS.'
              : '{n} regulatory sources are failing. See FEEDS.',
            { n: view.failing }
          )}
        </p>
      )}

      <div className="flex flex-wrap gap-1">
        {(['ALL', ...JURISDICTIONS] as const).map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={filter === id}
            onClick={() => setFilter(id)}
            className={`px-1.5 py-0.5 text-[10px] cursor-pointer ${
              filter === id ? 'bg-[var(--accent)] text-black font-bold' : 'bg-[#101620] text-[#8b9bb0]'
            }`}
          >
            {known(id)} {id === 'ALL' ? view.changes.length : view.changes.filter((c) => c.jurisdictions.includes(id)).length}
          </button>
        ))}
      </div>

      <div className={HEADING}>{t('CHANGES (90 DAYS)')}</div>
      {changes.length === 0 && (
        <p className="text-[11px] text-[#6d7c90]">
          {view.synced ? t('No stored change to show.') : t('No change is stored yet. Press F8 SYNC.')}
        </p>
      )}
      {changes.map((c) => (
        <ChangeRow key={c.id} change={c} onInspectId={onInspectId} />
      ))}

      <div className={HEADING}>{t('RULES')}</div>
      {rules.map((r) => (
        <RuleRow key={r.code} rule={r} />
      ))}

      {pending.length > 0 && <div className={HEADING}>{t('PENDING (NOT IN FORCE)')}</div>}
      {pending.map((r) => (
        <RuleRow key={r.code} rule={r} />
      ))}

      {cards.length > 0 && <div className={HEADING}>{t('REGULATIONS AND MATCHED THREATS')}</div>}
      {renderCards(cards)}
    </div>
  );
}
