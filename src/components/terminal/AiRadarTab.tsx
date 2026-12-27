'use client';

import React from 'react';
import type { DashboardPayload } from '@/lib/types';
import { useText } from './useText';

interface AiRadarTabProps {
  radar: DashboardPayload['ai_radar'];
  onInspectId: (id: string) => void;
}

export function AiRadarTab({ radar, onInspectId }: Readonly<AiRadarTabProps>) {
  const { t, age, en, say } = useText();
  if (!radar) {
    return <div className="text-xs text-[#6d7c90] py-2">{t('AI topics are not set up for this sector.')}</div>;
  }

  return (
    <div className="space-y-2.5">
      {radar.groups.map((group) => (
        <div key={group.id}>
          <div className="pb-1 border-b border-[#19212d] text-[10px] font-bold text-[var(--accent)] tracking-wider">
            {say(group.label)}
          </div>
          {group.recommended && (
            <div className="bg-[#0d121a] border border-[#1d2634] p-2 mt-1">
              <p className="font-prose text-[11px] text-[#e6edf3]" lang={en}>{group.recommended.action}</p>
              <p className="text-[10px] text-[#7d8b9d] mt-0.5">{t('OWNER:')}{' '}<span lang={en}>{group.recommended.owner}</span></p>
            </div>
          )}
          {group.items.length === 0 ? (
            <div className="text-[11px] text-[#6d7c90] py-1">{t('No items for this topic.')}</div>
          ) : (
            group.items.map((item) => (
              <div key={item.id} className="flex items-center gap-2 border-b border-[#101620] hover:bg-[#121924]">
                <button
                  type="button"
                  onClick={() => onInspectId(item.id)}
                  className="flex-1 min-w-0 text-left grid grid-cols-[1fr_96px_36px_28px] gap-2 py-1 px-1 text-[11px] items-center cursor-pointer"
                >
                  <span className="text-[#e6edf3] truncate" lang={en} title={item.title}>
                    {item.title}
                  </span>
                  <span className="text-[10px] text-[#00d4ff] truncate">{item.source_name}</span>
                  <span className="text-right text-[10px] text-[#9aa8ba]">{age(item.published_at)}</span>
                  <span className="text-right font-bold text-[#00e676]">{Math.round(item.sector_fit_score)}</span>
                </button>
                {item.url && (
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[10px] text-[#00d4ff] hover:underline shrink-0"
                  >
                    {t('ARTICLE')}
                  </a>
                )}
              </div>
            ))
          )}
        </div>
      ))}
    </div>
  );
}
