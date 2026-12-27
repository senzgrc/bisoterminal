import { XMLParser } from 'fast-xml-parser';
import crypto from 'node:crypto';
import {
  extractFirstCveId,
  feedLink,
  fetchJsonWithTimeout,
  fetchTextWithTimeout,
  MAX_FEED_TITLE,
  parseIsoDate,
  pastDate,
  stripHtml,
} from './http';
import { CISA_ADVISORIES_FEED } from '../sources/global-feeds';
import { extractText } from './feed-text';
import type { RawIntelItem, Severity } from '../types';

export const GHSA_API_URL = 'https://api.github.com/advisories?type=reviewed&per_page=50';

interface GhsaAdvisory {
  ghsa_id: string;
  cve_id?: string | null;
  html_url?: string;
  summary?: string;
  description?: string;
  severity?: string;
  cvss?: {
    score?: number | null;
    vector_string?: string | null;
  };
  cwes?: Array<{ cwe_id?: string }>;
  vulnerabilities?: Array<{
    package?: { ecosystem?: string; name?: string };
  }>;
  published_at?: string;
  updated_at?: string;
}

function mapGhsaSeverity(raw?: string | null): Severity {
  const upper = (raw ?? '').toUpperCase();
  if (upper === 'CRITICAL') return 'CRITICAL';
  if (upper === 'HIGH') return 'HIGH';
  if (upper === 'MODERATE' || upper === 'MEDIUM') return 'MEDIUM';
  if (upper === 'LOW') return 'LOW';
  return 'INFO';
}

export function parseGhsaAdvisories(list: GhsaAdvisory[]): RawIntelItem[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((a) => Boolean(a.ghsa_id))
    .map((a) => {
      const vendors = new Set<string>();
      const products = new Set<string>();
      for (const v of a.vulnerabilities ?? []) {
        if (v.package?.ecosystem) vendors.add(v.package.ecosystem);
        if (v.package?.name) products.add(v.package.name);
      }

      const cweIds = (a.cwes ?? [])
        .map((c) => c.cwe_id?.toUpperCase())
        .filter((c): c is string => Boolean(c));

      const published = pastDate(parseIsoDate(a.published_at));
      const rawSummary = stripHtml(a.description || a.summary || '');
      const summary = rawSummary.length > 600 ? `${rawSummary.slice(0, 597).trim()}...` : rawSummary;

      return {
        id: a.ghsa_id,
        item_type: 'advisory',
        source_id: 'github-advisories',
        source_name: 'GitHub Advisory',
        title: a.summary?.trim().slice(0, MAX_FEED_TITLE) || `${a.ghsa_id} Security Advisory`,
        summary,
        url: feedLink(a.html_url ?? '') || `https://github.com/advisories/${a.ghsa_id}`,
        published_at: published ?? new Date().toISOString(),
        updated_at: pastDate(parseIsoDate(a.updated_at)) ?? published ?? new Date().toISOString(),
        ...(published ? {} : { date_missing: true }),
        cve_id: a.cve_id ? a.cve_id.toUpperCase() : null,
        cvss_score: typeof a.cvss?.score === 'number' ? a.cvss.score : null,
        cvss_vector: a.cvss?.vector_string ?? null,
        severity: mapGhsaSeverity(a.severity),
        cwe_ids: cweIds,
        vendors: Array.from(vendors).slice(0, 6),
        products: Array.from(products).slice(0, 6),
        is_kev: false,
      } satisfies RawIntelItem;
    });
}

export async function fetchGithubAdvisories(): Promise<RawIntelItem[]> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (process.env.GITHUB_TOKEN?.trim()) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN.trim()}`;
  }
  const list = await fetchJsonWithTimeout<GhsaAdvisory[]>(GHSA_API_URL, {
    timeoutMs: 15000,
    headers,
  });
  return parseGhsaAdvisories(list);
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  trimValues: true,
  processEntities: false,
});

export function parseCisaAdvisoriesXml(xml: string, maxItems = 60): RawIntelItem[] {
  const parsed = xmlParser.parse(xml) as Record<string, unknown>;
  const rss = parsed.rss as { channel?: { item?: unknown } } | undefined;
  const rawItems = rss?.channel?.item;
  const items = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [];

  return items.slice(0, maxItems).map((entry) => {
    const rec = entry as Record<string, unknown>;
    const title = stripHtml(extractText(rec.title)).slice(0, MAX_FEED_TITLE) || 'CISA Security Advisory';
    const link = extractText(rec.link).trim();
    // Stored ids depend on this value, also when it is a number.
    const guid = typeof rec.guid === 'object' && rec.guid !== null
      ? String((rec.guid as Record<string, unknown>)['#text'] ?? link)
      : String(rec.guid ?? link);
    const description = stripHtml(extractText(rec.description));
    const summary = description.length > 600 ? `${description.slice(0, 597).trim()}...` : description;
    const known = pastDate(parseIsoDate(rec.pubDate));
    const pubDate = known ?? new Date().toISOString();

    // Extract CISA code like AA26-102A or ICSA-26-... if present
    const codeMatch = /\b(AA|ICSA|ICSM|AR)\d{2}-\d{3}[A-Z]?\b/i.exec(`${title} ${link}`);
    const id = codeMatch
      ? `CISA-${codeMatch[0].toUpperCase()}`
      : `CISA-${crypto.createHash('sha1').update(guid).digest('hex').slice(0, 12).toUpperCase()}`;

    const cveId = extractFirstCveId(`${title} ${summary}`);

    return {
      id,
      item_type: 'advisory',
      source_id: CISA_ADVISORIES_FEED.id,
      source_name: 'CISA Advisory',
      title,
      summary,
      url: feedLink(link) || 'https://www.cisa.gov/news-events/cybersecurity-advisories',
      published_at: pubDate,
      updated_at: pubDate,
      ...(known ? {} : { date_missing: true }),
      cve_id: cveId,
      severity: 'HIGH',
      vendors: [],
      products: [],
      is_kev: false,
    } satisfies RawIntelItem;
  });
}

export async function fetchCisaAdvisories(maxItems = 60): Promise<RawIntelItem[]> {
  const xml = await fetchTextWithTimeout(CISA_ADVISORIES_FEED.url, { timeoutMs: 15000 });
  return parseCisaAdvisoriesXml(xml, maxItems);
}
