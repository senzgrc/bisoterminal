import { fetchJsonWithTimeout, parseIsoDate } from './http';

export const FIRST_EPSS_API = 'https://api.first.org/data/v1/epss';

interface EpssResponse {
  status?: string;
  data?: Array<{
    cve?: string;
    epss?: string;
    percentile?: string;
    date?: string;
  }>;
}

export function parseEpssResponse(
  payload: EpssResponse
): Map<string, { epss: number; percentile: number }> {
  const map = new Map<string, { epss: number; percentile: number }>();
  for (const row of payload.data ?? []) {
    if (!row.cve) continue;
    const epss = Number(row.epss);
    const percentile = Number(row.percentile);
    if (Number.isFinite(epss)) {
      map.set(row.cve.toUpperCase(), {
        epss,
        percentile: Number.isFinite(percentile) ? percentile : 0,
      });
    }
  }
  return map;
}

export interface EpssBatch {
  scores: Map<string, { epss: number; percentile: number }>;
  requests: number;
  failed: number;
  /** Latest score date FIRST reported. */
  newest: string | null;
  error?: string;
}

export async function fetchEpssBatch(cveIds: string[]): Promise<EpssBatch> {
  const batch: EpssBatch = { scores: new Map(), requests: 0, failed: 0, newest: null };
  const unique = Array.from(new Set(cveIds.map((c) => c.toUpperCase()).filter((c) => /^CVE-\d{4}-\d+$/.test(c))));
  const chunkSize = 80;
  let failedInARow = 0;

  for (let i = 0; i < unique.length && failedInARow < 2; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    const url = `${FIRST_EPSS_API}?cve=${encodeURIComponent(chunk.join(','))}`;
    batch.requests++;
    try {
      const payload = await fetchJsonWithTimeout<EpssResponse>(url, { timeoutMs: 15000 });
      for (const [k, v] of parseEpssResponse(payload).entries()) {
        batch.scores.set(k, v);
      }
      for (const row of payload.data ?? []) {
        const date = parseIsoDate(row.date);
        if (date && (!batch.newest || date > batch.newest)) batch.newest = date;
      }
      failedInARow = 0;
    } catch (err) {
      // Partial failure on one chunk should not abort other chunks
      batch.failed++;
      failedInARow++;
      batch.error = err instanceof Error ? err.message : String(err);
    }
  }

  return batch;
}
