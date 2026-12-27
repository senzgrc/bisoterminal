'use client';

import React from 'react';
import { TriangleAlert } from 'lucide-react';
import type { TerminalHealth } from '@/lib/types';
import { useText } from './useText';

/** One button that says what stopped working. Shows nothing while everything works. */
export function HealthAlert({ health, onOpen }: Readonly<{ health?: TerminalHealth; onOpen: () => void }>) {
  const { t, age } = useText();
  if (!health) return null;
  const { sync_stopped_since: since, stopped_feeds: feeds, backup } = health;
  const problems = [
    // Without a sync every feed is old, so counting them would say nothing.
    since
      ? t('SYNC STOPPED {age}', { age: age(since) })
      : feeds.length > 0 && t(feeds.length === 1 ? '{n} FEED STOPPED' : '{n} FEEDS STOPPED', { n: feeds.length }),
    backup?.failing && t('BACKUP FAILING'),
  ].filter(Boolean);
  if (problems.length === 0) return null;

  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex items-center gap-1.5 px-2 py-0.5 border border-[#ff3b30] text-[#ff6b63] text-[11px] font-bold cursor-pointer hover:bg-[#ff3b30]/15"
      title={since || feeds.length === 0 ? t('Open FEEDS') : t('Open FEEDS. Stopped: {list}', { list: feeds.join(', ') })}
      suppressHydrationWarning
    >
      <TriangleAlert className="w-3.5 h-3.5 shrink-0" />
      {problems.join(' · ')}
    </button>
  );
}
