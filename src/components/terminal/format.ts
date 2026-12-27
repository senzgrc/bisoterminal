import { translate, type Lang } from '@/lib/i18n';
import type { BisoBrief, MustReadItem, Severity } from '@/lib/types';

export const ZONE_CHOICES = [
  'UTC',
  'local',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Paris',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
] as const;

export type ZoneChoice = (typeof ZONE_CHOICES)[number];

export function zoneLabel(choice: ZoneChoice): string {
  return choice.slice(choice.lastIndexOf('/') + 1).replace('_', ' ').toUpperCase();
}

export function formatClock(date: Date, choice: ZoneChoice): string {
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZone: choice === 'local' ? undefined : choice,
  }).format(date);
  return `${time} ${zoneLabel(choice)}`;
}

export function parseZoneChoice(stored: string | null): ZoneChoice {
  return ZONE_CHOICES.find((choice) => choice === stored) ?? 'UTC';
}

/** Seconds for one ticker loop at 60 px per second; 0 keeps the ticker still. */
export function tickerDurationSeconds(loopWidthPx: number): number {
  return Number.isFinite(loopWidthPx) && loopWidthPx > 0 ? loopWidthPx / 60 : 0;
}

/** Without `timeZone`: the zone of the browser or server that runs it. */
export function fmtTimeShort(iso: string | null | undefined, timeZone?: string, lang: Lang = 'en'): string {
  if (!iso) return '--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  return d.toLocaleTimeString(lang === 'fr' ? 'fr-CA' : 'en-US', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  });
}

export function fmtDateShort(iso: string | null | undefined, timeZone?: string, lang: Lang = 'en'): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  // "Dec 26", or "26 déc."
  return d.toLocaleDateString(lang === 'fr' ? 'fr-CA' : 'en-US', { month: 'short', day: '2-digit', timeZone }).toUpperCase();
}

export function fmtRelativeAge(iso: string | null | undefined, lang: Lang = 'en'): string {
  const unit = lang === 'fr' ? { s: ' s', m: ' min', h: ' h', d: ' j' } : { s: 's', m: 'm', h: 'h', d: 'd' };
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return `${diffSec}${unit.s}`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}${unit.m}`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 48) return `${diffHr}${unit.h}`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}${unit.d}`;
}

export function fmtDueCountdown(dueDate: string | null | undefined, lang: Lang = 'en'): {
  label: string;
  urgent: boolean;
  overdue: boolean;
} | null {
  if (!dueDate) return null;
  const dueMs = Date.parse(`${dueDate}T23:59:59Z`);
  if (!Number.isFinite(dueMs)) return { label: dueDate, urgent: false, overdue: false };
  const diffDays = Math.ceil((dueMs - Date.now()) / (1000 * 60 * 60 * 24));
  if (diffDays < 0) return { label: translate(lang, 'OVERDUE {n}d', { n: Math.abs(diffDays) }), urgent: true, overdue: true };
  if (diffDays === 0) return { label: translate(lang, 'DUE TODAY'), urgent: true, overdue: false };
  if (diffDays <= 7) return { label: translate(lang, 'DUE {n}d', { n: diffDays }), urgent: true, overdue: false };
  return { label: translate(lang, 'DUE {date}', { date: dueDate.slice(5) }), urgent: false, overdue: false };
}

export function severityBadgeClass(sev: Severity): string {
  switch (sev) {
    case 'CRITICAL':
      return 'bg-[#ff3b30]/20 text-[#ff5c52] border border-[#ff3b30]/60';
    case 'HIGH':
      return 'bg-[#ff9900]/20 text-[#ffb020] border border-[#ff9900]/60';
    case 'MEDIUM':
      return 'bg-[#ffd60a]/15 text-[#ffd60a] border border-[#ffd60a]/50';
    case 'LOW':
      return 'bg-[#00e676]/15 text-[#00e676] border border-[#00e676]/40';
    default:
      return 'bg-[#1e2633] text-[#9aa8ba] border border-[#2d3849]';
  }
}

export function threatLevelColor(level: 'GUARDED' | 'ELEVATED' | 'HIGH' | 'CRITICAL'): string {
  switch (level) {
    case 'CRITICAL':
      return 'text-[#ff3b30] border-[#ff3b30] bg-[#ff3b30]/15';
    case 'HIGH':
      return 'text-[#ff9900] border-[#ff9900] bg-[#ff9900]/15';
    case 'ELEVATED':
      return 'text-[#ffd60a] border-[#ffd60a] bg-[#ffd60a]/15';
    default:
      return 'text-[#00e676] border-[#00e676] bg-[#00e676]/15';
  }
}

export const MUST_READ_EMPTY = 'No must-read articles in the last 7 days.';

/** Keeps untrusted feed text on one line and shows it as plain text. */
const mdText = (s: string) =>
  s.replace(/[\s\p{Cc}]+/gu, ' ').trim().replace(/[\\`*_[\]()<>~]|&(?=#?\w+;)/g, '\\$&');

const mdUrl = (url: string) =>
  new URL(url).href
    .replace(/[()\\]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/&(?=#?\w+;)/g, '&amp;');

export function exportBriefToMarkdown(
  brief: BisoBrief,
  sectorName: string,
  mustRead: MustReadItem[]
): string {
  const lines = [
    `# BISO Daily Threat Brief — ${sectorName} (${brief.sector_code})`,
    `**Generated:** ${brief.generated_at} | **Engine:** ${brief.model_label} | **Threat Level:** ${brief.threat_level}`,
    '',
    `## ${brief.headline}`,
    '',
    brief.executive_summary,
    '',
    '## Must Read',
    ...(mustRead.length > 0
      ? mustRead.map(
          (m) =>
            `- [${mdText(m.title)}](${mdUrl(m.url)}) — ${mdText(m.source_name)}, ${new Date(m.published_at).toISOString().slice(0, 10)}: ${mdText(m.reason)}`
        )
      : [MUST_READ_EMPTY]),
    '',
    '## Priority Actions',
    ...brief.top_actions.map(
      (a) => `- **[${a.priority}]** ${a.action} *(Owner: ${a.owner} | SLA: ${a.timeline})*`
    ),
    '',
    '## Board / Executive Talking Points',
    ...brief.board_talking_points.map((b) => `- ${b}`),
  ];

  if (brief.regulatory_alerts.length > 0) {
    lines.push(
      '',
      '## Regulatory Watchpoints',
      ...brief.regulatory_alerts.map((r) => `- **${r.code}** (${r.window}): ${r.trigger}`)
    );
  }

  if (brief.watch_items.length > 0) {
    lines.push(
      '',
      '## Watchlist',
      ...brief.watch_items.map((w) => `- **${w.id}** — ${w.title}: ${w.why_it_matters}`)
    );
  }

  return lines.join('\n');
}
