export const LANDSCAPE_SEVERITIES = ['Critical', 'High', 'Medium', 'Low', 'Unknown'] as const;
export type LandscapeSeverity = (typeof LANDSCAPE_SEVERITIES)[number];

export const LANDSCAPE_CATEGORIES = ['OS', 'Application', 'Hardware', 'Unknown'] as const;
export type LandscapeCategory = (typeof LANDSCAPE_CATEGORIES)[number];

export interface LandscapeSeverityCounts {
  Critical: number;
  High: number;
  Medium: number;
  Low: number;
  Unknown: number;
}

export interface LandscapeCategorySlice {
  total: number;
  critical: number;
  kev: number;
  severity: LandscapeSeverityCounts;
  kevSeverity: LandscapeSeverityCounts;
}

export interface LandscapeInsights {
  causes: Record<string, number[]>;
  causeKnown: number[];
  impactKnown: number[];
  impacts: {
    confidentiality: number[];
    integrity: number[];
    availability: number[];
  };
  remoteUnauthenticated: number[];
  reachKnown: number[];
}

export interface LandscapeYearSlice {
  total: number;
  critical: number;
  kev: number;
  severity: LandscapeSeverityCounts;
  kevSeverity: LandscapeSeverityCounts;
  categories: Record<string, LandscapeCategorySlice>;
  insights?: LandscapeInsights;
}

export interface LandscapeYearEntry extends LandscapeYearSlice {
  year: number;
  through?: LandscapeYearSlice;
}

export interface LandscapeSnapshot {
  schema_version: 1;
  fetched_at: string;
  generated_at: string;
  coverage: {
    start: string;
    end: string;
    nvd_last_sync: string;
    kev_last_sync: string;
  };
  comparison_window: {
    partial_year: number;
    end_month_day: string;
    end_time: string;
  } | null;
  total_cves: number;
  catalog_kev: number;
  kev_additions?: {
    years: Record<string, number>;
    through: Record<string, number>;
  };
  weakness_labels: Record<string, string>;
  years: LandscapeYearEntry[];
  monthly: {
    all: Record<string, number[]>;
    categories: Record<string, Record<string, number[]>>;
    publishers: Record<string, Record<string, number[]>>;
  };
}

export type LandscapeMetric = 'all' | 'crit' | 'kev';
export type MonthlyScope = 'all' | 'publisher' | 'category';

export interface LandscapeKpi {
  id: 'unique' | 'critical' | 'kev' | 'catalog';
  label: string;
  value: number;
  comparison: number | null;
  delta_pct: number | null;
  foot: string;
}

export interface LandscapeSignal {
  id: 'kev_share' | 'remote_unauth' | 'top_cwe' | 'top_impact';
  label: string;
  value: string;
  note: string;
}

export interface YearTrendSeries {
  id: string;
  label: string;
  values: number[];
}

export interface PairedComparisonRow {
  id: string;
  label: string;
  current: number;
  comparison: number;
  delta_pct: number | null;
  share_pct: number;
}

export interface LandscapeViewModel {
  years: number[];
  year: number;
  comparison: number;
  matched_period: boolean;
  period_note: string;
  kpis: LandscapeKpi[];
  signals: LandscapeSignal[];
  year_trend: {
    years: number[];
    series: YearTrendSeries[];
  };
  category_trend: {
    years: number[];
    metric: LandscapeMetric;
    series: YearTrendSeries[];
  };
  severity_comparison: PairedComparisonRow[];
  category_comparison: PairedComparisonRow[];
}

export interface MonthlyBreakdownMonth {
  /** 1 to 12 */
  month: number;
  current_total: number;
  comparison_total: number;
  current_by_severity: Record<LandscapeSeverity, number>;
  comparison_by_severity: Record<LandscapeSeverity, number>;
  delta_pct: number | null;
  is_partial: boolean;
  is_future: boolean;
}

export interface LinearTrendline {
  slope: number;
  intercept: number;
  from_index: number;
  to_index: number;
  points: Array<{ month: number; value: number }>;
}

export interface MonthlyLandscapeModel {
  year: number;
  comparison: number;
  scope: MonthlyScope;
  subject_label: string;
  months: MonthlyBreakdownMonth[];
  current_total: number;
  comparison_total: number;
  partial_month: number | null;
  trendline: LinearTrendline | null;
}

