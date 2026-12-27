import { MAX_FEED_TITLE, fetchJsonWithTimeout } from './http';
import { parseFeedDate } from './feed-text';
import type { RawIntelItem } from '../types';

export const CISA_KEV_URL =
  'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';

interface CisaKevVulnerability {
  cveID: string;
  vendorProject?: string;
  product?: string;
  vulnerabilityName?: string;
  dateAdded?: string;
  shortDescription?: string;
  requiredAction?: string;
  dueDate?: string;
  knownRansomwareCampaignUse?: string;
  notes?: string;
  cwes?: string[];
}

export interface CisaKevCatalog {
  catalogVersion?: string;
  dateReleased?: string;
  count?: number;
  vulnerabilities?: CisaKevVulnerability[];
}

export const KEV_FETCH_OPTIONS = { timeoutMs: 20000, maxBytes: 10_000_000 };

export function parseCisaKevCatalog(payload: CisaKevCatalog, maxItems = 250): RawIntelItem[] {
  const vulns = Array.isArray(payload.vulnerabilities) ? payload.vulnerabilities : [];
  const sorted = [...vulns].sort((a, b) => (b.dateAdded ?? '').localeCompare(a.dateAdded ?? ''));
  const slice = sorted.slice(0, maxItems);

  return slice
    .filter((v) => Boolean(v.cveID))
    .map((v) => {
      const cveId = v.cveID.toUpperCase();
      const vendor = (v.vendorProject ?? '').trim();
      const product = (v.product ?? '').trim();
      const title = (v.vulnerabilityName?.trim() || `${vendor} ${product} Vulnerability (${cveId})`.trim()).slice(0, MAX_FEED_TITLE);
      const summary = [
        v.shortDescription?.trim(),
        v.requiredAction?.trim() ? `Required Action: ${v.requiredAction.trim()}` : '',
      ]
        .filter(Boolean)
        .join(' ');

      const added = parseFeedDate(v.dateAdded ?? '');
      const published = added ?? new Date().toISOString();
      return {
        id: cveId,
        item_type: 'cve',
        source_id: 'cisa-kev',
        source_name: 'CISA KEV',
        title,
        summary,
        url: `https://nvd.nist.gov/vuln/detail/${cveId}`,
        published_at: published,
        updated_at: published,
        ...(added ? {} : { date_missing: true }),
        cve_id: cveId,
        severity: 'HIGH',
        cwe_ids: Array.isArray(v.cwes) ? v.cwes.filter(Boolean) : [],
        vendors: vendor ? [vendor] : [],
        products: product ? [product] : [],
        is_kev: true,
        kev_date_added: v.dateAdded ?? null,
        kev_due_date: v.dueDate ?? null,
        kev_ransomware_use: v.knownRansomwareCampaignUse ?? 'Unknown',
        kev_required_action: v.requiredAction ?? null,
        raw_json: v as unknown as Record<string, unknown>,
      } satisfies RawIntelItem;
    });
}

export async function fetchCisaKev(
  maxItems = 250,
  onCatalog?: (payload: CisaKevCatalog) => void
): Promise<RawIntelItem[]> {
  const payload = await fetchJsonWithTimeout<CisaKevCatalog>(CISA_KEV_URL, KEV_FETCH_OPTIONS);
  const items = parseCisaKevCatalog(payload, maxItems);
  onCatalog?.(payload);
  return items;
}
