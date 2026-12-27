import type { IntelItem, RawIntelItem, SectorProfile, Severity, ThreatIndex } from '../types';

export interface ScoreResult {
  severity: Severity;
  sector_fit_score: number;
  biso_priority_score: number;
  matched_vendors: string[];
  matched_regulations: string[];
  matched_actors: string[];
  matched_keywords: string[];
  tags: string[];
}

const termCache = new Map<string, { normalized: string; re: RegExp; ascii: boolean }>();
let lastHaystack = '';
let lastLowerCased = '';

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Boundary-aware case-insensitive term match so short tokens like "fis", "sap",
 * "sec", "pos", or "ot" do not falsely match substrings inside words like "phishing".
 */
export function matchesTerm(haystack: string, term: string): boolean {
  let cached = termCache.get(term);
  if (!cached) {
    const normalized = term.trim().toLowerCase();
    if (!normalized) return false;
    cached = {
      normalized,
      re: new RegExp(`(?<![a-z0-9])${escapeRegex(normalized)}(?![a-z0-9])`, 'i'),
      ascii: /^[\x20-\x7e]+$/.test(normalized),
    };
    termCache.set(term, cached);
  }
  // Skips the pattern when the term is nowhere in the text. Only for ASCII, where this is exact.
  if (cached.ascii) {
    if (haystack !== lastHaystack) {
      lastHaystack = haystack;
      lastLowerCased = haystack.toLowerCase();
    }
    if (!lastLowerCased.includes(cached.normalized)) return false;
  }
  return cached.re.test(haystack);
}