export interface SectorPublisherSummary {
  publisher: string;
  label: string;
  current: number;
  comparison: number;
  delta_pct: number | null;
}

export interface SectorOverlayModel {
  matched_count: number;
  total_current: number;
  total_comparison: number;
  delta_pct: number | null;
  /** The months that both years count, for example `JAN–NOV`; empty for full years. */
  months_label: string;
  publishers: SectorPublisherSummary[];
}

export interface LandscapeApiResponse {
  available: boolean;
  status: 'ready' | 'loading' | 'unavailable';
  snapshot: LandscapeSnapshot | null;
  sector_publishers: string[];
  sector_code: string;
  sector_name: string;
  stale: boolean;
  last_error_at: string | null;
}

const IMPACT_LABELS: Record<'confidentiality' | 'integrity' | 'availability', string> = {
  confidentiality: 'Confidentiality',
  integrity: 'Integrity',
  availability: 'Availability',
};

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function pctChange(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

export function pctShare(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.round((part / total) * 1000) / 10;
}

const OLD_AFTER_DAYS = 7;

/** The age of the data in days once it is worth a remark, otherwise null. `fetched_at` says only when it was asked. */
export function landscapeAgeDays(snapshot: LandscapeSnapshot, nowMs: number): number | null {
  const days = (nowMs - Date.parse(snapshot.generated_at)) / 86_400_000;
  return days > OLD_AFTER_DAYS ? Math.floor(days) : null;
}

export function formatPublisherLabel(name: string): string {
  return name.replaceAll('_', ' ').trim();
}

export function isMatchedPeriod(snapshot: LandscapeSnapshot, year: number, comparison: number): boolean {
  const partial = snapshot.comparison_window?.partial_year;
  if (!partial) return false;
  return year === partial || comparison === partial;
}

export function selectYearSlice(entry: LandscapeYearEntry | undefined, matched: boolean): LandscapeYearSlice | null {
  if (!entry) return null;
  if (matched && entry.through) return entry.through;
  return entry;
}

function sumSeverityMap(
  map: LandscapeSeverityCounts | undefined,
  severities: ReadonlySet<LandscapeSeverity>
): number {
  if (!map) return 0;
  let total = 0;
  for (const sev of LANDSCAPE_SEVERITIES) {
    if (severities.has(sev)) total += map[sev] ?? 0;
  }
  return total;
}

export function countSlice(
  slice: { severity?: LandscapeSeverityCounts; kevSeverity?: LandscapeSeverityCounts } | null | undefined,
  severities: ReadonlySet<LandscapeSeverity>,
  metric: LandscapeMetric = 'all'
): number {
  if (!slice) return 0;
  if (metric === 'crit') {
    return severities.has('Critical') ? (slice.severity?.Critical ?? 0) : 0;
  }
  if (metric === 'kev') {
    return sumSeverityMap(slice.kevSeverity, severities);
  }
  return sumSeverityMap(slice.severity, severities);
}

/** Sums a 10-bin insight array for the active severity set & metric. */
export function sumInsightBins(
  bins: number[] | undefined,
  severities: ReadonlySet<LandscapeSeverity>,
  metric: LandscapeMetric = 'all'
): number {
  if (!Array.isArray(bins) || bins.length < 10) return 0;
  if (metric === 'crit') {
    return severities.has('Critical') ? (bins[0] ?? 0) : 0;
  }
  const offset = metric === 'kev' ? 5 : 0;
  let sum = 0;
  for (let i = 0; i < LANDSCAPE_SEVERITIES.length; i++) {
    if (severities.has(LANDSCAPE_SEVERITIES[i])) {
      sum += bins[i + offset] ?? 0;
    }
  }
  return sum;
}

function formatMonthDay(mmdd: string): string {
  const m = Number(mmdd.slice(0, 2));
  const d = Number(mmdd.slice(3, 5));
  if (!Number.isFinite(m) || m < 1 || m > 12 || !Number.isFinite(d) || d < 1 || d > 31) return mmdd;
  return `${MONTH_SHORT[m - 1]} ${d}`;
}

export function computeLandscapeView(
  snapshot: LandscapeSnapshot,
  options: {
    year: number;
    comparison: number;
    severities: ReadonlySet<LandscapeSeverity>;
    catTrendMetric?: LandscapeMetric;
  }
): LandscapeViewModel {
  const years = snapshot.years.map((y) => y.year).sort((a, b) => a - b);
  const byYear = new Map<number, LandscapeYearEntry>(snapshot.years.map((y) => [y.year, y]));
  const year = byYear.has(options.year) ? options.year : years.at(-1)!;
  const fallbackComp = years.length >= 2 ? years.at(-2)! : year;
  const comparison = byYear.has(options.comparison) ? options.comparison : fallbackComp;
  const severities =
    options.severities.size > 0 ? options.severities : new Set<LandscapeSeverity>(LANDSCAPE_SEVERITIES);
  const catTrendMetric = options.catTrendMetric ?? 'all';

  const matched = isMatchedPeriod(snapshot, year, comparison);
  const endMd = snapshot.comparison_window?.end_month_day;
  const period_note =
    matched && endMd
      ? `MATCHED YTD WINDOW: JAN 1 – ${formatMonthDay(endMd).toUpperCase()} (${year} VS ${comparison})`
      : `FULL PUBLICATION YEAR COMPARISON (${year} VS ${comparison})`;

  const currSlice = selectYearSlice(byYear.get(year), matched);
  const prevSlice = selectYearSlice(byYear.get(comparison), matched);

  const currAll = countSlice(currSlice, severities, 'all');
  const prevAll = countSlice(prevSlice, severities, 'all');
  const currCrit = countSlice(currSlice, severities, 'crit');
  const prevCrit = countSlice(prevSlice, severities, 'crit');
  const currKev = countSlice(currSlice, severities, 'kev');
  const prevKev = countSlice(prevSlice, severities, 'kev');

  const kpis: LandscapeKpi[] = [
    {
      id: 'unique',
      label: 'UNIQUE CVES PUBLISHED',
      value: currAll,
      comparison: prevAll,
      delta_pct: pctChange(currAll, prevAll),
      foot: `VS ${comparison}: ${prevAll.toLocaleString('en-US')}`,
    },
    {
      id: 'critical',
      label: 'CRITICAL CVES',
      value: currCrit,
      comparison: prevCrit,
      delta_pct: pctChange(currCrit, prevCrit),
      foot: `VS ${comparison}: ${prevCrit.toLocaleString('en-US')}`,
    },
    {
      id: 'kev',
      label: 'CVES IN CISA KEV',
      value: currKev,
      comparison: prevKev,
      delta_pct: pctChange(currKev, prevKev),
      foot: `VS ${comparison}: ${prevKev.toLocaleString('en-US')}`,
    },
    {
      id: 'catalog',
      label: 'FULL KEV CATALOG',
      value: snapshot.catalog_kev,
      comparison: null,
      delta_pct: null,
      foot: 'ALL PUBLICATION YEARS · UNFILTERED',
    },
  ];

  // Signals
  const insights = currSlice?.insights;
  const kevSharePct = pctShare(currKev, currAll);
  const remoteCount = sumInsightBins(insights?.remoteUnauthenticated, severities, 'all');
  const reachKnown = sumInsightBins(insights?.reachKnown, severities, 'all');

  const topCwe = Object.entries(insights?.causes ?? {})
    .map(([id, bins]) => ({
      id,
      name: snapshot.weakness_labels[id] ?? id,
      count: sumInsightBins(bins, severities, 'all'),
    }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))[0];

  const impactKnown = sumInsightBins(insights?.impactKnown, severities, 'all');
  const topImpact = (['confidentiality', 'integrity', 'availability'] as const)
    .map((key) => ({
      key,
      label: IMPACT_LABELS[key],
      count: sumInsightBins(insights?.impacts[key], severities, 'all'),
    }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count)[0];

  const signals: LandscapeSignal[] = [
    {
      id: 'kev_share',
      label: 'KNOWN EXPLOITATION',
      value: `${kevSharePct.toFixed(1)}%`,
      note: `${currKev.toLocaleString('en-US')} OF ${currAll.toLocaleString('en-US')} SELECTED CVES IN KEV`,
    },
    {
      id: 'remote_unauth',
      label: 'NETWORK · NO PRIVILEGES',
      value: remoteCount.toLocaleString('en-US'),
      note: `${reachKnown.toLocaleString('en-US')} OF ${currAll.toLocaleString('en-US')} CVES ASSESSED FOR REACH`,
    },
    {
      id: 'top_cwe',
      label: 'LEADING WEAKNESS (CWE)',
      value: topCwe ? topCwe.id : '—',
      note: topCwe
        ? `${topCwe.name} · ${topCwe.count.toLocaleString('en-US')} (${pctShare(topCwe.count, currAll).toFixed(1)}%)`
        : 'NO CWE DATA FOR SELECTION',
    },
    {
      id: 'top_impact',
      label: 'LEADING POTENTIAL IMPACT',
      value: topImpact ? topImpact.label.toUpperCase() : '—',
      note: topImpact
        ? `${topImpact.count.toLocaleString('en-US')} (${pctShare(topImpact.count, currAll).toFixed(1)}%) · ${pctShare(impactKnown, currAll).toFixed(1)}% ASSESSED`
        : 'NO IMPACT VECTOR DATA',
    },
  ];

  // Multi-year trajectory (2020..2026)
  const sliceOf = (y: number) => selectYearSlice(byYear.get(y), matched);
  const year_trend = {
    years,
    series: [
      { id: 'all', label: 'ALL CVES', values: years.map((y) => countSlice(sliceOf(y), severities, 'all')) },
      { id: 'crit', label: 'CRITICAL', values: years.map((y) => countSlice(sliceOf(y), severities, 'crit')) },
      { id: 'kev', label: 'CISA KEV', values: years.map((y) => countSlice(sliceOf(y), severities, 'kev')) },
    ],
  };

  // Multi-year category trajectory
  const category_trend = {
    years,
    metric: catTrendMetric,
    series: LANDSCAPE_CATEGORIES.map((cat) => ({
      id: cat,
      label: cat.toUpperCase(),
      values: years.map((y) => countSlice(sliceOf(y)?.categories?.[cat], severities, catTrendMetric)),
    })),
  };

  // By Severity paired bars
  const severity_comparison: PairedComparisonRow[] = LANDSCAPE_SEVERITIES.filter((s) => severities.has(s)).map(
    (sev) => {
      const curr = currSlice?.severity?.[sev] ?? 0;
      const prev = prevSlice?.severity?.[sev] ?? 0;
      return {
        id: sev,
        label: sev.toUpperCase(),
        current: curr,
        comparison: prev,
        delta_pct: pctChange(curr, prev),
        share_pct: pctShare(curr, currAll),
      };
    }
  );

  // By Product Category paired bars
  const category_comparison: PairedComparisonRow[] = LANDSCAPE_CATEGORIES.map((cat) => {
    const curr = countSlice(currSlice?.categories?.[cat], severities, 'all');
    const prev = countSlice(prevSlice?.categories?.[cat], severities, 'all');
    return {
      id: cat,
      label: cat.toUpperCase(),
      current: curr,
      comparison: prev,
      delta_pct: pctChange(curr, prev),
      share_pct: pctShare(curr, currAll),
    };
  }).sort((a, b) => b.current - a.current || a.id.localeCompare(b.id));

  return {
    years,
    year,
    comparison,
    matched_period: matched,
    period_note,
    kpis,
    signals,
    year_trend,
    category_trend,
    severity_comparison,
    category_comparison,
  };
}

/** Ordinary least-squares regression over (monthIndex, count) pairs. */
export function computeLinearTrendline(
  completePoints: Array<{ index: number; value: number }>
): LinearTrendline | null {
  if (completePoints.length < 2) return null;
  const n = completePoints.length;
  let sumX = 0;
  let sumY = 0;
  for (const p of completePoints) {
    sumX += p.index;
    sumY += p.value;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let num = 0;
  let den = 0;
  for (const p of completePoints) {
    const dx = p.index - meanX;
    num += dx * (p.value - meanY);
    den += dx * dx;
  }
  if (den === 0) return null;
  const slope = Math.round((num / den) * 10) / 10;
  const intercept = meanY - (num / den) * meanX;
  const from_index = completePoints[0].index;
  const to_index = completePoints[n - 1].index;
  const points = completePoints.map((p) => ({
    month: p.index + 1,
    value: Math.max(0, Math.round((intercept + (num / den) * p.index) * 10) / 10),
  }));
  return { slope, intercept, from_index, to_index, points };
}

function yearCoverageMonths(year: number, coverageEnd: string): { covered: number; partialIndex: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(coverageEnd);
  if (!match) return { covered: 12, partialIndex: -1 };
  const endYear = Number(match[1]);
  const endMonth = Number(match[2]);
  const endDay = Number(match[3]);
  if (endMonth < 1 || endMonth > 12) return { covered: 12, partialIndex: -1 };
  if (year < endYear) return { covered: 12, partialIndex: -1 };
  if (year > endYear) return { covered: 0, partialIndex: -1 };
  const daysInEndMonth = new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate();
  // On the last day the month is complete only in its last hour. A date without a time counts as the whole day.
  const endHour = Number(/T(\d{2})/.exec(coverageEnd)?.[1] ?? 23);
  const isPartial = endDay < daysInEndMonth || endHour < 23;
  return {
    covered: endMonth,
    partialIndex: isPartial ? endMonth - 1 : -1,
  };
}

/** How many months are complete in both years, counted from January. */
function completeMonths(snapshot: LandscapeSnapshot, years: number[]): number {
  return Math.min(
    ...years.map((y) => {
      const { covered, partialIndex } = yearCoverageMonths(y, snapshot.coverage.end);
      return partialIndex >= 0 ? partialIndex : covered;
    })
  );
}

function emptySeverityCounts(): Record<LandscapeSeverity, number> {
  return { Critical: 0, High: 0, Medium: 0, Low: 0, Unknown: 0 };
}

function decodeMonthlySeries(
  arr: number[] | undefined,
  severities: ReadonlySet<LandscapeSeverity>
): Array<{ total: number; bySev: Record<LandscapeSeverity, number> }> {
  const out: Array<{ total: number; bySev: Record<LandscapeSeverity, number> }> = [];
  for (let m = 0; m < 12; m++) {
    const bySev = emptySeverityCounts();
    let total = 0;
    if (arr?.length === 60) {
      for (let s = 0; s < LANDSCAPE_SEVERITIES.length; s++) {
        const sev = LANDSCAPE_SEVERITIES[s];
        if (!severities.has(sev)) continue;
        const val = arr[m * 5 + s] ?? 0;
        bySev[sev] = val;
        total += val;
      }
    }
    out.push({ total, bySev });
  }
  return out;
}

export function computeMonthlyLandscape(
  snapshot: LandscapeSnapshot,
  options: {
    year: number;
    comparison: number;
    severities: ReadonlySet<LandscapeSeverity>;
    scope: MonthlyScope;
    subject?: string;
  }
): MonthlyLandscapeModel {
  const severities =
    options.severities.size > 0 ? options.severities : new Set<LandscapeSeverity>(LANDSCAPE_SEVERITIES);

  let sourceMap: Record<string, number[]> = snapshot.monthly.all;
  let subject_label = 'ALL CVES';

  if (options.scope === 'category') {
    const cat = (options.subject && snapshot.monthly.categories[options.subject]
      ? options.subject
      : LANDSCAPE_CATEGORIES[0]) as LandscapeCategory;
    sourceMap = snapshot.monthly.categories[cat] ?? {};
    subject_label = cat.toUpperCase();
  } else if (options.scope === 'publisher') {
    const pubKeys = Object.keys(snapshot.monthly.publishers);
    const chosen =
      options.subject && snapshot.monthly.publishers[options.subject]
        ? options.subject
        : (pubKeys[0] ?? '');
    sourceMap = chosen ? (snapshot.monthly.publishers[chosen] ?? {}) : {};
    subject_label = chosen ? formatPublisherLabel(chosen).toUpperCase() : 'PUBLISHER';
  }

  const currDecoded = decodeMonthlySeries(sourceMap[String(options.year)], severities);
  const prevDecoded = decodeMonthlySeries(sourceMap[String(options.comparison)], severities);
  const currCov = yearCoverageMonths(options.year, snapshot.coverage.end);
  const complete = completeMonths(snapshot, [options.year, options.comparison]);

  const months: MonthlyBreakdownMonth[] = [];
  const completePoints: Array<{ index: number; value: number }> = [];
  let current_total = 0;
  let comparison_total = 0;

  for (let i = 0; i < 12; i++) {
    const is_future = i >= currCov.covered;
    const is_partial = i === currCov.partialIndex;
    const c = is_future ? { total: 0, bySev: emptySeverityCounts() } : currDecoded[i];
    const p = prevDecoded[i];
    current_total += c.total;
    comparison_total += p.total;
    if (!is_future && !is_partial) {
      completePoints.push({ index: i, value: c.total });
    }
    months.push({
      month: i + 1,
      current_total: c.total,
      comparison_total: p.total,
      current_by_severity: c.bySev,
      comparison_by_severity: p.bySev,
      // A part of a month against a whole one would look like a large drop.
      delta_pct: i < complete ? pctChange(c.total, p.total) : null,
      is_partial,
      is_future,
    });
  }

  return {
    year: options.year,
    comparison: options.comparison,
    scope: options.scope,
    subject_label,
    months,
    current_total,
    comparison_total,
    partial_month: currCov.partialIndex >= 0 ? currCov.partialIndex + 1 : null,
    trendline: computeLinearTrendline(completePoints),
  };
}

function normalizeToken(raw: string): string {
  return raw
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Intersects the public publishers with the active sector's tracked vendors.
 * Returns ONLY matched public publisher identifiers (never unmatched private entries).
 */
export function matchSectorPublishers(snapshot: LandscapeSnapshot, sectorVendors: string[]): string[] {
  const vendorNorms = sectorVendors
    .map(normalizeToken)
    .filter((v) => v.length >= 2);
  if (vendorNorms.length === 0) return [];

  const matched: string[] = [];
  for (const pub of Object.keys(snapshot.monthly.publishers)) {
    const pubNorm = normalizeToken(pub);
    if (pubNorm.length < 2) continue;
    const isMatch = vendorNorms.some((v) => {
      if (v === pubNorm) return true;
      // Match whole-word containment for multi-word vendor labels (e.g. "palo alto networks" <-> "paloaltonetworks" or "palo alto")
      const vCompact = v.replaceAll(' ', '');
      const pubCompact = pubNorm.replaceAll(' ', '');
      if (vCompact === pubCompact) return true;
      if (pubNorm.length >= 4 && (` ${v} `.includes(` ${pubNorm} `) || ` ${pubNorm} `.includes(` ${v} `))) {
        return true;
      }
      return false;
    });
    if (isMatch) matched.push(pub);
  }
  return matched;
}

function sumPublisherYear(
  snapshot: LandscapeSnapshot,
  publisher: string,
  year: number,
  severities: ReadonlySet<LandscapeSeverity>,
  months: number
): number {
  const arr = snapshot.monthly.publishers[publisher]?.[String(year)];
  if (arr?.length !== 60) return 0;
  let total = 0;
  for (let m = 0; m < months; m++) {
    for (let s = 0; s < LANDSCAPE_SEVERITIES.length; s++) {
      if (severities.has(LANDSCAPE_SEVERITIES[s])) {
        total += arr[m * 5 + s] ?? 0;
      }
    }
  }
  return total;
}

export function computeSectorOverlay(
  snapshot: LandscapeSnapshot,
  matchedPublishers: string[],
  options: {
    year: number;
    comparison: number;
    severities: ReadonlySet<LandscapeSeverity>;
  }
): SectorOverlayModel {
  const severities =
    options.severities.size > 0 ? options.severities : new Set<LandscapeSeverity>(LANDSCAPE_SEVERITIES);

  const unique = Array.from(new Set(matchedPublishers)).filter(
    (p) => snapshot.monthly.publishers[p] !== undefined
  );

  const complete = completeMonths(snapshot, [options.year, options.comparison]);
  // In the first weeks of January there is no complete month: January is shown, without a percentage.
  const months = Math.max(1, complete);
  const delta = (current: number, comparison: number) => (complete > 0 ? pctChange(current, comparison) : null);
  const last = MONTH_SHORT[months - 1].toUpperCase();
  const months_label = complete >= 12 ? '' : complete === 0 ? 'JAN, NOT COMPLETE' : complete === 1 ? 'JAN' : `JAN–${last}`;

  const summaries: SectorPublisherSummary[] = unique
    .map((publisher) => {
      const current = sumPublisherYear(snapshot, publisher, options.year, severities, months);
      const comparison = sumPublisherYear(snapshot, publisher, options.comparison, severities, months);
      return {
        publisher,
        label: formatPublisherLabel(publisher).toUpperCase(),
        current,
        comparison,
        delta_pct: delta(current, comparison),
      };
    })
    .sort((a, b) => b.current - a.current || b.comparison - a.comparison || a.publisher.localeCompare(b.publisher));

  const total_current = summaries.reduce((acc, s) => acc + s.current, 0);
  const total_comparison = summaries.reduce((acc, s) => acc + s.comparison, 0);

  return {
    matched_count: summaries.length,
    total_current,
    total_comparison,
    delta_pct: delta(total_current, total_comparison),
    months_label,
    publishers: summaries,
  };
}
