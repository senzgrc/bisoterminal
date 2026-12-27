'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { formatClock, parseZoneChoice, ZONE_CHOICES, zoneLabel, type ZoneChoice } from './format';
import { useText } from './useText';
import { useDismiss } from './useDismiss';

const STORAGE_KEY = 'biso-clock-zone';

// Browser storage can be blocked and then throws; the choice then lasts until reload.
function readStoredZone(): ZoneChoice {
  try {
    return parseZoneChoice(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return 'UTC';
  }
}

function storeZone(zone: ZoneChoice): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, zone);
  } catch {
    // Storage blocked, see above.
  }
}

export function ZoneClock() {
  const { t } = useText();
  const [now, setNow] = useState<Date | null>(null);
  const [zone, setZone] = useState<ZoneChoice>('UTC');
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setZone(readStoredZone());
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
  }, [open]);

  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, wrapperRef, close);

  const pick = (choice: ZoneChoice) => {
    setZone(choice);
    storeZone(choice);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab') {
      // Tab continues from the trigger.
      triggerRef.current?.focus();
      setOpen(false);
      return;
    }
    const options = Array.from(e.currentTarget.querySelectorAll('button'));
    const current = options.indexOf(document.activeElement as HTMLButtonElement);
    const next = {
      ArrowDown: (current + 1) % options.length,
      ArrowUp: (current - 1 + options.length) % options.length,
      Home: 0,
      End: options.length - 1,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    options[next].focus();
  };

  return (
    <div ref={wrapperRef} className="sm:relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('Choose clock timezone')}
        className="px-2 py-0.5 bg-[#0d121a] border border-[#1e2633] text-[#ff9900] font-semibold cursor-pointer"
      >
        {now ? formatClock(now, zone) : '--:--:-- UTC'}
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={t('Clock timezone')}
          onKeyDown={onMenuKeyDown}
          className="absolute top-full right-0 z-40 min-w-[180px] max-w-[calc(100vw-1.5rem)] max-h-[70vh] overflow-y-auto bg-[#0d121a] border border-[#2d3849] py-1"
        >
          {ZONE_CHOICES.map((choice) => (
            <button
              key={choice}
              type="button"
              role="menuitemradio"
              aria-checked={choice === zone}
              tabIndex={-1}
              onClick={() => pick(choice)}
              className={`block w-full text-left px-2 py-1 cursor-pointer hover:bg-[#141b26] focus:bg-[#141b26] ${
                choice === zone ? 'text-[var(--accent)] font-bold' : 'text-[#c9d4e0]'
              }`}
            >
              <span className="inline-block w-4">{choice === zone ? '●' : ''}</span>
              {zoneLabel(choice)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