export function deriveSeverity(
  explicitSeverity: Severity | null | undefined,
  cvssScore: number | null | undefined,
  isKev: boolean | undefined
): Severity {
  if (isKev && (!cvssScore || cvssScore >= 7.0)) {
    return cvssScore && cvssScore >= 9.0 ? 'CRITICAL' : 'HIGH';
  }
  if (typeof cvssScore === 'number' && Number.isFinite(cvssScore)) {
    if (cvssScore >= 9.0) return 'CRITICAL';
    if (cvssScore >= 7.0) return 'HIGH';
    if (cvssScore >= 4.0) return 'MEDIUM';
    if (cvssScore > 0) return 'LOW';
  }
  if (explicitSeverity) return explicitSeverity;
  return 'INFO';
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

export function scoreIntelItem(
  item: Pick<
    RawIntelItem,
    | 'item_type'
    | 'title'
    | 'summary'
    | 'published_at'
    | 'cvss_score'
    | 'severity'
    | 'epss_score'
    | 'cwe_ids'
    | 'vendors'
    | 'products'
    | 'is_kev'
    | 'kev_ransomware_use'
    | 'has_dark_poc'
    | 'leak_watch_hit'
    | 'dark_group'
    | 'dark_sector'
    | 'artifacts'
  >,
  profile: SectorProfile,
  nowMs: number = Date.now()
): ScoreResult {
  const w = profile.scoring_weights;
  const vendorBlob = [...(item.vendors ?? []), ...(item.products ?? [])].join(' ');
  const darkBlob = [item.dark_group ?? '', item.dark_sector ?? ''].filter(Boolean).join(' ');
  const fullText = `${item.title} ${item.summary} ${vendorBlob} ${darkBlob}`;

  // 1. Vendor / Tech Stack matches
  const matchedCritVendors: string[] = [];
  for (const v of profile.vendors_and_tech.critical) {
    if (matchesTerm(fullText, v)) {
      matchedCritVendors.push(v);
    }
  }
  const matchedHighVendors: string[] = [];
  for (const v of profile.vendors_and_tech.high) {
    if (!matchedCritVendors.includes(v) && matchesTerm(fullText, v)) {
      matchedHighVendors.push(v);
    }
  }
  const matched_vendors = Array.from(new Set([...matchedCritVendors, ...matchedHighVendors]));

  // 2. Keyword matches
  const matchedCritKw: string[] = [];
  for (const kw of profile.keywords.critical) {
    if (matchesTerm(fullText, kw)) matchedCritKw.push(kw);
  }
  const matchedHighKw: string[] = [];
  for (const kw of profile.keywords.high) {
    if (!matchedCritKw.includes(kw) && matchesTerm(fullText, kw)) matchedHighKw.push(kw);
  }
  const matchedMedKw: string[] = [];
  for (const kw of profile.keywords.medium) {
    if (!matchedCritKw.includes(kw) && !matchedHighKw.includes(kw) && matchesTerm(fullText, kw)) {
      matchedMedKw.push(kw);
    }
  }
  const matched_keywords = Array.from(new Set([...matchedCritKw, ...matchedHighKw, ...matchedMedKw]));

  // 3. Threat Actor matches
  const matched_actors: string[] = [];
  for (const actor of profile.threat_actors) {
    if (matchesTerm(fullText, actor)) matched_actors.push(actor);
  }

  // 4. Regulatory Trigger matches
  const matched_regulations: string[] = [];
  for (const reg of profile.regulations) {
    const hit = reg.keywords.some((kw) => matchesTerm(fullText, kw));
    if (hit) {
      matched_regulations.push(reg.code);
    }
  }

  // 5. CWE focus hits
  const cweFocusSet = new Set(profile.cwe_focus.map((c) => c.toUpperCase()));
  const cweHits = (item.cwe_ids ?? []).filter((c) => cweFocusSet.has(c.toUpperCase()));

  // Compute Sector Fit Score (0-100): purely measures relevance to active sector
  let fitRaw = 0;
  if (matchedCritVendors.length > 0) {
    fitRaw += w.vendor_critical + Math.min(2, matchedCritVendors.length - 1) * 6;
  }
  if (matchedHighVendors.length > 0) {
    fitRaw += w.vendor_high + Math.min(2, matchedHighVendors.length - 1) * 4;
  }
  if (matchedCritKw.length > 0) {
    fitRaw += w.keyword_critical + Math.min(3, matchedCritKw.length - 1) * 5;
  }
  if (matchedHighKw.length > 0) {
    fitRaw += w.keyword_high + Math.min(3, matchedHighKw.length - 1) * 3;
  }
  if (matchedMedKw.length > 0) {
    fitRaw += w.keyword_medium + Math.min(2, matchedMedKw.length - 1) * 2;
  }
  if (matched_actors.length > 0) {
    fitRaw += w.threat_actor + Math.min(2, matched_actors.length - 1) * 6;
  }
  if (matched_regulations.length > 0) {
    fitRaw += w.regulatory + Math.min(2, matched_regulations.length - 1) * 4;
  }
  if (cweHits.length > 0) {
    fitRaw += 8;
  }

  // Dark leak sector activity match (from sector.config.yaml dark_intel.sector_activities)
  const sectorActivities = profile.dark_intel?.sector_activities ?? [];
  const isSectorVictim =
    item.item_type === 'dark_leak' &&
    Boolean(item.dark_sector) &&
    sectorActivities.some((act) => matchesTerm(item.dark_sector ?? '', act));
  if (isSectorVictim) {
    fitRaw += 35;
  }

  const isDirectLeakHit = Boolean(item.leak_watch_hit);
  const sector_fit_score = isDirectLeakHit ? 100 : round1(clamp(fitRaw, 0, 100));

  // Compute BISO Priority Score (0-100): urgency + exploitability + sector fit + recency
  const isRansomware =
    item.item_type === 'dark_leak' ||
    (item.kev_ransomware_use ?? '').toLowerCase() === 'known' ||
    matchesTerm(fullText, 'ransomware') ||
    matchesTerm(fullText, 'extortion');

  const isZeroDay =
    matchesTerm(fullText, 'zero-day') ||
    matchesTerm(fullText, '0-day') ||
    matchesTerm(fullText, 'actively exploited');

  let priorityRaw = 0;
  if (item.is_kev) {
    priorityRaw += w.kev_bonus;
  }
  if (typeof item.cvss_score === 'number' && Number.isFinite(item.cvss_score)) {
    priorityRaw += (clamp(item.cvss_score, 0, 10) / 10) * w.cvss_max;
  } else if (item.item_type === 'advisory') {
    priorityRaw += w.cvss_max * 0.55;
  }
  if (typeof item.epss_score === 'number' && Number.isFinite(item.epss_score)) {
    priorityRaw += clamp(item.epss_score, 0, 1) * w.epss_max;
  }

  // Blend sector fit strongly so sector-aligned threats rise to the top of every pane
  priorityRaw += sector_fit_score * (item.item_type === 'news' || item.item_type === 'dark_leak' ? 0.72 : 0.42);

  if (item.has_dark_poc) priorityRaw += 12;
  if (isRansomware) priorityRaw += 10;
  if (isZeroDay) priorityRaw += 10;

  // Recency boost
  const pubMs = Date.parse(item.published_at);
  if (Number.isFinite(pubMs)) {
    const ageHours = (nowMs - pubMs) / (1000 * 60 * 60);
    if (ageHours >= -24 && ageHours <= 24) {
      priorityRaw += w.recency_24h;
    } else if (ageHours > 24 && ageHours <= 72) {
      priorityRaw += w.recency_72h;
    }
  }

  const biso_priority_score = isDirectLeakHit ? 100 : round1(clamp(priorityRaw, 0, 100));

  // Derive severity (elevate news/advisory/dark_leak severity based on priority if no CVSS)
  let severity = deriveSeverity(item.severity, item.cvss_score, item.is_kev);
  if (isDirectLeakHit) {
    severity = 'CRITICAL';
  } else if (item.item_type !== 'cve' && !item.cvss_score) {
    if (biso_priority_score >= 78 || (isZeroDay && sector_fit_score >= 35)) {
      severity = 'CRITICAL';
    } else if (biso_priority_score >= 58 || isRansomware) {
      severity = 'HIGH';
    } else if (biso_priority_score >= 35) {
      severity = 'MEDIUM';
    } else {
      severity = 'INFO';
    }
  }

  // Concise terminal tags
  const tags: string[] = [];
  if (isDirectLeakHit) tags.push('DIRECT HIT');
  if (item.is_kev) tags.push('KEV');
  if (item.has_dark_poc) tags.push('PoC');
  if (item.item_type === 'dark_leak') tags.push('DARK LEAK');
  if (isSectorVictim) tags.push('SECTOR VICTIM');
  if (isZeroDay) tags.push('0-DAY');
  if (isRansomware && item.item_type !== 'dark_leak') tags.push('RANSOMWARE');
  if (sector_fit_score >= 25) tags.push(profile.short_code);
  if (item.item_type === 'advisory') tags.push('ADVISORY');
  const artifactTypes = new Set((item.artifacts ?? []).map((a) => a.type));
  if (artifactTypes.has('credit_cards')) tags.push('PCI/CC');
  if (artifactTypes.has('iban')) tags.push('IBAN');
  if (artifactTypes.has('credentials')) tags.push('CREDS');
  if (artifactTypes.has('api_keys')) tags.push('API-KEY');
  for (const reg of matched_regulations.slice(0, 2)) {
    tags.push(reg);
  }
  if (matched_actors.length > 0) {
    tags.push(`ACTOR:${matched_actors[0].toUpperCase()}`);
  }

  return {
    severity,
    sector_fit_score,
    biso_priority_score,
    matched_vendors: matched_vendors.slice(0, 10),
    matched_regulations: matched_regulations.slice(0, 8),
    matched_actors: matched_actors.slice(0, 6),
    matched_keywords: matched_keywords.slice(0, 10),
    tags: Array.from(new Set(tags)).slice(0, 7),
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Full weight up to 7 days, then a straight line down to 0.4 at 90 days. */
function ageWeight(ageMs: number): number {
  const days = ageMs / DAY_MS;
  if (days <= 7) return 1;
  if (days >= 90) return 0.4;
  return 1 - (0.6 * (days - 7)) / 83;
}

/** Score and components as they stand at the moment `atMs`. */
function indexAt(items: IntelItem[], atMs: number): Pick<ThreatIndex, 'score' | 'components'> {
  // False for a missing or invalid date (NaN) and for a date after `atMs`.
  const within = (ms: number, spanMs: number) => ms <= atMs && atMs - ms <= spanMs;

  let known = 0;
  let recentKevs = 0;
  let sectorKevs = 0;
  let sectorNews = 0;
  const sectorPriorities: number[] = [];

  for (const item of items) {
    const pubMs = Date.parse(item.published_at);
    let kevMs = Number.NaN;
    if (item.is_kev) {
      const addedMs = Date.parse(item.kev_date_added ?? '');
      kevMs = Number.isFinite(addedMs) ? addedMs : pubMs;
    }

    // An item with no valid date is always known and counts as old.
    const dates = [pubMs, kevMs].filter((ms) => Number.isFinite(ms));
    const past = dates.filter((ms) => ms <= atMs);
    if (dates.length > 0 && past.length === 0) continue;
    const weight = past.length > 0 ? ageWeight(atMs - Math.max(...past)) : 0.4;
    known++;

    const isSector = item.sector_fit_score >= 20;
    if (isSector) sectorPriorities.push(item.biso_priority_score * weight);
    if (within(kevMs, 7 * DAY_MS)) recentKevs++;
    if (isSector && within(kevMs, 30 * DAY_MS)) sectorKevs++;
    if (isSector && item.item_type === 'news' && within(pubMs, DAY_MS)) sectorNews++;
  }

  const top15 = sectorPriorities.sort((a, b) => b - a).slice(0, 15);
  const avgTopPriority = top15.length > 0 ? top15.reduce((a, b) => a + b, 0) / top15.length : 18;

  const kevPts = Math.min(18, recentKevs * 3);
  const sectorPts = round1(Math.min(12, sectorKevs * 0.6));
  const newsPts = round1(Math.min(10, sectorNews * 1.5));

  const rawScore = avgTopPriority * 0.65 + kevPts + sectorPts + newsPts;
  const score = known === 0 ? 0 : round1(clamp(rawScore, 0, 100));

  // Taken from the shown score, so the shown points add up to it. A total cut to 100 cannot.
  const topPts =
    known === 0
      ? 0
      : round1(rawScore) > 100
        ? round1(avgTopPriority * 0.65)
        : clamp(round1(score - kevPts - sectorPts - newsPts), 0, 65);

  return {
    score,
    components: [
      { id: 'top_priority', value: top15.length > 0 ? round1(avgTopPriority) : null, points: topPts, max: 65 },
      { id: 'recent_kev', value: recentKevs, points: kevPts, max: 18 },
      { id: 'sector_kev', value: sectorKevs, points: sectorPts, max: 12 },
      { id: 'sector_news', value: sectorNews, points: newsPts, max: 10 },
    ],
  };
}

export function computeThreatIndex(
  items: IntelItem[],
  nowMs: number = Date.now()
): ThreatIndex {
  const weekMs = 7 * DAY_MS;

  let kev_total = 0;
  let kev_sector_matched = 0;
  let critical_cves_7d = 0;
  let high_epss_count = 0;
  let sector_wire_24h = 0;

  for (const item of items) {
    const pubMs = Date.parse(item.published_at);
    const ageMs = Number.isFinite(pubMs) ? nowMs - pubMs : Infinity;

    if (item.is_kev) {
      kev_total++;
      if (item.sector_fit_score >= 20) kev_sector_matched++;
    }

    if (item.item_type === 'cve' && item.severity === 'CRITICAL' && ageMs <= weekMs) {
      critical_cves_7d++;
    }

    if (typeof item.epss_score === 'number' && item.epss_score >= 0.5) {
      high_epss_count++;
    }

    if (item.item_type === 'news' && item.sector_fit_score >= 20) {
      if (ageMs <= DAY_MS) sector_wire_24h++;
    }
  }

  const { score, components } = indexAt(items, nowMs);
  // Known limits of the 24 hour change:
  // - Both moments use the priority, CVSS, EPSS and sector fit stored now, so changes to
  //   these in the last 24 hours are not reflected.
  // - An item counts from its publication or KEV date, not from when it was synced, so an
  //   item that arrives late counts as already there.
  // - KEV dates have no time, so a new KEV counts from 00:00 UTC of its day.
  const delta_24h = round1(score - indexAt(items, nowMs - DAY_MS).score);

  const level =
    score >= 80
      ? 'CRITICAL'
      : score >= 62
        ? 'HIGH'
        : score >= 40
          ? 'ELEVATED'
          : 'GUARDED';

  return {
    score,
    level,
    delta_24h,
    kev_total,
    kev_sector_matched,
    critical_cves_7d,
    high_epss_count,
    sector_wire_24h,
    total_items: items.length,
    components,
  };
}
