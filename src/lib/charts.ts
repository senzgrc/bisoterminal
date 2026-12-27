import { matchesTerm } from './scoring/sector-scorer';
import type { CveHistory, KevDaily, KevFacts } from './ingest/cve-history';
import type {
  CvssEpssPoint,
  CvssEpssQuadrantData,
  CveMonthRow,
  CveYearComparison,
  CveYearSeries,
  IntelItem,
  RansomwareVelocityPoint,
  TechSurfaceBucket,
  TerminalChartsData,
  TimeToExploitBucket,
} from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

function dayKeyUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function shortDayLabel(isoDay: string): string {
  return isoDay.slice(5); // MM-DD
}

function makeDayBuckets(days: number, nowMs: number): string[] {
  const safeDays = Math.max(1, Math.min(90, Math.floor(days)));
  const endDayMs = Date.UTC(
    new Date(nowMs).getUTCFullYear(),
    new Date(nowMs).getUTCMonth(),
    new Date(nowMs).getUTCDate()
  );
  const keys: string[] = [];
  for (let i = safeDays - 1; i >= 0; i--) {
    keys.push(dayKeyUtc(endDayMs - i * DAY_MS));
  }
  return keys;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Days in a month; `month` is 1 to 12. */
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function changePct(now: number | null, before: number | null): number | null {
  if (now === null || before === null || before === 0) return null;
  return Math.round(((now - before) / before) * 1000) / 10;
}

/** Puts both years side by side. `count` returns null for a month that is not fully known. */
function compareYears(
  currentMonth: number,
  thisYear: (month: number) => number | null,
  lastYearFull: (month: number) => number | null,
  lastYearSameDate: number | null
): Pick<CveYearSeries, 'months' | 'ytd' | 'loaded' | 'expected'> {
  const months: CveMonthRow[] = [];
  let loaded = 0;
  for (let month = 1; month <= 12; month++) {
    const full = lastYearFull(month);
    const current = month <= currentMonth ? thisYear(month) : null;
    const last = month === currentMonth ? lastYearSameDate : full;
    loaded += Number(full !== null) + Number(current !== null);
    months.push({
      month,
      this_year: current,
      last_year: last,
      last_year_full: full,
      change_pct: changePct(current, last),
    });
  }

  const toDate = months.slice(0, currentMonth);
  const sum = (values: Array<number | null>) => {
    const known = values.filter((v): v is number => v !== null);
    return known.length > 0 ? known.reduce((a, b) => a + b, 0) : null;
  };
  const this_year = sum(toDate.map((m) => m.this_year));
  const last_year = sum(toDate.map((m) => m.last_year));
  const incomplete = toDate.some((m) => m.this_year === null || m.last_year === null);

  return {
    months,
    ytd: {
      this_year,
      last_year,
      change_pct: incomplete ? null : changePct(this_year, last_year),
      incomplete,
    },
    loaded,
    expected: 12 + currentMonth,
  };
}

/** All published CVEs and CISA KEV additions per month, this year against last year. */
export function buildCveYearComparison(
  history: CveHistory,
  kevDaily: KevDaily | null,
  nowMs: number = Date.now()
): CveYearComparison {
  const now = new Date(nowMs);
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  const today = now.getUTCDate();
  const monthKey = (y: number, m: number) => `${y}-${pad2(m)}`;
  const sameDay = (day: number) => Math.min(day, daysInMonth(year - 1, month));
  const endOfMonth = (y: number, m: number) => Date.UTC(y, m, 1);

  // NVD totals. A past month counted before it ended is partial, so it is missing.
  const nvdCount = (y: number, m: number): number | null => {
    const entry = history.months[monthKey(y, m)];
    if (!entry) return null;
    const isCurrent = y === year && m === month;
    return isCurrent || Date.parse(entry.at) >= endOfMonth(y, m) ? entry.count : null;
  };
  const nvdDay = history.months[monthKey(year, month)]?.day;
  const sameDateKey = `${monthKey(year - 1, month)}-${pad2(sameDay(nvdDay ?? today))}`;
  const all: CveYearSeries = {
    ...compareYears(
      month,
      (m) => nvdCount(year, m),
      (m) => nvdCount(year - 1, m),
      history.same_date[sameDateKey]?.count ?? null
    ),
    through: nvdDay ? `${monthKey(year, month)}-${pad2(nvdDay)}` : null,
    updated_at: history.last_ok_at,
    failed_at:
      history.last_error_at && history.last_error_at > (history.last_ok_at ?? '')
        ? history.last_error_at
        : null,
  };

  // KEV additions, counted from the days of the catalog as it was at `kevDaily.at`.
  const kevAt = kevDaily ? Date.parse(kevDaily.at) : Number.NaN;
  const kevDay =
    kevDaily?.at.startsWith(monthKey(year, month)) ? new Date(kevAt).getUTCDate() : null;
  const kevSum = (y: number, m: number, lastDay = 31): number => {
    let total = 0;
    for (const [day, count] of Object.entries(kevDaily?.days ?? {})) {
      if (day.startsWith(monthKey(y, m)) && Number(day.slice(8)) <= lastDay) total += count;
    }
    return total;
  };
  const kevCount = (y: number, m: number): number | null => {
    if (y === year && m === month) return kevDay === null ? null : kevSum(y, m);
    return kevAt >= endOfMonth(y, m) ? kevSum(y, m) : null;
  };
  const exploited: CveYearSeries = {
    ...compareYears(
      month,
      (m) => kevCount(year, m),
      (m) => kevCount(year - 1, m),
      kevAt >= endOfMonth(year - 1, month) ? kevSum(year - 1, month, sameDay(kevDay ?? today)) : null
    ),
    through: kevDay ? `${monthKey(year, month)}-${pad2(kevDay)}` : null,
    updated_at: kevDaily?.at ?? null,
    failed_at: null,
  };

  return { year, current_month: month, all, exploited };
}

function kevFact(item: IntelItem, facts?: KevFacts | null): [string, number | null] | undefined {
  return item.is_kev ? facts?.entries[(item.cve_id ?? item.id).toUpperCase()] : undefined;
}

/**
 * CVSS (X: 0..10) vs. EPSS (Y: 0..100%) exploitation quadrant scatter.
 * Shows why prioritising by exploitation probability beats raw CVSS alone.
 */
export function buildCvssEpssScatter(
  items: IntelItem[],
  limit = 120,
  facts?: KevFacts | null
): CvssEpssQuadrantData {
  const cves = items.filter((i) => i.item_type === 'cve');
  const scored = cves
    .map((item) => ({
      ...item,
      // KEV entries are stored without a CVSS score; the NVD has it.
      cvss_score: item.cvss_score ?? kevFact(item, facts)?.[1] ?? null,
    }))
    .filter(
      (i) =>
        typeof i.cvss_score === 'number' &&
        Number.isFinite(i.cvss_score) &&
        typeof i.epss_score === 'number' &&
        Number.isFinite(i.epss_score)
    )
    .sort((a, b) => Number(b.is_kev) - Number(a.is_kev) || b.biso_priority_score - a.biso_priority_score);
  // Every KEV is shown; the limit applies to the others.
  let others = 0;
  const candidates = scored.filter((i) => i.is_kev || others++ < limit);

  const counts = { urgent: 0, stealth: 0, highCvssLowEpss: 0, low: 0 };
  const points: CvssEpssPoint[] = [];

  for (const item of candidates) {
    const cvss = Math.max(0, Math.min(10, item.cvss_score!));
    const epssPct = Math.round(Math.max(0, Math.min(1, item.epss_score!)) * 1000) / 10;
    const highEpss = epssPct >= 20 || item.is_kev;
    const highCvss = cvss >= 7.0;

    if (highEpss && highCvss) counts.urgent++;
    else if (highEpss && !highCvss) counts.stealth++;
    else if (!highEpss && highCvss) counts.highCvssLowEpss++;
    else counts.low++;

    points.push({
      id: item.id,
      title: item.title,
      cvss,
      epss: epssPct,
      isKev: item.is_kev,
      isSector: item.sector_fit_score >= 20,
      vendor: item.matched_vendors[0] || item.vendors[0] || item.source_name,
    });
  }

  return { points, counts, stored: cves.length, unscored: cves.length - scored.length };
}

/**
 * Measures days between CVE publication and CISA KEV listing to illustrate patch-window compression.
 */
export function buildTimeToExploitBuckets(
  items: IntelItem[],
  facts?: KevFacts | null
): {
  buckets: TimeToExploitBucket[];
  median_days: number | null;
  measured_count: number;
  not_measured_count: number;
} {
  const buckets: TimeToExploitBucket[] = [
    { id: 'zero_day', label: '0d / Pre-CVE', count: 0 },
    { id: 'd1_7', label: '1-7 days', count: 0 },
    { id: 'd8_30', label: '8-30 days', count: 0 },
    { id: 'd31_90', label: '31-90 days', count: 0 },
    { id: 'd91_365', label: '91-365 days', count: 0 },
    { id: 'over_1y', label: '> 1 year', count: 0 },
  ];

  const deltas: number[] = [];

  let notMeasured = 0;

  for (const item of items) {
    if (!item.is_kev) continue;
    // A KEV-sourced item carries the listing date as publication date, so only NVD dates count.
    const published =
      kevFact(item, facts)?.[0] ?? (item.source_id === 'nvd-cve' ? item.published_at : null);
    // Calendar dates, because NVD times carry no zone.
    const pubMs = Date.parse(published?.slice(0, 10) ?? '');
    const kevMs = Date.parse(item.kev_date_added?.slice(0, 10) ?? '');
    if (!Number.isFinite(pubMs) || !Number.isFinite(kevMs)) {
      notMeasured++;
      continue;
    }

    const rawDays = Math.round((kevMs - pubMs) / DAY_MS);
    const days = Math.max(0, rawDays);
    deltas.push(days);

    if (days === 0) buckets[0].count++;
    else if (days <= 7) buckets[1].count++;
    else if (days <= 30) buckets[2].count++;
    else if (days <= 90) buckets[3].count++;
    else if (days <= 365) buckets[4].count++;
    else buckets[5].count++;
  }

  deltas.sort((a, b) => a - b);
  let median_days: number | null = null;
  if (deltas.length > 0) {
    const mid = Math.floor(deltas.length / 2);
    median_days =
      deltas.length % 2 === 1 ? deltas[mid] : Math.round((deltas[mid - 1] + deltas[mid]) / 2);
  }

  return { buckets, median_days, measured_count: deltas.length, not_measured_count: notMeasured };
}

const TECH_SURFACES: Array<{ id: string; label: string; terms: string[] }> = [
  {
    id: 'network',
    label: 'Network Appliances',
    terms: ['fortinet', 'fortios', 'palo alto', 'pan-os', 'cisco', 'ivanti', 'citrix', 'netscaler', 'f5', 'big-ip', 'sonicwall', 'checkpoint', 'juniper', 'vpn', 'firewall', 'router', 'gateway', 'zscaler'],
  },
  {
    id: 'cloud_saas',
    label: 'Cloud & SaaS',
    terms: ['aws', 'azure', 'gcp', 'entra', 'okta', 'salesforce', 'snowflake', 'servicenow', 'microsoft 365', 'm365', 'kubernetes', 'docker', 'cloudflare', 'workday', 'atlassian', 'confluence', 'jira'],
  },
  {
    id: 'enterprise',
    label: 'Enterprise Apps',
    terms: ['exchange', 'sharepoint', 'active directory', 'sap', 'oracle', 'guidewire', 'duck creek', 'majesco', 'moveit', 'goanywhere', 'veeam', 'commvault', 'splunk', 'vmware', 'esxi', 'epic'],
  },
  {
    id: 'os',
    label: 'Operating Systems',
    terms: ['windows', 'linux', 'kernel', 'macos', 'ubuntu', 'debian', 'red hat', 'android', 'ios', 'apple'],
  },
  {
    id: 'browsers',
    label: 'Browsers',
    terms: ['chrome', 'chromium', 'firefox', 'safari', 'webkit', 'edge', 'v8'],
  },
  {
    id: 'dev',
    label: 'Dev Platforms',
    terms: ['github', 'gitlab', 'jenkins', 'npm', 'pypi', 'nodejs', 'python', 'golang', 'openssl', 'nginx', 'apache', 'tomcat', 'spring', 'php', 'wordpress'],
  },
  {
    id: 'ot_ics',
    label: 'OT / ICS',
    terms: ['siemens', 'rockwell', 'schneider', 'honeywell', 'scada', 'plc', 'ics', 'modbus', 'moxa', 'hikvision'],
  },
];

/** Categorizes CVEs & KEVs across ZeroDayClock-inspired technology exposure surfaces. */
// The dashboard sorts every CVE on each build, and most texts have not changed.
const MAX_REMEMBERED = 30_000;
const surfaceOf = new Map<string, string>();

function techSurfaceId(text: string): string {
  let id = surfaceOf.get(text);
  if (id === undefined) {
    id = TECH_SURFACES.find((s) => s.terms.some((t) => matchesTerm(text, t)))?.id ?? 'other';
    if (surfaceOf.size >= MAX_REMEMBERED) surfaceOf.clear();
    surfaceOf.set(text, id);
  }
  return id;
}

export function buildTechSurfaceBreakdown(items: IntelItem[]): TechSurfaceBucket[] {
  const counts = new Map<string, TechSurfaceBucket>(
    [...TECH_SURFACES, { id: 'other', label: 'Other / Misc', terms: [] }].map((s) => [
      s.id,
      { id: s.id, label: s.label, cves: 0, kevs: 0 },
    ])
  );

  for (const item of items) {
    if (item.item_type !== 'cve') continue;
    const blob = `${item.title} ${item.summary} ${item.vendors.join(' ')} ${item.products.join(' ')}`;
    const bucket = counts.get(techSurfaceId(blob))!;
    bucket.cves++;
    if (item.is_kev) bucket.kevs++;
  }

  return Array.from(counts.values())
    .filter((b) => b.cves > 0 || b.kevs > 0)
    .sort((a, b) => b.kevs - a.kevs || b.cves - a.cves);
}

/**
 * Daily ransomware & extortion velocity + top active groups.
 * Supports both ransomware-tagged items and dark_leak items cleanly.
 */
export function buildRansomwareVelocity(
  items: IntelItem[],
  days = 14,
  nowMs: number = Date.now()
): {
  series: RansomwareVelocityPoint[];
  top_groups: Array<{ name: string; count: number }>;
} {
  const keys = makeDayBuckets(days, nowMs);
  const byDay = new Map<string, RansomwareVelocityPoint>(
    keys.map((date) => [date, { date, label: shortDayLabel(date), total: 0, sector: 0 }])
  );
  const groupCounts = new Map<string, number>();

  for (const item of items) {
    const isDarkLeak = (item as { item_type: string }).item_type === 'dark_leak';
    const isRansom =
      isDarkLeak ||
      item.tags.includes('RANSOMWARE') ||
      (item.kev_ransomware_use ?? '').toLowerCase() === 'known';
    if (!isRansom) continue;

    const pubMs = Date.parse(item.published_at);
    if (Number.isFinite(pubMs)) {
      const b = byDay.get(dayKeyUtc(pubMs));
      if (b) {
        b.total++;
        if (item.sector_fit_score >= 20) b.sector++;
      }
    }

    const darkGroup = (item as { dark_group?: string | null }).dark_group;
    const groups = darkGroup ? [darkGroup] : item.matched_actors;
    for (const g of groups) {
      const clean = g.trim();
      if (!clean) continue;
      groupCounts.set(clean, (groupCounts.get(clean) ?? 0) + 1);
    }
  }

  const top_groups = Array.from(groupCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 8);

  return {
    series: keys.map((k) => byDay.get(k)!),
    top_groups,
  };
}

/** Compact 14-day daily high-signal threat velocity for the inline top-bar sparkline. */
export function buildDailySparkline(
  items: IntelItem[],
  days = 14,
  nowMs: number = Date.now()
): Array<{ date: string; count: number }> {
  const keys = makeDayBuckets(days, nowMs);
  const counts = new Map<string, number>(keys.map((k) => [k, 0]));

  for (const item of items) {
    if (item.sector_fit_score < 20 && !item.is_kev) continue;
    const pubMs = Date.parse(item.published_at);
    if (!Number.isFinite(pubMs)) continue;
    const k = dayKeyUtc(pubMs);
    if (counts.has(k)) {
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }

  return keys.map((date) => ({ date, count: counts.get(date) ?? 0 }));
}

export function buildTerminalCharts(
  items: IntelItem[],
  nowMs: number = Date.now(),
  sources?: { history: CveHistory; kevDaily: KevDaily | null; kevFacts: KevFacts | null }
): TerminalChartsData {
  return {
    sparkline_14d: buildDailySparkline(items, 14, nowMs),
    cve_year: sources && buildCveYearComparison(sources.history, sources.kevDaily, nowMs),
    kev_facts_at: sources?.kevFacts?.at ?? null,
    cvss_epss: buildCvssEpssScatter(items, 120, sources?.kevFacts),
    time_to_exploit: buildTimeToExploitBuckets(items, sources?.kevFacts),
    tech_surface: buildTechSurfaceBreakdown(items),
    ransomware_velocity: buildRansomwareVelocity(items, 14, nowMs),
  };
}
